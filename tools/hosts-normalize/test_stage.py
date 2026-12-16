#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Compare offline batched staging to the current Awk/sort and test failures."""

import argparse
import os
from pathlib import Path
import random
import subprocess
import tempfile
import unittest

from compare import oracle, run

BINARY = None


class StageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="kagami-stage-test-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / "combined.hosts"

    def source(self, name, data):
        path = self.root / name
        path.write_bytes(data)
        return path

    def command(self, *sources):
        return [BINARY, "--stage-sorted", self.output, *sources]

    def stage(self, *sources):
        result = subprocess.run(self.command(*sources), cwd=self.root, capture_output=True, timeout=20)
        self.assertFalse(list(self.root.glob(".kagami-hosts-*")))
        self.assertEqual(result.stdout, b"")
        return result

    def test_eight_mixed_sources_match_legacy(self):
        rng = random.Random(9129)
        files = []
        old = []
        for index in range(8):
            rows = (f"s{rng.randrange(70_000):05d}.example".encode() for _ in range(30_000))
            # Test duplicate handling within and across feeds using actual file I/O.
            prefix = (b"", b"127.0.0.1 ", b"::1 ")[index % 3]
            payload = b"# header\n" + b"".join(prefix + row + b"\r\n" for row in rows)
            if index == 0:
                payload = b"# empty source\n"
            files.append(self.source(f"feed {index}", payload))
            (status, canonical), _ = run(oracle(), payload, sort_after=True)
            self.assertIn(status, (0, 42))
            old.append(canonical)
        expected = subprocess.run(["sort", "-u"], input=b"".join(old), capture_output=True,
                                  check=True, env={**os.environ, "LC_ALL": "C"}, timeout=20).stdout
        result = self.stage(*files)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.output.read_bytes(), expected)
        self.assertEqual(self.output.stat().st_mode & 0o777, 0o600)
        self.assertGreater(expected.count(b"\n"), 60_000)

    def test_invalid_later_feed_does_not_create_output(self):
        valid = self.source("good", b"good.example\n")
        for name, payload in [("bad", b"bad\x00.example\n"),
                              ("row-limit", b"a.test\n" * 400_001),
                              ("line-limit", b"a" * (256 * 1024 + 1))]:
            with self.subTest(name=name):
                result = self.stage(valid, self.source(name, payload))
                self.assertEqual(result.returncode, 2)
                self.assertFalse(self.output.exists())
        self.assertEqual(valid.read_bytes(), b"good.example\n")

    def test_all_empty_returns_42_and_never_creates_output(self):
        empty = self.source("empty", b"# comment\n127.0.0.1 localhost\n")
        result = self.stage(empty)
        self.assertEqual(result.returncode, 42, result.stderr)
        self.assertFalse(self.output.exists())

    def test_existing_output_and_dangling_symlink_are_preserved(self):
        src = self.source("src", b"example.test")
        self.output.write_bytes(b"existing")
        self.assertEqual(self.stage(src).returncode, 2)
        self.assertEqual(self.output.read_bytes(), b"existing")
        self.output.unlink()
        target = self.root / "missing"
        self.output.symlink_to(target)
        self.assertEqual(self.stage(src).returncode, 2)
        self.assertEqual(self.output.readlink(), target)
        self.assertFalse(target.exists())

    def test_simultaneous_writers_cannot_replace_winner(self):
        srcs = [self.source(f"src-{n}", f"source{n}.example\n".encode()) for n in (0, 1)]
        children = [subprocess.Popen(self.command(src), cwd=self.root, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE) for src in srcs]
        codes = []
        for child in children:
            out, _ = child.communicate(timeout=20)
            self.assertEqual(out, b"")
            codes.append(child.returncode)
        self.assertEqual(sorted(codes), [0, 2])
        self.assertEqual(self.output.read_bytes(), f"0.0.0.0 source{codes.index(0)}.example\n".encode())
        self.assertFalse(list(self.root.glob(".kagami-hosts-*")))

    def test_aggregate_budget_applies_to_individually_small_feeds(self):
        src = self.root / "comments"
        line = b"#" + b"a" * ((64 * 1024) - 2) + b"\n"
        with src.open("wb") as f:
            for _ in range(22 * 16):
                f.write(line)
        valid = self.source("valid", b"valid.example\n")
        result = self.stage(valid, src, src, src)
        self.assertEqual(result.returncode, 2)
        self.assertIn(b"total staging input limit", result.stderr)
        self.assertFalse(self.output.exists())

    def test_nonregular_inputs_and_limits_fail(self):
        src = self.source("src", b"example.test\n")
        alias = self.root / "alias"
        alias.symlink_to(src)
        fifo = self.root / "fifo"
        os.mkfifo(fifo)
        for files in ((alias,), (fifo,), (self.root,), (src,) * 9):
            self.assertEqual(self.stage(*files).returncode, 2)
            self.assertFalse(self.output.exists())
        # Sparse oversized snapshots should fail before producing any result.
        with (self.root / "huge").open("wb") as f:
            f.truncate(64 * 1024 * 1024 + 1)
        self.assertEqual(self.stage(self.root / "huge").returncode, 2)
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    BINARY = parser.parse_args().binary.resolve()
    unittest.main(argv=[__file__])
