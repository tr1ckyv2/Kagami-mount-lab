"""Drive existing logging entry points without loading a kernel module."""
import argparse
from pathlib import Path
import os
import subprocess
import tempfile
import unittest

LEGACY = None
RUST = None


def run(binary, folder, boot):
    return subprocess.run([binary, folder, boot], capture_output=True, timeout=5)


def prepared(folder):
    log = folder / "daemon.log"
    old = folder / "daemon.log.old"
    record = folder / "daemon.log.boot"
    (folder / "diagnostic-logging.enabled").touch()
    return log, old, record


def fields(path):
    stat = path.stat()
    return f"{stat.st_dev} {stat.st_ino}"


class DiagnosticRotation(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def for_engines(self):
        for name, binary in (("cpp", LEGACY), ("rust", RUST)):
            folder = self.root / name
            folder.mkdir(mode=0o700)
            yield binary, folder

    def test_never_rotates_twice_in_same_boot(self):
        for binary, folder in self.for_engines():
            log, old, record = prepared(folder)
            log.write_bytes(b"boot-before\n")
            self.assertEqual(run(binary, folder, "boot-a").returncode, 0)
            self.assertEqual(old.read_bytes(), b"boot-before\n")
            self.assertEqual(log.stat().st_mode & 0o777, 0o600)
            self.assertEqual(record.read_text().split()[:2], ["boot-a", "R"])
            log.write_bytes(b"boot-a event\n")
            self.assertEqual(run(binary, folder, "boot-a").returncode, 0)
            self.assertEqual(log.read_bytes(), b"boot-a event\n")
            self.assertEqual(old.read_bytes(), b"boot-before\n")
            self.assertEqual(run(binary, folder, "boot-b").returncode, 0)
            self.assertEqual(old.read_bytes(), b"boot-a event\n")
            self.assertEqual(log.read_bytes(), b"")

    def test_restarts_before_and_after_the_rename(self):
        for binary, folder in self.for_engines():
            log, old, record = prepared(folder)
            log.write_bytes(b"prior boot log\n")
            record.write_text(f"new-boot P {fields(log)}\n")
            # Crash after durable pending marker, before rotating the old inode.
            self.assertEqual(run(binary, folder, "new-boot").returncode, 0)
            self.assertEqual(old.read_bytes(), b"prior boot log\n")
            # Crash after moving the old inode and creating the new log:
            # replay must not overwrite the preserved old boot.
            log.write_bytes(b"new boot first row\n")
            record.write_text(f"new-boot P {fields(old)}\n")
            self.assertEqual(run(binary, folder, "new-boot").returncode, 0)
            self.assertEqual(old.read_bytes(), b"prior boot log\n")
            self.assertEqual(log.read_bytes(), b"new boot first row\n")
            self.assertEqual(record.read_text().split()[:2], ["new-boot", "R"])

    def test_existing_opt_in_and_hardlink_checks_preserved(self):
        for binary, folder in self.for_engines():
            log, old, record = prepared(folder)
            (folder / "diagnostic-logging.enabled").unlink()
            self.assertEqual(run(binary, folder, "disabled").returncode, 0)
            self.assertFalse(log.exists())
            self.assertFalse(record.exists())
            prepared(folder)
            external = folder / "private"
            external.write_bytes(b"never modify\n")
            os.link(external, log)
            self.assertEqual(run(binary, folder, "refuse").returncode, 1)
            self.assertEqual(external.read_bytes(), b"never modify\n")
            self.assertFalse(old.exists())
            self.assertFalse(record.exists())

    def test_rust_marker_refuses_nonregular_file_without_waiting(self):
        log, old, record = prepared(self.root)
        log.write_bytes(b"still here\n")
        os.mkfifo(record)
        self.assertEqual(run(RUST, self.root, "boot").returncode, 1)
        self.assertEqual(log.read_bytes(), b"still here\n")
        self.assertFalse(old.exists())


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("legacy", type=Path)
    p.add_argument("rust", type=Path)
    args = p.parse_args()
    LEGACY, RUST = args.legacy.resolve(), args.rust.resolve()
    unittest.main(argv=[__file__])
