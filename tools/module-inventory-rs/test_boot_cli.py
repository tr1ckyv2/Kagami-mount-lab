"""Test both implementations using the real boot-history.sh entry point."""
import argparse
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
BINARY = None


class BootCli(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.base = self.root / "state"
        self.mods = self.root / "modules"
        self.bootfile = self.root / "boot"
        self.record = self.base / "boot-inventory.v1"
        self.script = self.root / "boot-history.sh"
        self.helper = self.root / "bin/kagami-boot-inventory"
        for path in (self.base, self.mods, self.helper.parent):
            path.mkdir()
        shutil.copyfile(BINARY, self.helper)
        self.helper.chmod(0o700)
        text = (ROOT / "module/boot-history.sh").read_text()
        paths = {"base": self.base, "modules": self.mods, "bootfile": self.bootfile}
        lines = []
        for line in text.splitlines():
            key = line.split("=", 1)[0]
            lines.append(f"{key}={shlex.quote(str(paths[key]))}" if key in paths else line)
        self.script.write_text("\n".join(lines) + "\n")
        self.boot(1)

    def boot(self, index):
        self.bootfile.write_text(f"00000000-0000-0000-0000-{index:012x}\n")

    def call(self, command, engine):
        return subprocess.run(
            ["sh", self.script, command], capture_output=True, timeout=10,
            env={**os.environ, "KAGAMI_BOOT_INVENTORY_ENGINE": engine},
        )

    def module(self, name, data):
        directory = self.mods / name
        directory.mkdir()
        (directory / "module.prop").write_bytes(data)
        return directory

    def get(self, engine):
        result = self.call("compare", engine)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_roundtrip_byte_parity_and_mixed_engines(self):
        earlier = self.module("sample", b"id=ignored\nversionCode=0001\r\nversionCode=7\n")
        self.module("remove.me", b"versionCode=2\n")
        stable = self.module("Stable-Module", b"versionCode=bad\nversionCode=88\n")
        (stable / "skip_mount").symlink_to(self.root / "missing")
        self.module("longversion", b"versionCode=1234567890123\nversionCode=7\n")
        (self.mods / "symbolic").symlink_to(earlier)
        self.assertEqual(self.get("rust")["status"], "no_baseline")
        self.assertEqual(self.call("capture", "legacy").returncode, 0)
        reference = self.record.read_bytes()
        self.record.unlink()
        result = self.call("capture", "rust")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(reference, self.record.read_bytes())
        self.assertEqual(self.record.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.get("rust")["status"], "no_baseline")
        self.boot(2)
        (earlier / "remove").touch()
        (earlier / "disable").touch()
        (self.mods / "remove.me/module.prop").unlink()
        self.module("added", b"versionCode=42\n")
        expected = {"schema": 1, "status": "observed", "added": 1, "changed": 1, "removed": 1}
        self.assertEqual(self.get("legacy"), expected)
        self.assertEqual(self.get("rust"), expected)
        self.assertEqual(self.call("capture", "rust").returncode, 0)
        self.assertEqual(self.get("legacy"), expected)
        self.assertEqual(self.get("rust"), expected)
        old = self.record.read_bytes()
        self.assertEqual(self.call("capture", "rust").returncode, 0)
        self.assertEqual(self.record.read_bytes(), old)
        self.boot(3)
        self.assertEqual(self.get("rust")["changed"], 0)
        self.assertEqual(self.call("capture", "legacy").returncode, 0)
        self.assertEqual(self.get("rust")["changed"], 0)

    def test_overflow_and_malformed_baselines_fail_without_overwrite(self):
        for i in range(257):
            self.module(f"item-{i}", b"versionCode=1\n")
        result = self.call("capture", "rust")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.record.exists())
        for bad in [
            b"@" * 80001, b"@current bad\n@complete\n",
            b"@current 00000000-0000-0000-0000-000000000001\nsample 1 enabled\nsample 1 enabled\n@complete\n",
            b"@current 00000000-0000-0000-0000-000000000001\nsample 1 enabled\n",
        ]:
            self.record.write_bytes(bad)
            for action in ("capture", "compare"):
                result = self.call(action, "rust")
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b"")
                self.assertEqual(self.record.read_bytes(), bad)

    def test_missing_helper_keeps_existing_stock_script(self):
        self.helper.unlink()
        self.module("sample", b"versionCode=3\n")
        self.assertEqual(self.call("capture", "rust").returncode, 0)
        self.assertIn(b"sample 3 enabled\n", self.record.read_bytes())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    BINARY = parser.parse_args().binary.resolve()
    unittest.main(argv=[__file__])
