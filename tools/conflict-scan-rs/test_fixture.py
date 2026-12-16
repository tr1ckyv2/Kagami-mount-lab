"""Compare the linked Rust ABI output against Kagami's native conflict preview."""
import argparse
import json
from pathlib import Path
from statistics import median
import subprocess
import tempfile
from time import perf_counter
import unittest

BINARY = None


def invoke(engine, root, *modules):
    return subprocess.run(
        [BINARY, engine, root, *modules], capture_output=True, timeout=12,
    )


def row(root, module, name, symlink=False):
    file = root / module / name
    file.parent.mkdir(parents=True, exist_ok=True)
    if symlink:
        file.symlink_to("/this-is-never-opened/nonexistent")
    else:
        file.touch()


class ConflictTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_native_output_parity(self):
        root = self.root
        for module, name in (
            ("one", "system/etc/target"),
            ("two", "system/etc/target/subdir"),
            ("three", "system/etc/target/subdir/file"),
            ("one", "system/etc/key"),
            ("two", "system/etc/key"),
            ("three", 'vendor/ü-test/quote"'),
            ("one", 'vendor/ü-test/quote"'),
        ):
            row(root, module, name)
        row(root, "two", "system/etc/link", symlink=True)
        row(root, "three", "system/etc/link", symlink=True)
        ids = ("two", "three", "one", "two")
        rust = invoke("rust", root, *ids)
        legacy = invoke("legacy", root, *ids)
        self.assertEqual((rust.returncode, rust.stdout), (0, legacy.stdout))
        report = json.loads(rust.stdout)
        self.assertEqual(len(report), 5)
        self.assertEqual(report[-1]["descendants"][0]["file"], "/system/etc/target/subdir/file")

    def test_parent_and_partition_links_are_not_followed(self):
        row(self.root, "real", "system/file")
        (self.root / "alias").symlink_to(self.root / "real")
        (self.root / "other").mkdir()
        (self.root / "other/system").symlink_to(self.root / "real/system")
        for module in ("alias", "other"):
            result = invoke("rust", self.root, module)
            self.assertEqual((result.returncode, result.stdout), (1, b""))

    def test_timeout_empty_and_deep_fail_atomic(self):
        (self.root / "empty").mkdir()
        self.assertEqual(invoke("rust", self.root, "empty").stdout, b"[]\n")
        result = invoke("timeout", self.root, "empty")
        self.assertEqual((result.returncode, result.stdout), (124, b""))
        row(self.root, "empty", "system/" + "d/" * 65 + "file")
        result = invoke("rust", self.root, "empty")
        self.assertEqual((result.returncode, result.stdout), (1, b""))


def benchmark():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        modules = [f"m{i:02}" for i in range(32)]
        for i, module in enumerate(modules):
            for index in range(1500):
                row(root, module, f"system/etc/group{index // 75:02}/file{index + i * 100:05}")
        results = {"legacy": [], "rust": []}
        baseline = None
        for i in range(12):
            engine = ("legacy", "rust")[i % 2]
            start = perf_counter()
            result = invoke(engine, root, *modules)
            elapsed = (perf_counter() - start) * 1000
            assert result.returncode == 0, result.stderr
            if baseline is None:
                baseline = result.stdout
            assert baseline == result.stdout
            if i >= 2:
                results[engine].append(elapsed)
        for engine, samples in results.items():
            print(f"{engine}: {median(samples):.1f} ms (48,000 synthetic files; matching JSON)")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("binary", type=Path)
    p.add_argument("--benchmark", action="store_true")
    args = p.parse_args()
    BINARY = args.binary.resolve()
    if args.benchmark:
        benchmark()
    else:
        unittest.main(argv=[__file__])
