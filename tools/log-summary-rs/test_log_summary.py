"""Exercise the diagnostics shell's existing logging section in isolation."""
import argparse
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
BINARY = None
HEADING = "Recent warning/error sequence (up to 160):"


class LogSummary(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.root = root
        self.log = root / "daemon.log"
        script = (ROOT / "module/diagnostics.sh").read_text()
        start = script.index("for log in daemon.log daemon.log.old; do")
        end = script.index('\nif [ -n "$ui_frames" ]', start)
        (root / "bin").mkdir()
        self.helper = root / "bin/kagami-log-summary"
        shutil.copyfile(BINARY, self.helper)
        self.helper.chmod(0o700)
        self.script = root / "log-section.sh"
        self.script.write_text("d=" + shlex.quote(str(root)) + "\nexport LC_ALL=C\n"
                               "note() { printf '%s %s\\n' \"$1\" \"$2\"; }\n"
                               + script[start:end] + "\n")

    def run_section(self, engine):
        return subprocess.run(
            ["sh", self.script], text=True, capture_output=True, timeout=10,
            env={**os.environ, "KAGAMI_LOG_SUMMARY_ENGINE": engine},
        )

    def test_group_counts_and_recent_order_match_actual_awk(self):
        rows = [
            "early-boot +01.02 [WARN] flock bad file descriptor",
            "[ERROR] DNS permission denied",
            "early-boot +12.125 [WARN] recovery readonly read-only file system raw/secret",
            "notes [ERROR] mount input/output error",
            "[INFO] finit_module",
            "[WARN] APK download timed out account=ahmet",
            "[WARN] hostS file not found",
            "[WARN] mount resource busy",
            "[WARN] mount no space left",
            "[WARN] mount with undefined issue",
            "[INFO] [WARN] [ERROR] omitted-private-stuff",
            "irrelevant /sensitive/path",
        ]
        raw = "\n".join("[ERROR] old secret " + str(i) for i in range(32)) + "\n"
        raw += "\n".join(rows * 100) + "\n"
        self.log.write_text(raw)
        a, b = self.run_section("legacy"), self.run_section("rust")
        self.assertEqual((a.returncode, b.returncode), (0, 0))
        old = a.stdout.split(HEADING)
        new = b.stdout.split(HEADING)
        self.assertEqual(len(old), 2)
        self.assertEqual(sorted(old[0].splitlines()), sorted(new[0].splitlines()))
        self.assertEqual(old[1], new[1])
        self.assertNotIn("secret", b.stdout)
        self.assertNotIn("account=", b.stdout)
        self.assertNotIn("private-stuff", b.stdout)
        self.assertEqual(len(new[1].strip().splitlines()) - 1, 160)

    def test_capped_window_ignores_a_partial_first_line(self):
        self.log.write_bytes(b"[ERROR] hosts " + b"/private/log/path" * 80_000 +
                             b" [ERROR] missing file\n[WARN] mount permission denied\n")
        result = self.run_section("rust")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Log window limited by byte budget.", result.stdout)
        self.assertIn("WARN mount=1", result.stdout)
        self.assertNotIn("ERROR hosts", result.stdout)
        self.assertNotIn("private", result.stdout)

    def test_fallback_and_nonregular_inputs(self):
        self.log.write_text("[INFO] hostS\n")
        rust = self.run_section("rust")
        self.helper.unlink()
        self.assertEqual(rust.stdout, self.run_section("rust").stdout)
        self.log.unlink()
        os.mkfifo(self.log)
        run = subprocess.run([BINARY, self.log], capture_output=True, timeout=2)
        self.assertEqual((run.returncode, run.stdout), (1, b""))
        self.log.unlink()
        (self.root / "real").write_text("[ERROR] test\n")
        self.log.symlink_to(self.root / "real")
        run = subprocess.run([BINARY, self.log], capture_output=True, timeout=2)
        self.assertEqual((run.returncode, run.stdout), (1, b""))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("binary", type=Path)
    BINARY = p.parse_args().binary.resolve()
    unittest.main(argv=[__file__])
