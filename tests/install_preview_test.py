import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from zipfile import ZipFile, ZipInfo

TOOL = Path(__file__).resolve().parents[1] / "scripts/install-preview.py"
PROP = "id=kagami_mount_lab\nversion=v1\nversionCode=1\nmetamodule=true\n"


class InstallPreview(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.package = self.root / "package.zip"

    def write(self, files=()):
        with ZipFile(self.package, "w") as archive:
            archive.writestr("module.prop", PROP)
            for name, data in files:
                archive.writestr(name, data)

    def cli(self, *args):
        return subprocess.run(["python3", str(TOOL), str(self.package), *map(str, args)],
                              capture_output=True, text=True, timeout=5)

    def test_metadata_and_hooks_without_execution(self):
        self.write([("customize.sh", "touch SHOULD_NOT_EXIST"), ("system/vendor/etc/foo", "")])
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)["package"]
        self.assertEqual(payload["hooks_present"], ["customize.sh"])
        self.assertEqual(payload["partitions_present"], ["system", "vendor"])
        self.assertEqual(payload["execution"], "not_attempted")

    def test_offline_manager_state_and_switch(self):
        local = self.root / "modules/kagami_mount_lab"
        local.mkdir(parents=True)
        (local / "disable").touch()
        (self.root / "modules_update/kagami_mount_lab").mkdir(parents=True)
        self.write()
        result = json.loads(self.cli("--state-root", self.root, "--current-provider", "other").stdout)
        self.assertEqual(result["installed"]["disable"], "present")
        self.assertEqual(result["staged"]["directory"], "present")
        self.assertEqual(len(result["notices"]), 3)
        self.assertEqual(result["live_mounts"], "unmeasured")

    def test_ambiguous_member_layouts_rejected(self):
        for names in [("./module.prop",), ("../bad",), ("a", "a/b"), ("/absolute",)]:
            with self.subTest(names=names):
                self.write([(name, "") for name in names])
                self.assertEqual(self.cli().returncode, 2)

    def test_symlink_member_rejected(self):
        info = ZipInfo("link")
        info.create_system = 3
        info.external_attr = 0o120777 << 16
        self.write([(info, "target")])
        self.assertEqual(self.cli().returncode, 2)

    def test_unreadable_or_unknown_markers_not_treated_as_absent(self):
        local = self.root / "modules/kagami_mount_lab"
        local.mkdir(parents=True)
        (local / "disable").symlink_to("missing")
        self.write()
        result = json.loads(self.cli("--state-root", self.root).stdout)
        self.assertEqual(result["installed"]["disable"], "unknown")
        self.assertEqual(result["notices"], [])

    def test_removal_separates_checkpoint_and_settings_without_writes(self):
        local = self.root / "kagami_mount_lab"
        local.mkdir()
        config = local / "config.json"
        config.write_text('{"mirror_dir": "/external"}')
        checkpoint = local / "config.json.checkpoint"
        checkpoint.write_text("fixture")
        self.write()
        result = self.cli("--removal-snapshot", self.root)
        report = json.loads(result.stdout)["removal_preview"]
        self.assertEqual(report["manual_checkpoint"]["policy"], "retain_regular_file")
        self.assertEqual(report["settings"]["policy"], "remove_on_success")
        self.assertNotIn("/external", result.stdout)
        self.assertEqual(checkpoint.read_text(), "fixture")
        self.assertTrue(config.is_file())
