"""Exercise the existing native partition-discovery function with either engine."""
import argparse
from pathlib import Path
from statistics import median
import subprocess
import tempfile
from time import perf_counter
import unittest

LEGACY = None
RUST = None


def invoke(binary, root, table):
    file = root / "snapshot"
    file.write_text(table, encoding="utf-8")
    return subprocess.run([binary, root / "modules", root / "system-root", file],
                          capture_output=True, timeout=15)


def directory(root, name):
    path = root / name
    path.mkdir(parents=True, exist_ok=True)
    return path


def module(root, identifier, *payloads):
    folder = directory(root, f"modules/{identifier}")
    (folder / "module.prop").touch()
    for payload in payloads:
        (directory(folder, payload) / "file").touch()
    return folder


class Partitions(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        directory(self.root, "system-root")
        directory(self.root, "modules")

    def test_block_pinned_aliases_partials_and_inactive_match_cpp(self):
        for target in ("vendor", "odm", "product-real", "system", "tmpfs", "overlay", "other"):
            directory(self.root, "system-root/" + target)
        (self.root / "system-root/product").symlink_to("product-real", target_is_directory=True)
        module(self.root, "enabled", "vendor", "system/product", "tmpfs", "overlay")
        module(self.root, "partial", "system/odm")
        module(self.root, "inactive", "other")
        module(self.root, "empty")
        directory(self.root, "modules/empty/other")
        no_props = directory(self.root, "modules/unfinished/other")
        (no_props / "file").touch()
        table = """mount / /vendor /dev/block/by-name/vendor
mount / /product-real /dev/block/by-name/product
mount / /odm /dev/root
mount / /other /dev/block/by-name/other
mount / /tmpfs tmpfs
mount / /overlay overlay
mount /not-root /system /dev/block/subtree
configured product
configured tmpfs
configured system
configured ../other
module enabled mounted
module partial partial
module inactive inactive
module unfinished mounted
module empty mounted
"""
        expected = (
            b"discovered odm\ndiscovered product\ndiscovered vendor\n"
            b"invalid ../other\ninvalid system\ninvalid tmpfs\n"
        )
        for binary in (LEGACY, RUST):
            result = invoke(binary, self.root, table)
            self.assertEqual((result.returncode, result.stdout), (0, expected), result.stderr)

    def test_outside_fixture_aliases_are_not_evidence(self):
        outside = directory(self.root, "outside")
        (outside / "file").touch()
        (self.root / "system-root/bad").symlink_to(outside)
        directory(self.root, "system-root/vendor")
        local = module(self.root, "valid", "vendor", "bad")
        (local / "vendor/file").unlink()
        (local / "vendor").rmdir()
        (local / "vendor").symlink_to(outside, target_is_directory=True)
        result = invoke(RUST, self.root, """mount / /vendor /dev/root
mount / /bad /dev/root
configured vendor
configured bad
module valid mounted
""")
        self.assertEqual((result.returncode, result.stdout), (0, b"invalid bad\n"), result.stderr)

    def test_error_does_not_replace_existing_result(self):
        (self.root / "system-root/loop").symlink_to("loop")
        result = invoke(RUST, self.root, "mount / /loop /dev/root\n")
        self.assertEqual((result.returncode, result.stdout), (1, b""))
        self.assertNotIn(str(self.root).encode(), result.stderr)


def benchmark():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        for target in ("vendor", "product", "odm", "oem"):
            directory(root, "system-root/" + target)
        table = "mount / /vendor /dev/root\nmount / /product /dev/root\n"
        for n in range(1400):
            name = f"m{n:04}"
            module(root, name, "vendor", "odm", "system/product", "system/oem")
            table += f"module {name} mounted\n"
        results = [[], []]
        baseline = None
        for n in range(12):
            which = n % 2
            start = perf_counter()
            actual = invoke((LEGACY, RUST)[which], root, table)
            elapsed = 1000 * (perf_counter() - start)
            assert actual.returncode == 0, actual.stderr
            if baseline is None:
                baseline = actual.stdout
            assert actual.stdout == baseline
            if n >= 2:
                results[which].append(elapsed)
        print(f"Identical 1,400-module fixture: C++ {median(results[0]):.1f} ms, Rust {median(results[1]):.1f} ms")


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
