import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/rro-preflight.py"
SPEC = importlib.util.spec_from_file_location("rro_preflight", SCRIPT)
rro = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(rro)
MANIFEST = """<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.sample.overlay">
<overlay android:targetPackage="dev.sample.target" android:targetName="Theme" android:resourcesMap="@xml/overlays"/>
<application android:hasCode="false"/>
</manifest>"""


class RroPreflightTest(unittest.TestCase):
    def test_manifest_checks(self):
        self.assertEqual(rro.declaration(MANIFEST)["target_name"], "Theme")
        self.assertIsNone(rro.declaration("<manifest/>"))
        for invalid in (
            MANIFEST.replace('android:hasCode="false"', 'android:hasCode="true"'),
            MANIFEST.replace('android:targetPackage="dev.sample.target"', ""),
            MANIFEST.replace("<application", "<overlay/><application"),
            "<!DOCTYPE manifest><manifest/>",
            "<manifest>",
        ):
            with self.subTest(invalid=invalid), self.assertRaises((ValueError, rro.ET.ParseError)):
                rro.declaration(invalid)

    def test_observed_evidence(self):
        for snapshot, status in (
            ("dev.sample.target\n[X] dev.sample.overlay", "enabled"),
            ("dev.sample.target\n[ ] dev.sample.overlay", "disabled"),
            ("dev.sample.target\n[x] dev.sample.overlay", "enabled"),
            ("dev.sample.target\n--- dev.sample.overlay", "unavailable"),
            ("dev.other\n[X] dev.sample.overlay", "different_target"),
            ("dev.sample.target\n[X] dev.other", "not_listed"),
            ("dev.sample.target\n[X] dev.sample.overlay\n[ ] dev.sample.overlay", "unmeasured"),
            ("dev.sample.target\n[X] dev.sample.overlay\nunrecognized output", "unmeasured"),
            ("", "unmeasured"),
        ):
            with self.subTest(snapshot=snapshot):
                self.assertEqual(rro.observed_status(snapshot, "dev.sample.overlay", "dev.sample.target"), status)

    def test_cli_expectation_and_redaction(self):
        with tempfile.TemporaryDirectory() as temporary:
            manifest = Path(temporary) / "AndroidManifest.xml"
            observed = Path(temporary) / "observed.txt"
            manifest.write_text(MANIFEST)
            observed.write_text("dev.sample.target\n[ ] dev.sample.overlay\n")
            command = [sys.executable, str(SCRIPT), str(manifest), "--observed", str(observed), "--expect", "enabled"]
            text = subprocess.check_output(command, text=True)
            self.assertEqual(json.loads(text)["comparison"], "differs")
            self.assertNotIn("dev.sample", text)
            self.assertIn("dev.sample.overlay", subprocess.check_output(command + ["--include-packages"], text=True))
            observed.write_text("dev.sample.target\n[ ] dev.other\n")
            report = json.loads(subprocess.check_output(command, text=True))
            self.assertEqual(report["observed"], "not_listed")
            self.assertEqual(report["comparison"], "unmeasured")
            observed.write_text("x" * (rro.MAX_BYTES + 1))
            self.assertEqual(rro.run(manifest, observed, "enabled")["observed"], "unmeasured")


if __name__ == "__main__":
    unittest.main()
