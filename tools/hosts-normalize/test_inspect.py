"""Parity of both existing shell Hosts lookups through the Rust engine."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
BINARY = None


class HostsLookupTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.run = self.dir / "data/kagami_mount_lab/run"
        self.evidence = self.run / ".hosts-evidence.XYZabc"
        self.feeds = self.evidence / "feeds"
        self.feeds.mkdir(parents=True)
        self.boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
        self.full = self.run / "hosts.full"
        self.marker = self.run / "hosts-evidence.current"
        self.ready = self.run / "hosts-ready"
        self.ready.write_text(f"{self.boot} overlay\n")
        (self.evidence / "allow").write_text("allow.example\n")
        (self.evidence / "deny").write_text("allow.example\ndeny.example\n")
        (self.evidence / "manual").write_text("192.0.2.3 manual.example\n")
        (self.evidence / "stock").write_text("127.0.0.1 localhost Stock.Example. # not.example\n")
        (self.feeds / "sources").write_text(f"1 first.example {'a'*64}\n2 second.example {'b'*64}\n")
        (self.feeds / ('a'*64)).write_text("0.0.0.0 allow.example\n0.0.0.0 feed.example\n")
        (self.feeds / ('b'*64)).write_text("0.0.0.0 feed.example\n0.0.0.0 manual.example\n")
        (self.dir / "bin").mkdir()
        self.helper = self.dir / "bin/kagami-hosts-normalize"
        shutil.copyfile(BINARY, self.helper)
        self.helper.chmod(0o700)
        self.script = self.dir / "hosts.sh"
        self.script.write_text((ROOT / "module/hosts.sh").read_text().replace(
            "/data/adb", str(self.dir / "data"),
        ))
        self.payload(
            "127.0.0.1 localhost Stock.Example. # not.example\n"
            "0.0.0.0 deny.example feed.example\n192.0.2.3 manual.example\n"
            "  # 192.0.2.4 feed.example\ninvalid feed.example\n192.0.2.2 # feed.example\n"
            "::1 multi.example\n192.0.2.1 multi.example\n192.0.2.1 multi.example\n"
            + "".join(f"192.0.2.{n} multi.example\n" for n in range(2, 16))
            + "".join(f"192.0.2.{n} capped.example\n" for n in range(1, 16))
            + "0.0.0.0 capped.example\n"
        )

    def payload(self, raw):
        self.full.write_text(raw)
        identity = subprocess.check_output(["stat", "-c", "%i:%s:%Y", self.full], text=True).strip()
        self.marker.write_text(f"{self.boot} {identity} {self.evidence.name}\n")

    def invoke(self, mode, domain, engine="rust"):
        return subprocess.run(
            ["sh", self.script, mode, domain], capture_output=True, timeout=8,
            env={**os.environ, "KAGAMI_HOSTS_ENGINE": engine},
        )

    def test_status_matches_awk(self):
        for name in ("Stock.Example.", "deny.example", "feed.example", "manual.example",
                     "not.example", "multi.example", "capped.example", "unknown.example"):
            with self.subTest(name=name):
                awk = self.invoke("inspect-domain", name, "legacy")
                rust = self.invoke("inspect-domain", name)
                self.assertEqual((rust.returncode, rust.stdout), (0, awk.stdout))
        capped = self.invoke("inspect-domain", "capped.example").stdout.splitlines()
        self.assertEqual(capped[0], b"mixed")
        self.assertEqual(len(capped), 9)
        self.assertNotIn(b"0.0.0.0", capped)

    def test_reasons_match_awk(self):
        for name, expected in (
            ("allow.example", b"reason allow\nfeed 1 first.example\n"),
            ("deny.example", b"reason deny\n"),
            ("manual.example", b"reason manual\nfeed 2 second.example\n"),
            ("feed.example", b"reason feed\nfeed 1 first.example\nfeed 2 second.example\n"),
            ("STOCK.example.", b"reason none\nstock\n"),
            ("absent.example", b"reason none\n"),
        ):
            with self.subTest(name=name):
                for engine in ("legacy", "rust"):
                    result = self.invoke("inspect-domain-why", name, engine)
                    self.assertEqual((result.returncode, result.stdout), (0, expected), result.stderr)

    def test_boot_and_snapshot_gates_are_preserved(self):
        self.marker.write_text("bad marker\n")
        status = self.invoke("inspect-domain-why", "feed.example")
        self.assertEqual((status.returncode, status.stdout), (0, b"unverified\n"))
        self.ready.unlink()
        for mode in ("inspect-domain", "inspect-domain-why"):
            result = self.invoke(mode, "feed.example")
            self.assertEqual((result.returncode, result.stdout), (0, b"not_ready\n"))
        for domain in ("invalid", "bad..example", "1.2.3", "x.example\n"):
            result = self.invoke("inspect-domain", domain)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(result.stdout)

    def test_late_snapshot_failure_does_not_return_partial_evidence(self):
        (self.feeds / ("b" * 64)).unlink()
        result = self.invoke("inspect-domain-why", "feed.example")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(result.stdout)
        self.assertNotIn(str(self.dir).encode(), result.stderr)

    def test_marker_is_rechecked_after_successful_rust_analysis(self):
        real = self.helper.with_name("actual-rust-helper")
        self.helper.rename(real)
        self.helper.write_text(
            '#!/bin/sh\n'
            f'printf "new marker\\n" > "{self.marker}"\n'
            f'exec "{real}" "$@"\n'
        )
        self.helper.chmod(0o700)
        result = self.invoke("inspect-domain-why", "feed.example")
        self.assertEqual((result.returncode, result.stdout), (0, b"unverified\n"))

    def test_missing_helper_uses_legacy(self):
        self.helper.unlink()
        result = self.invoke("inspect-domain", "deny.example")
        self.assertEqual((result.returncode, result.stdout), (0, b"blocked\n0.0.0.0\n"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    BINARY = parser.parse_args().binary.resolve()
    unittest.main(argv=[__file__])
