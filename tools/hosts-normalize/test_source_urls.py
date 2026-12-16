"""Run the real source-settings command with old and new URL engines."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
BINARY = None


class SourceUrls(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / "bin").mkdir()
        self.helper = self.root / "bin/kagami-hosts-normalize"
        shutil.copyfile(BINARY, self.helper)
        self.helper.chmod(0o700)
        self.script = self.root / "hosts-feeds.sh"
        self.script.write_text((ROOT / "module/hosts-feeds.sh").read_text().replace(
            "/data/adb/kagami_mount_lab", str(self.root),
        ))
        self.saved = self.root / "hosts.sources"

    def save(self, engine, value):
        return subprocess.run(
            ["sh", self.script, "save", value], capture_output=True, timeout=6,
            env={**os.environ, "KAGAMI_HOSTS_ENGINE": engine},
        )

    def test_legacy_grammar_order_and_no_partial_write(self):
        root = "https://Fixture.invalid/"
        options = [
            ("", True), ("\n\t  \n", True), (root, True),
            (root + "ü?x=%20#tag\n" + root + "\n" + root, True),
            ("\n" * 15 + root, True), ("\n" * 16 + root, False),
            ("\n".join(root + str(i) for i in range(16)), True),
            ("\n".join(root + str(i) for i in range(17)), False),
            (root + "a" * (2048 - len(root)), True),
            (root + "a" * (2049 - len(root)), False),
        ]
        options += [(root + "\n" + value, False) for value in (
            "http://fixture.invalid/", "https://fixture.invalid", "HTTPS://fixture.invalid/",
            "https://user@fixture.invalid/", "https://fixture.invalid:443/", "https://[::1]/",
            "https:///file", "https://fixture.invalid/file\r",
            "https://fixture.invalid/a b", "\x1bhttps://fixture.invalid/",
        )]
        for value, valid in options:
            with self.subTest(length=len(value), prefix=value[:40]):
                observed = []
                for engine in ("legacy", "rust"):
                    self.saved.write_bytes(b"keep\n")
                    result = self.save(engine, value)
                    observed.append((result.returncode == 0, self.saved.read_bytes()))
                self.assertEqual(observed[0], observed[1])
                self.assertEqual(observed[1][0], valid)
                if not valid:
                    self.assertEqual(observed[1][1], b"keep\n")

    def test_bounded_direct_input_never_emits_valid_prefix_on_failure(self):
        result = subprocess.run(
            [self.helper, "--source-urls-v1"], input=b"https://fixture.invalid/\n" + b" " * 40960,
            capture_output=True, timeout=5,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b"")

    def test_missing_helper_keeps_existing_shell_path(self):
        self.helper.unlink()
        self.assertEqual(self.save("rust", "https://fixture.invalid/file").returncode, 0)
        self.assertEqual(self.saved.read_bytes(), b"https://fixture.invalid/file\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    BINARY = parser.parse_args().binary.resolve()
    unittest.main(argv=[__file__])
