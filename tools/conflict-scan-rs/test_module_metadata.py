"""Run the native scanner in both configurations on a copied module tree."""
import argparse
import errno
from pathlib import Path
import random
from statistics import median
import subprocess
import tempfile
from time import perf_counter
import unittest

LEGACY = None
RUST = None


def invoke(binary, *args):
    return subprocess.run([binary, *args], capture_output=True, timeout=15)


def parity(*args):
    old = invoke(LEGACY, *args)
    new = invoke(RUST, *args)
    assert (old.returncode, old.stdout, old.stderr) == (new.returncode, new.stdout, new.stderr), (old, new)
    return new


class MetadataTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_index_staged_precedence_and_directory_types(self):
        installed, staged = self.root / "installed", self.root / "staged"
        for base, names in ((installed, ("both", "live", ".dot")), (staged, ("both", "pending"))):
            base.mkdir()
            for name in names:
                (base / name).mkdir()
        (installed / "symlink").symlink_to(installed / "live")
        (installed / "broken").symlink_to(installed / "missing")
        (installed / "regular").touch()
        result = parity("index", installed, staged)
        self.assertEqual(result.stdout.splitlines(),
                         [b"0.dot", b"1both", b"0live", b"0observed", b"1pending", b"0symlink"])
        missing = parity("index", self.root / "missing", self.root / "nowhere")
        self.assertEqual(missing.stdout.splitlines(), [b"0both", b"0observed"])

    def test_index_does_not_return_partial_rows_on_error(self):
        installed = self.root / "installed"
        installed.mkdir()
        (installed / "valid").mkdir()
        (installed / "loop").symlink_to(installed / "loop")
        result = parity("index", installed, "-")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b"")

    def test_property_scanner_frame_matches_for_raw_bytes_and_bounds(self):
        module = self.root / "sample"
        module.mkdir()
        prop = module / "module.prop"
        rng = random.Random(86)
        pieces = (b"name=", b"version=", b"author=", b"description=", b" Name=", b"#name=",
                  b"ignored\n", b"\n", b"\xff\x00\r\n", b"=foo\n", b"old=unchanged")
        for data in (b"", b"name=", b"version=two\r\nname=\xff\x00", *(
            b"".join(rng.choices(pieces, k=n)) for n in range(1, 65)
        )):
            prop.write_bytes(data)
            self.assertEqual(parity("props", module).returncode, 0)
        prop.write_bytes(b"x" * (1024 * 1024))
        self.assertEqual(parity("props", module).returncode, 0)
        with prop.open("ab") as stream:
            stream.write(b"x")
        overflow = parity("props", module)
        self.assertEqual(overflow.returncode, 1)
        self.assertEqual(overflow.stderr.strip(), str(errno.EOVERFLOW).encode())

    def test_nonregular_property_never_blocks(self):
        import os
        module = self.root / "sample"
        module.mkdir()
        os.mkfifo(module / "module.prop")
        self.assertEqual(parity("props", module).stdout, b"0|0:0:0:0:")


def benchmark():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        installed, staged = root / "installed", root / "staged"
        installed.mkdir()
        staged.mkdir()
        for base, entries in ((installed, range(12_000)), (staged, range(2000, 6000))):
            for i in entries:
                (base / f"mod{i:06}").mkdir()
        elapsed = [[], []]
        expected = None
        for i in range(14):
            mode = i % 2
            start = perf_counter()
            result = invoke((LEGACY, RUST)[mode], "index", installed, staged)
            ms = (perf_counter() - start) * 1000
            assert result.returncode == 0, result.stderr
            if expected is None:
                expected = result.stdout
            assert result.stdout == expected
            if i >= 2:
                elapsed[mode].append(ms)
        print(f"C++ {median(elapsed[0]):.2f} ms / Rust {median(elapsed[1]):.2f} ms, exact 16,000-directory fixture")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("legacy", type=Path)
    p.add_argument("rust", type=Path)
    p.add_argument("--benchmark", action="store_true")
    args = p.parse_args()
    LEGACY, RUST = args.legacy.resolve(), args.rust.resolve()
    if args.benchmark:
        benchmark()
    else:
        unittest.main(argv=[__file__])
