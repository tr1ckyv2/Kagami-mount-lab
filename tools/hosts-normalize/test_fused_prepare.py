"""Real boot staging with pinned synthetic feeds, no network or mounts."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest
from statistics import median

ROOT = Path(__file__).resolve().parents[2]
BINARY = None


class Fixture:
    def __init__(self, directory):
        self.root = Path(directory)
        self.data = self.root / "data"
        self.base = self.data / "kagami_mount_lab"
        self.cache = self.base / "hosts-cache"
        self.cache.mkdir(parents=True)
        (self.data / "modules").mkdir()
        (self.root / "stock").write_text("127.0.0.1 localhost\n")
        self.payload = self.base / "run/hosts.full"
        self.calls = self.root / "calls"
        self.sort_calls = self.root / "sort-calls"
        self.env = {**os.environ, "RUST_TOOL": str(BINARY), "CALLS": str(self.calls),
                    "SORT_TOOL": shutil.which("sort"), "SORT_CALLS": str(self.sort_calls)}
        for name in ("hosts.sh", "hosts-feeds.sh"):
            text = (ROOT / "module" / name).read_text().replace("/data/adb", str(self.data))
            text = text.replace("stock=/system/etc/hosts", f"stock={self.root / 'stock'}")
            (self.root / name).write_text(text)
        bin_dir = self.root / "bin"
        bin_dir.mkdir()
        for name, script in (
            ("kagami-hosts-normalize", '#!/bin/sh\nprintf "%s\\n" "$1" >> "$CALLS"\nexec "$RUST_TOOL" "$@"\n'),
            ("sort", '#!/bin/sh\nprintf "%s\\n" "$*" >> "$SORT_CALLS"\nexec "$SORT_TOOL" "$@"\n'),
        ):
            helper = bin_dir / name
            helper.write_text(script)
            helper.chmod(0o700)
        self.env["PATH"] = f"{bin_dir}:{os.environ['PATH']}"
        (self.base / "hosts.settings").write_text("overlay\n192.0.2.123 custom.example\n")
        (self.base / "hosts.allow").write_text("allow.example\n")
        (self.base / "hosts.deny").write_text("deny.example\n")
        self.urls = []

    def source(self, body, sorted_marker=True):
        url = f"https://source{len(self.urls) + 1}.example/hosts"
        self.urls.append(url)
        (self.root / "hosts-sources.txt").write_text("\n".join(self.urls) + "\n")
        key = hashlib.sha256(url.encode()).hexdigest()
        file = self.cache / key
        file.write_bytes(body)
        if sorted_marker:
            file.with_suffix(".sorted").touch()
        return file

    def prepare(self, engine):
        return subprocess.run(
            ["sh", self.root / "hosts.sh", "prepare"],
            env={**self.env, "KAGAMI_HOSTS_ENGINE": engine},
            capture_output=True, timeout=20,
        )


class FusedTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.fixture = Fixture(temp.name)

    def test_fused_boot_payload_matches_old_implementation_without_sort(self):
        f = self.fixture
        f.source(b"0.0.0.0 allow.example\n0.0.0.0 custom.example\n0.0.0.0 shared.example\n")
        f.source(b"0.0.0.0 deny.example\n0.0.0.0 other.example\n0.0.0.0 shared.example\n")
        legacy = f.prepare("legacy")
        self.assertEqual(legacy.returncode, 0, legacy.stderr)
        old = f.payload.read_bytes()
        f.sort_calls.unlink()
        rust = f.prepare("rust")
        self.assertEqual(rust.returncode, 0, rust.stderr)
        self.assertEqual(f.payload.read_bytes(), old)
        self.assertEqual((f.base / "hosts.count").read_text(), "3\n")
        self.assertFalse(f.sort_calls.exists())
        self.assertEqual(f.calls.read_text().splitlines(),
                         ["--manual-entries-v1", "--prepare-sorted-hosts-v1"])

    def test_bounded_unmarked_feeds_use_fused_rust_sort_and_reduction(self):
        f = self.fixture
        f.source(b"0.0.0.0 z.example\n0.0.0.0 a.example\n", sorted_marker=False)
        f.source(b"0.0.0.0 b.example\n")
        result = f.prepare("rust")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(f.sort_calls.exists())
        self.assertIn("--prepare-legacy-hosts-v1", f.calls.read_text().splitlines())
        self.assertTrue(f.payload.read_bytes().endswith(
            b"0.0.0.0 a.example\n0.0.0.0 b.example\n0.0.0.0 z.example\n"
        ))

    def test_legacy_policy_priorities_preserve_mixed_feed_counts(self):
        f = self.fixture
        (f.base / "hosts.settings").write_text(
            "overlay\n192.0.2.123 custom.example\n::1 custom.example\n"
        )
        f.source(
            b"0.0.0.0 allow.example\n0.0.0.0 custom.example\n"
            b"0.0.0.0 deny.example\n0.0.0.0 feed.example\n"
            b"127.0.0.1 feed.example\n", sorted_marker=False
        )
        result = f.prepare("legacy")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((f.base / "hosts.count").read_text(), "3\n")
        self.assertTrue(f.payload.read_bytes().endswith(
            b"0.0.0.0 deny.example\n192.0.2.123 custom.example\n"
            b"::1 custom.example\n0.0.0.0 feed.example\n127.0.0.1 feed.example\n"
        ))

    def test_stage_timing_is_opt_in_and_tied_to_current_snapshot(self):
        f = self.fixture
        f.source(b"0.0.0.0 feed.example\n")
        timing = f.base / "run/hosts-prepare-times"
        marker = f.base / "diagnostic-logging.enabled"
        self.assertEqual(f.prepare("legacy").returncode, 0)
        self.assertFalse(timing.exists())
        marker.touch()
        result = f.prepare("legacy")
        self.assertEqual(result.returncode, 0, result.stderr)
        boot, identity, engine, *samples = timing.read_text().split()
        self.assertEqual(engine, "legacy")
        evidence = (f.base / "run/hosts-evidence.current").read_text().split()
        self.assertEqual([boot, identity], evidence[:2])
        self.assertEqual(len(samples), 3)
        self.assertTrue(all(s.isdecimal() and int(s) % 10 == 0 for s in samples))
        marker.unlink()
        self.assertEqual(f.prepare("legacy").returncode, 0)
        self.assertEqual([boot, identity], timing.read_text().split()[:2])
        self.assertNotEqual(identity,
                            (f.base / "run/hosts-evidence.current").read_text().split()[1])

    def test_invalid_sorted_cache_does_not_publish_partial_payload_or_counter(self):
        f = self.fixture
        path = f.source(b"0.0.0.0 a.example\n0.0.0.0 z.example\n")
        f.source(b"0.0.0.0 b.example\n")
        self.assertEqual(f.prepare("rust").returncode, 0)
        count = f.base / "hosts.count"
        before = (f.payload.read_bytes(), count.read_bytes())
        path.write_bytes(b"0.0.0.0 a.example\n0.0.0.0 z.example\n0.0.0.0 c.example\n")
        self.assertNotEqual(f.prepare("rust").returncode, 0)
        self.assertEqual((f.payload.read_bytes(), count.read_bytes()), before)
        self.assertFalse((f.base / "run/hosts-ready").exists())

    def test_empty_cache_directory_does_not_report_missing_feeds(self):
        f = self.fixture
        f.cache.rmdir()
        result = f.prepare("rust")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((f.base / "hosts.count").read_text(), "1\n")


def benchmark():
    with tempfile.TemporaryDirectory() as tmp:
        f = Fixture(tmp)
        for start in (0, 40_000, 80_000, 120_000):
            f.source(b"".join(f"0.0.0.0 item{n:07d}.example\n".encode()
                              for n in range(start, start + 200_000)))
        samples = {"legacy": [], "rust": []}
        expected = None
        for i in range(12):
            engine = ("legacy", "rust")[i % 2]
            start = time.perf_counter()
            result = f.prepare(engine)
            elapsed = 1000 * (time.perf_counter() - start)
            assert result.returncode == 0, result.stderr
            payload = hashlib.sha256(f.payload.read_bytes()).digest()
            count = (f.base / "hosts.count").read_text()
            if expected is None:
                expected = (payload, count)
            assert (payload, count) == expected
            if i >= 2:
                samples[engine].append(elapsed)
        assert count == "320001\n"
        print("Host-only, 800,000 feed rows; output SHA-256 and counts match.")
        for engine, times in samples.items():
            print(f"{engine}: median {median(times):.1f} ms, range {min(times):.1f}–{max(times):.1f} ms")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--benchmark", action="store_true")
    args = parser.parse_args()
    BINARY = args.binary.resolve()
    if args.benchmark:
        benchmark()
    else:
        unittest.main(argv=[__file__])
