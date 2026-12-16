"""Check background-work decisions without network, Android, or sleeps."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[1] / "module/hosts-feeds.sh"


class HostsWorkerPollTest(unittest.TestCase):
    def tick(self, hours, mode, last, now=100000, disable=None, source=SOURCE):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            base = root / "data"
            base.mkdir()
            for name, value in (
                ("hours", hours), ("settings", mode), ("attempt", last)
            ):
                if value is not None:
                    (base / f"hosts.{name}").write_text(f"{value}\n")
            if disable:
                (root / disable).touch()
            script = source.read_text().replace("/data/adb/kagami_mount_lab", str(base))
            # Capture a refresh decision without running the real download path.
            script = script.replace('if ! sh "$0" refresh', 'if ! worker-refresh')
            original = root / "hosts-feeds.sh"
            original.write_text(script)
            trace = root / "trace"
            for name, body in {
                "cat": 'exec /usr/bin/cat "$@"',
                "head": 'exec /usr/bin/head "$@"',
                "date": 'printf "%s\\n" "$CLOCK"',
                "sleep": ': > "$STOP"',
                "worker-refresh": ':',
            }.items():
                stub = root / name
                stub.write_text(f'#!/bin/sh\nprintf "%s\\n" "{name} $*" >> "$TRACE"\n{body}\n')
                stub.chmod(0o700)
            subprocess.run(
                ["sh", str(original), "worker"], timeout=5, check=True,
                env=dict(os.environ, PATH=f"{root}:{os.environ['PATH']}",
                         TRACE=str(trace), CLOCK=str(now), STOP=str(root / "disable")),
            )
            if not trace.exists():
                return []
            return [line.split(" ", 1)[0] for line in trace.read_text().splitlines()]

    def test_disabled_schedule_only_checks_schedule(self):
        self.assertEqual(self.tick(0, "kasumi", 0), ["cat", "sleep"])
        self.assertEqual(self.tick("invalid", "kasumi", 0), ["cat", "sleep"])

    def test_disabled_backend_skips_timestamp(self):
        self.assertEqual(self.tick(24, "off", 0), ["cat", "head", "sleep"])
        self.assertEqual(self.tick(None, None, None), ["cat", "head", "sleep"])

    def test_refresh_on_deadline_or_clock_rollback(self):
        due = ["cat", "head", "cat", "date", "worker-refresh", "sleep"]
        self.assertEqual(self.tick(24, "overlay", 100000 - 86400), due)
        self.assertEqual(self.tick(24, "overlay", 100001), due)
        self.assertEqual(self.tick(None, "overlay", None), due)
        self.assertEqual(
            self.tick(24, "overlay", 100000 - 86400 + 1),
            ["cat", "head", "cat", "date", "sleep"],
        )

    def test_stop_markers_are_honoured(self):
        for marker in ["disable", "remove"]:
            self.assertEqual(self.tick(24, "overlay", 0, disable=marker), [])


if __name__ == "__main__":
    unittest.main()
