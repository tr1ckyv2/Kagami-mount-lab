#!/usr/bin/env python3
"""Exercise the opt-in DNS helper without touching the host network or settings."""
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / "module/dns.sh").read_text()
SETTINGS = r"""
printf 'settings %s\n' "$*" >> "$TEST_CALLS"
[ "$*" = 'get global private_dns_mode' ] || exit 98
count=0
[ ! -f "$TEST_DATA/count" ] || count=$(cat "$TEST_DATA/count")
count=$((count+1))
echo "$count" > "$TEST_DATA/count"
[ "$count" -gt "$TEST_DELAY" ] || exit 1
if [ "$TEST_CHANGE" = during_read ]; then echo off > "$TEST_DATA/dns.profile"; fi
printf '%s\n' "$TEST_MODE"
"""
IPTABLES = r"""
printf 'iptables %s\n' "$*" >> "$TEST_CALLS"
case " $* " in
    *' -I OUTPUT 1 -p tcp '*) [ "$TEST_NAT_FAIL" = no ];;
    *' -S '*) echo '-A KGM_DNS_V2_IPV4 -j DNAT --to-destination 9.9.9.11';;
    *) exit 0;;
esac
"""
SLEEP = r"""
if [ "$TEST_CHANGE" = yes ]; then echo off > "$TEST_DATA/dns.profile"; fi
[ "$TEST_WAIT" = no ] || /bin/sleep 0.25
"""


class DnsRoutingTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="kagami-dns-")
        self.addCleanup(temp.cleanup)
        self.data = Path(temp.name)
        bin_dir = self.data / "bin"
        bin_dir.mkdir()
        for name, source in (("settings", SETTINGS), ("iptables", IPTABLES), ("sleep", SLEEP),
                             ("ip6tables", 'echo "unexpected IPv6" >> "$TEST_CALLS"; exit 99')):
            command = bin_dir / name
            command.write_text("#!/bin/sh\n" + source)
            command.chmod(0o700)
        self.calls = self.data / "calls"
        self.calls.touch()
        boot = self.data / "boot"
        boot.write_text("fixture\n")
        self.script = self.data / "dns.sh"
        self.script.write_text(SOURCE.replace("base=/data/adb/kagami_mount_lab", f"base={self.data}")
                                     .replace("/proc/sys/kernel/random/boot_id", str(boot)))
        self.env = dict(os.environ, PATH=str(bin_dir)+os.pathsep+os.environ["PATH"],
                        TEST_DATA=str(self.data), TEST_CALLS=str(self.calls), TEST_MODE="off",
                        TEST_DELAY="0", TEST_NAT_FAIL="no", TEST_CHANGE="no", TEST_WAIT="no")
        self.state = self.data / "run/dns.fixture/status"

    def run_script(self, *args):
        return subprocess.run(["sh", str(self.script), *args], env=self.env,
                              capture_output=True, text=True, timeout=5)

    def wait_state(self, expected):
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            if self.state.exists() and self.state.read_text().strip() == expected:
                return
            time.sleep(.02)
        self.fail(f"Expected {expected}; observed {self.state.read_text() if self.state.exists() else None}")

    def select_quad9(self):
        self.assertEqual(self.run_script("save", "quad9").returncode, 0)

    def test_uninstall_only_removes_current_boot_rules(self):
        self.assertEqual(self.run_script("uninstall").returncode, 0)
        self.assertEqual(self.calls.read_text(), "")
        self.select_quad9()
        self.run_script("boot")
        self.wait_state("quad9 (IPv4)")
        self.assertEqual(self.run_script("uninstall").returncode, 0)
        calls = self.calls.read_text()
        for proto in ("udp", "tcp"):
            self.assertIn(f" -D OUTPUT -p {proto} --dport 53 -j KGM_DNS_V2_IPV4", calls)
        self.assertIn(" -X KGM_DNS_V2_IPV4", calls)

    def test_default_off_and_invalid_custom(self):
        self.assertEqual(self.run_script("boot").returncode, 0)
        self.assertFalse(self.state.exists())
        self.assertEqual(self.calls.read_text(), "")
        self.assertNotEqual(self.run_script("save", "custom", "256.1.2.3", "1.1.1.1").returncode, 0)
        self.assertEqual(self.run_script("save", "custom", "1.1.1.1", "1.0.0.1", "::1", "-").returncode, 0)
        self.assertEqual((self.data / "dns.profile").read_text(), "custom 1.1.1.1 1.0.0.1 - -\n")

    def test_waits_without_blocking_boot_and_only_routes_device_ipv4(self):
        self.select_quad9()
        self.env.update(TEST_DELAY="2", TEST_WAIT="yes")
        self.assertIn("pending", self.run_script("boot").stdout)
        self.assertIn("pending", self.state.read_text())
        self.wait_state("quad9 (IPv4)")
        calls = self.calls.read_text()
        self.assertEqual(calls.count("settings get"), 3)
        self.assertIn(" -I OUTPUT 1 -p tcp ", calls)
        self.assertIn(" -I OUTPUT 1 -p udp ", calls)
        self.assertNotRegex(calls, r"IPv6|PREROUTING|addrtype|settings (put|delete)")
        self.assertEqual(self.run_script("connection").stdout.strip(), "connected quad9 (IPv4)")
        self.assertEqual(self.run_script("boot").returncode, 0)
        self.assertEqual(self.calls.read_text().count(" -N "), 1)

    def test_private_dns_is_not_disabled(self):
        self.select_quad9()
        self.env["TEST_MODE"] = "hostname"
        self.assertEqual(self.run_script("boot").returncode, 0)
        self.wait_state("blocked (Android Private DNS)")
        self.assertEqual(self.calls.read_text().strip(), "settings get global private_dns_mode")

    def test_missing_android_settings_do_not_apply_rules(self):
        self.select_quad9()
        self.env["TEST_DELAY"] = "100"
        self.assertEqual(self.run_script("boot").returncode, 0)
        self.wait_state("failed (Android settings unavailable)")
        self.assertNotIn("iptables", self.calls.read_text())

    def test_profile_changed_while_waiting(self):
        self.select_quad9()
        self.env["TEST_CHANGE"] = "yes"
        self.assertEqual(self.run_script("boot").returncode, 0)
        self.wait_state("inactive (profile changed)")
        self.assertNotIn("iptables", self.calls.read_text())

    def test_change_during_settings_read(self):
        self.select_quad9()
        self.env["TEST_CHANGE"] = "during_read"
        self.assertEqual(self.run_script("boot").returncode, 0)
        self.wait_state("inactive (profile changed)")
        self.assertNotIn("iptables", self.calls.read_text())

    def test_legacy_restore_preserves_backup_when_settings_unavailable(self):
        backup = self.data / "dns.private-before"
        backup.write_text("hostname")
        self.env["TEST_DELAY"] = "1"
        self.assertNotEqual(self.run_script("restore").returncode, 0)
        self.assertEqual(backup.read_text(), "hostname")

    def test_multiline_custom_address_is_rejected(self):
        self.select_quad9()
        self.assertNotEqual(self.run_script("save", "custom", "1.1.1.1\n8.8.8.8", "9.9.9.9").returncode, 0)
        self.assertTrue((self.data / "dns.profile").read_text().startswith("quad9 "))

    def test_rolls_back_partial_nat_rules(self):
        self.select_quad9()
        self.env["TEST_NAT_FAIL"] = "yes"
        self.assertEqual(self.run_script("boot").returncode, 0)
        self.wait_state("failed")
        calls = self.calls.read_text()
        for operation in (" -D OUTPUT -p udp ", " -F KGM_DNS_V2_IPV4", " -X KGM_DNS_V2_IPV4"):
            self.assertIn(operation, calls)


if __name__ == "__main__":
    unittest.main()
