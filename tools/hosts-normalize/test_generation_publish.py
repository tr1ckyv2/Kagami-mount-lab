"""Exercise actual refresh/append against fault-injected private cache trees."""
import argparse
import fcntl
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
HELPER = None
KEY = "a" * 64
OLD = ".gen.OLDabc"
NEW = ".gen.NEWabc"


class GenerationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.cache = self.root / "hosts-cache"
        self.cache.mkdir()
        self.module = self.root / "module with spaces"
        (self.module / "bin").mkdir(parents=True)
        self.script = self.module / "hosts-feeds.sh"
        self.script.write_text((ROOT / "module/hosts-feeds.sh").read_text().replace(
            "/data/adb/kagami_mount_lab", str(self.root),
        ))
        (self.module / "hosts-sources.txt").write_text("https://fixture.invalid/hosts\n")
        self.feed = self.root / "feed"
        self.feed.write_text("first.example\n")
        self.calls = self.root / "calls"
        self.env = {**os.environ, "PATH": f"{self.root}:{os.environ['PATH']}",
                    "FEED": str(self.feed), "GENERATION_HELPER": str(HELPER),
                    "GENERATION_CALLS": str(self.calls), "KAGAMI_HOSTS_ENGINE": "rust"}
        self.executable(self.root / "curl", """#!/bin/sh
set -eu
while [ "$#" -gt 0 ]; do
    case "$1" in -D) headers=$2; shift;; -o) body=$2; shift;; esac
    shift
done
printf 'HTTP/1.1 200 OK\r\n\r\n' > "$headers"
cp "$FEED" "$body"
printf '200:0'
""")
        self.executable(self.module / "bin/kagami-hosts-generation", """#!/bin/sh
set -eu
printf '%s\n' "$1" >> "$GENERATION_CALLS"
case "${FAIL_AT:-}:$1" in
    before-publish:publish) exit 1 ;;
    after-publish:publish|after-stage:stage) "$GENERATION_HELPER" "$@"; exit 1 ;;
esac
exec "$GENERATION_HELPER" "$@"
""")

    @staticmethod
    def executable(path, body):
        path.write_text(body)
        path.chmod(0o700)

    def action(self, name, failure=""):
        return subprocess.run(
            ["sh", self.script, name], env={**self.env, "FAIL_AT": failure},
            capture_output=True, timeout=30,
        )

    def helper(self, *args):
        return subprocess.run([HELPER, args[0], self.cache, *args[1:]],
                              capture_output=True, timeout=10)

    def current(self):
        return (self.cache / "current").read_text().strip()

    def generation(self, name, bytes_):
        directory = self.cache / name
        directory.mkdir()
        (directory / KEY).write_bytes(bytes_)
        return directory

    def test_real_refresh_and_reader_share_the_committed_generation(self):
        self.assertEqual(self.action("refresh").returncode, 0)
        first = self.current()
        self.assertEqual(self.action("append").stdout, b"0.0.0.0 first.example\n")
        first_payload = next(p for p in (self.cache / first).iterdir() if len(p.name) == 64)
        identity = first_payload.stat().st_ino
        self.assertEqual(self.action("refresh").returncode, 0)
        second = self.current()
        second_payload = next(p for p in (self.cache / second).iterdir() if len(p.name) == 64)
        self.assertEqual(second_payload.stat().st_ino, identity)
        self.assertNotEqual(second, first)
        self.assertFalse((self.cache / first).exists())
        self.assertEqual(self.calls.read_text().splitlines(),
                         ["collect", "record-health", "stage", "publish", "collect"] * 2)

    def test_failure_on_either_side_of_pointer_commit_is_recoverable(self):
        self.assertEqual(self.action("refresh").returncode, 0)
        first = self.current()
        self.feed.write_text("second.example\n")
        for failure in ("after-stage", "before-publish"):
            result = self.action("refresh", failure)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(self.current(), first)
            self.assertEqual(self.action("append").stdout, b"0.0.0.0 first.example\n")
        self.assertNotEqual(self.action("refresh", "after-publish").returncode, 0)
        second = self.current()
        self.assertNotEqual(second, first)
        self.assertEqual(self.action("append").stdout, b"0.0.0.0 second.example\n")
        self.assertTrue((self.cache / first).exists())
        self.assertEqual(self.action("refresh").returncode, 0)
        self.assertFalse((self.cache / first).exists())
        self.assertFalse((self.cache / second).exists())
        self.assertEqual(self.action("append").stdout, b"0.0.0.0 second.example\n")

    def test_reader_lock_keeps_current_snapshot_unchanged(self):
        self.assertEqual(self.action("refresh").returncode, 0)
        first = self.current()
        self.feed.write_text("replacement.example\n")
        with (self.cache / "snapshot.lock").open("r+") as lock:
            fcntl.flock(lock, fcntl.LOCK_SH)
            self.assertEqual(self.action("refresh").returncode, 75)
            self.assertEqual(self.current(), first)
        self.assertEqual(self.action("append").stdout, b"0.0.0.0 first.example\n")

    def test_unstaged_or_symlinked_evidence_is_not_published(self):
        old = self.generation(OLD, b"old")
        new = self.generation(NEW, b"new")
        (self.cache / "current").write_text(OLD + "\n")
        self.assertNotEqual(self.helper("publish", NEW).returncode, 0)
        outside = self.root / "outside"
        outside.write_text("private")
        (new / (KEY + ".validator")).symlink_to(outside)
        self.assertNotEqual(self.helper("stage", NEW).returncode, 0)
        self.assertEqual(self.current(), OLD)
        self.assertEqual(outside.read_text(), "private")
        self.assertEqual((old / KEY).read_bytes(), b"old")

    def test_collect_validates_pointer_and_leaves_unknown_structures(self):
        self.generation(OLD, b"old")
        self.generation(NEW, b"new")
        unrelated = self.cache / ".gen.STRAng"
        unrelated.mkdir()
        (unrelated / "not-owned-by-the-cache").write_text("keep")
        outside = self.root / "outside"
        outside.write_text(OLD + "\n")
        current = self.cache / "current"
        current.symlink_to(outside)
        self.assertNotEqual(self.helper("collect").returncode, 0)
        self.assertTrue((self.cache / NEW).exists())
        current.unlink()
        current.write_text(OLD + "\n")
        self.assertEqual(self.helper("collect").returncode, 0)
        self.assertFalse((self.cache / NEW).exists())
        self.assertTrue((self.cache / OLD).exists())
        self.assertEqual((unrelated / "not-owned-by-the-cache").read_text(), "keep")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("helper", type=Path)
    HELPER = parser.parse_args().helper.resolve()
    unittest.main(argv=[__file__])
