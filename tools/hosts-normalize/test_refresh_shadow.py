#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Run the actual Hosts refresh through temporary local download fixtures."""

import argparse
import os
from pathlib import Path
import subprocess
import shutil
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
BINARY = None


class RefreshShadowTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.module = self.root / "module with spaces"
        (self.module / "bin").mkdir(parents=True)
        self.refresh = self.module / "hosts-feeds.sh"
        self.refresh.write_text((ROOT / "module/hosts-feeds.sh").read_text().replace(
            "/data/adb/kagami_mount_lab", str(self.root)))
        (self.module / "hosts-sources.txt").write_text("https://fixture.invalid/hosts\n")
        self.stub = self.module / "bin/kagami-hosts-normalize"
        self.feed = self.root / "feed"
        self.feed.write_bytes(b"B.example\na.example\n::1 A.Example\n")
        self.env = {**os.environ, "PATH": f"{self.root}:{os.environ['PATH']}",
                    "FEED": str(self.feed), "KAGAMI_HOSTS_RUST_SHADOW": "1"}
        self.executable(self.root / "curl", """#!/bin/sh
set -eu
while [ "$#" -gt 0 ]; do
    case "$1" in
        -D) headers=$2; shift;;
        -o) body=$2; shift;;
    esac
    shift
done
printf 'HTTP/1.1 200 OK\r\nETag: "fixture"\r\n\r\n' > "$headers"
cp "$FEED" "$body"
printf '200:0'
""")

    @staticmethod
    def executable(path, body):
        path.write_text(body)
        path.chmod(0o700)

    def run_action(self, *args, check=True):
        return subprocess.run(["sh", self.refresh, *args], env=self.env, capture_output=True,
                              check=check, timeout=20)

    def assert_result(self, status):
        result = self.run_action("refresh")
        self.assertEqual(result.stdout, b"")
        if status is None:
            self.assertNotIn(b"Hosts Rust shadow", result.stderr)
        else:
            self.assertEqual(result.stderr, f"Hosts Rust shadow: {status}\n".encode())
        self.assertEqual(self.run_action("append").stdout, b"0.0.0.0 a.example\n0.0.0.0 b.example\n")
        self.assertFalse(list((self.root / "hosts-cache").glob(".download.*")))

    def enable_rust_primary(self):
        self.env["KAGAMI_HOSTS_ENGINE"] = "rust"
        awks = self.root / "normalizer.calls"
        self.env["AWK_CALLS"] = str(awks)
        self.env["REAL_AWK"] = shutil.which("awk")
        self.executable(self.root / "awk", """#!/bin/sh
case "$1" in
  *'if(!found) exit 42'*) printf '%s\\n' run >> "$AWK_CALLS";;
esac
exec "$REAL_AWK" "$@"
""")
        return awks

    def test_rust_primary_uses_real_rust_without_awk_normalization(self):
        calls = self.enable_rust_primary()
        self.stub.write_bytes(BINARY.read_bytes())
        self.stub.chmod(0o700)
        self.assert_result(None)
        self.assertFalse(calls.exists())
        self.feed.write_bytes(b"NEW.example\n")
        self.run_action("refresh")
        self.assertEqual(self.run_action("append").stdout, b"0.0.0.0 new.example\n")
        self.assertFalse(calls.exists())

    def test_rust_primary_falls_back_and_breaks_retry_loop(self):
        calls = self.enable_rust_primary()
        (self.module / "hosts-sources.txt").write_text(
            "https://fixture.invalid/hosts\nhttps://another.invalid/hosts\n")
        rust_calls = self.root / "rust.calls"
        self.env["RUST_CALLS"] = str(rust_calls)
        self.executable(self.stub, """#!/bin/sh
[ "$1" = --feed-sort-v1 ] || exit 9
printf '%s\\n' run >> "$RUST_CALLS"
printf 'partial'
exit 2
""")
        self.assert_result(None)
        self.assertEqual(rust_calls.read_text().splitlines(), ["run"])
        self.assertEqual(calls.read_text().splitlines(), ["run", "run"])

    def test_rust_primary_preserves_status_and_previous_cache_on_empty_input(self):
        calls = self.enable_rust_primary()
        self.stub.write_bytes(BINARY.read_bytes())
        self.stub.chmod(0o700)
        self.assert_result(None)
        self.feed.write_bytes(b"# empty\n")
        result = self.run_action("refresh", check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b"failed invalid", self.run_action("status", "health-v2").stdout)
        self.assertEqual(self.run_action("append").stdout, b"0.0.0.0 a.example\n0.0.0.0 b.example\n")
        self.assertEqual(calls.read_text().splitlines(), ["run"])

    def test_rust_primary_row_limit_retries_real_awk(self):
        calls = self.enable_rust_primary()
        self.stub.write_bytes(BINARY.read_bytes())
        self.stub.chmod(0o700)
        self.feed.write_bytes(b"a.example\n" * 400_001)
        self.run_action("refresh")
        self.assertEqual(self.run_action("append").stdout, b"0.0.0.0 a.example\n")
        self.assertEqual(calls.read_text().splitlines(), ["run"])

    def test_rust_primary_empty_success_missing_and_timeout_fall_back(self):
        calls = self.enable_rust_primary()
        self.assert_result(None)
        self.executable(self.stub, "#!/bin/sh\nexit 0\n")
        self.assert_result(None)
        self.executable(self.root / "timeout", """#!/bin/sh
[ "$1 $2 $3" = "-k 1 3" ] && [ "$5" = --feed-sort-v1 ] || exit 9
printf 'partial'
exit 124
""")
        self.assert_result(None)
        self.assertEqual(calls.read_text().splitlines(), ["run", "run", "run"])

    def test_actual_rust_match(self):
        self.stub.write_bytes(BINARY.read_bytes())
        self.stub.chmod(0o700)
        self.assert_result("match")

    def test_only_one_comparison_per_refresh(self):
        self.stub.write_bytes(BINARY.read_bytes())
        self.stub.chmod(0o700)
        (self.module / "hosts-sources.txt").write_text(
            "https://fixture.invalid/hosts\nhttps://another.invalid/hosts\n")
        self.assert_result("match")
        health = self.run_action("status", "health-v2")
        self.assertEqual(health.stdout.count(b"updated unknown"), 2)

    def test_disabled_never_invokes_helper(self):
        self.env["KAGAMI_HOSTS_RUST_SHADOW"] = "0"
        marker = self.root / "marker"
        self.env["MARKER"] = str(marker)
        self.executable(self.stub, '#!/bin/sh\ntouch "$MARKER"\nexit 2\n')
        self.assert_result(None)
        self.assertFalse(marker.exists())

    def test_missing_and_symlink_helpers_are_not_executed(self):
        self.assert_result("unavailable")
        self.stub.symlink_to(BINARY)
        self.assert_result("unavailable")

    def test_mismatch_never_changes_published_data(self):
        self.executable(self.stub, "#!/bin/sh\nprintf '0.0.0.0 wrong.example\\n'\n")
        self.assert_result("mismatch")

    def test_partial_failure_never_changes_published_data(self):
        self.executable(self.stub, "#!/bin/sh\nprintf 'partial\\n'; echo private >&2; exit 2\n")
        self.assert_result("failed")

    def test_legacy_empty_result_keeps_previous_cache(self):
        self.stub.write_bytes(BINARY.read_bytes())
        self.stub.chmod(0o700)
        self.assert_result("match")
        self.feed.write_bytes(b"# empty\n")
        result = self.run_action("refresh", check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(b"Hosts Rust shadow", result.stderr)
        self.assertEqual(self.run_action("append").stdout, b"0.0.0.0 a.example\n0.0.0.0 b.example\n")

    def test_timeout_wrapper_is_required_and_does_not_affect_refresh(self):
        self.executable(self.stub, "#!/bin/sh\nexit 0\n")
        self.executable(self.root / "timeout", """#!/bin/sh
[ "$1 $2 $3" = "-k 1 10" ] && [ "$5" = --sorted ] || exit 9
printf 'partial'
exit 124
""")
        self.assert_result("failed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    BINARY = parser.parse_args().binary.resolve()
    unittest.main(argv=[__file__])
