"""Exercise pending APKs and boot snapshots without an Android mount."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
import zipfile


class ApkStagingTest(unittest.TestCase):
    def test_boot_snapshot_and_removal(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            downloads = root / "Download"
            downloads.mkdir()
            boot = root / "boot"
            boot.write_text("aa")
            script = root / "apks.sh"
            source = Path(__file__).resolve().parents[1] / "module/apks.sh"
            script.write_text(source.read_text().replace("/sdcard/Download", str(downloads))
                              .replace("/data/adb/kagami_mount_lab", str(root / "data"))
                              .replace("/proc/sys/kernel/random/boot_id", str(boot)))
            chcon = root / "chcon"
            chcon.write_text("#!/bin/sh\nexit 0\n")
            chcon.chmod(0o755)

            def run(*args, ok=True):
                result = subprocess.run(["sh", script, *args], capture_output=True, text=True,
                                        env={**os.environ, "PATH": tmp + ":" + os.environ["PATH"]})
                self.assertEqual(result.returncode == 0, ok, result.stderr)
                return result.stdout.strip()

            name = "Test app.apk"
            archive = downloads / name
            archive.write_bytes(b"invalid")
            run("add", name, ok=False)
            run("add", "../escape.apk", ok=False)
            with zipfile.ZipFile(archive, "w") as z:
                z.writestr("AndroidManifest.xml", bytes.fromhex("03000800"))
            run("add", name)
            self.assertEqual(run("pending"), name)
            run("prepare")
            snapshot = next((root / "data/run/apk-snapshots/aa").rglob("base.apk"))
            run("remove", name)
            run("prepare")
            self.assertEqual(snapshot.read_bytes(), archive.read_bytes())
            boot.write_text("bb")
            run("prepare")
            self.assertFalse(snapshot.exists())
            self.assertEqual(run("pending"), "")


if __name__ == "__main__":
    unittest.main()
