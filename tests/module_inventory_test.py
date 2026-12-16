"""Regression fixtures for the legacy Python inventory test oracle."""
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "tools/module-inventory-rs/tests/legacy_inventory.py"
SPEC = importlib.util.spec_from_file_location("module_inventory", SCRIPT)
inventory = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(inventory)


class InventoryTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name) / "modules"
        self.root.mkdir()

    def file(self, relative):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("never inspected")
        return path

    def test_overlaps_aliases_and_once_per_directory(self):
        self.file("beta/vendor/etc/shared.xml")
        self.file("alpha/system/vendor/etc/shared.xml")
        self.file("alpha/vendor/etc/shared.xml")
        self.file("alpha/system/etc/local")
        self.file("beta/system/etc/Local")
        self.file("beta/docs/system/vendor/etc/shared.xml")
        self.file("gamma/system/etc/local")
        with patch.object(inventory.os, "scandir", wraps=inventory.os.scandir) as scandir:
            report = inventory.scan(self.root, include_paths=True)
        paths = [Path(call.args[0]) for call in scandir.call_args_list]
        self.assertEqual(len(paths), len(set(paths)))
        self.assertNotIn(self.root / "beta/docs", paths)
        self.assertEqual(report["counts"], dict(
            modules=3, files=6, conflicts=2, skipped_symlinks=0, errors=0))
        self.assertEqual(report["conflicts"], [
            dict(target="/system/etc/local", modules=["alpha", "gamma"]),
            dict(target="/vendor/etc/shared.xml", modules=["alpha", "beta"]),
        ])
        self.assertTrue(report["complete"])

    def test_links_never_traversed(self):
        outside = self.root.parent / "outside"
        outside.mkdir()
        (outside / "private").touch()
        self.file("alpha/system/etc/local")
        (self.root / "alpha/system/link").symlink_to(outside, target_is_directory=True)
        (self.root / "alpha/system/file-link").symlink_to(outside / "private")
        (self.root / "module-link").symlink_to(outside, target_is_directory=True)
        report = inventory.scan(self.root, include_paths=True)
        self.assertEqual(report["counts"]["skipped_symlinks"], 3)
        self.assertEqual(report["counts"]["files"], 1)
        self.assertIsNone(inventory.scan(self.root / "module-link"))

    def test_cli_redaction_and_exit_codes(self):
        self.file("alpha/system/etc/private")
        self.file("beta/system/etc/private")
        run = subprocess.run(
            [sys.executable, str(SCRIPT), str(self.root), "--fail-on-conflict"],
            capture_output=True, text=True, check=False)
        self.assertEqual(run.returncode, 1)
        self.assertEqual(json.loads(run.stdout)["counts"]["conflicts"], 1)
        for sensitive in ("alpha", "beta", "private", str(self.root)):
            self.assertNotIn(sensitive, run.stdout)
        self.assertEqual(json.loads(run.stdout)["conflicts"], [])
        detailed = subprocess.run(
            [sys.executable, str(SCRIPT), str(self.root), "--include-paths"],
            capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(detailed.stdout)["conflicts"][0]["target"], "/system/etc/private")

    def test_incomplete_and_bounded(self):
        self.file("alpha/system/etc/a")
        self.file("beta/system/etc/a")
        partial = inventory.scan(self.root, max_entries=1)
        self.assertFalse(partial["complete"])
        self.assertEqual(partial["entries_scanned"], 1)
        with patch.object(inventory, "MAX_DETAILS", 0):
            report = inventory.scan(self.root, include_paths=True)
        self.assertTrue(report["details_truncated"])
        self.assertEqual(report["counts"]["conflicts"], 1)
        with patch.object(inventory.os, "scandir", side_effect=PermissionError):
            denied = inventory.scan(self.root)
        self.assertFalse(denied["complete"])
        self.assertEqual(denied["counts"]["errors"], 1)


if __name__ == "__main__":
    unittest.main()
