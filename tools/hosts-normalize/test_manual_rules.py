#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Compare actual Hosts settings saves under legacy and Rust engines."""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
BINARY = None


class ManualRulesTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.data = self.root / "data"
        (self.data / "modules").mkdir(parents=True)
        (self.root / "bin").mkdir()
        for script in ("hosts.sh", "hosts-feeds.sh"):
            body = (ROOT / "module" / script).read_text()
            (self.root / script).write_text(body.replace("/data/adb", str(self.data)))
        cp = self.root / "bin" / "normalizer"
        shutil.copyfile(BINARY, cp)
        cp.chmod(0o700)
        self.helper = self.root / "bin" / "kagami-hosts-normalize"
        self.helper.write_text("""#!/bin/sh
printf '%s\n' "$1" >> "$CALLS"
exec "$REAL_RUST_TOOL" "$@"
""")
        self.helper.chmod(0o700)
        self.calls = self.root / "calls"
        self.control_env = {**os.environ, "CALLS": str(self.calls), "REAL_RUST_TOOL": str(cp)}

    def run_case(self, kind, raw, engine):
        command = ("hosts.sh", "save", "overlay") if kind == "manual" else ("hosts-feeds.sh", kind)
        script, *args = command
        result = subprocess.run(["sh", self.root / script, *args, raw], capture_output=True,
                                env={**self.control_env, "KAGAMI_HOSTS_ENGINE": engine}, timeout=8)
        suffix = "settings" if kind == "manual" else kind
        path = self.data / "kagami_mount_lab" / f"hosts.{suffix}"
        return result.returncode, path.read_bytes() if path.exists() else None

    def test_manual_rows_match_real_awk(self):
        accepted = ["", "\t\n", "a.example", "Z.Example\r\n192.0.2.1 Z.example\n::1 Z.example",
                    "0.0.0.0 lower.example\nlower.example\n:: first.example", "  1.2  \n x.localhost"]
        rejected = ["first.example\n999.0.0.1 second.example", "0.01.2.3 a.example",
                    "2001:db8::1 a.example", "*.example", "comment.example # comment",
                    "two..example", "address.example default", "é.example"]
        for index, value in enumerate(accepted + rejected):
            valid = index < len(accepted)
            with self.subTest(value=value):
                legacy = self.run_case("manual", value, "legacy")
                rust = self.run_case("manual", value, "rust")
                self.assertEqual(legacy, rust)
                self.assertEqual(rust[0] == 0, valid)
        self.assertEqual(self.calls.read_text().splitlines(), ["--manual-entries-v1"] * (len(accepted) + len(rejected)))

    def test_allow_and_deny_match_real_awk_and_preserve_saved_rules(self):
        accepted = ["", "\t\n", "A.Example\na.example\nz.example\n", "x.localhost"]
        rejected = ["valid.example\nupper.example ", " a.example", "1.2.3.4", "broken..example",
                    "a.example\r\n", "||ad.example^"]
        for kind in ("allow", "deny"):
            self.assertEqual(self.run_case(kind, "saved.example", "rust"), (0, b"saved.example\n"))
            for index, value in enumerate(accepted + rejected):
                valid = index < len(accepted)
                with self.subTest(kind=kind, value=value):
                    legacy = self.run_case(kind, value, "legacy")
                    rust = self.run_case(kind, value, "rust")
                    self.assertEqual(legacy, rust)
                    self.assertEqual(rust[0] == 0, valid)

    def test_prepare_reads_saved_manual_rules_through_rust(self):
        stock = self.root / "stock.hosts"
        stock.write_bytes(b"127.0.0.1 localhost\n")
        script = self.root / "hosts.sh"
        script.write_text(script.read_text().replace(
            "stock=/system/etc/hosts\n", f"stock={stock}\n", 1))
        (self.root / "hosts-sources.txt").write_text("")
        self.assertEqual(self.run_case("manual", "Ad.example", "legacy"),
                         (0, b"overlay\n0.0.0.0 ad.example\n"))
        prepared = subprocess.run(
            ["sh", script, "prepare"], capture_output=True, timeout=8,
            env={**self.control_env, "KAGAMI_HOSTS_ENGINE": "rust"},
        )
        self.assertEqual(prepared.returncode, 0, prepared.stderr)
        out = self.data / "kagami_mount_lab/run/hosts-payload/system/etc/hosts"
        self.assertEqual(out.read_bytes(), b"127.0.0.1 localhost\n\n0.0.0.0 ad.example\n")
        self.assertEqual(self.calls.read_text().splitlines(), ["--manual-entries-v1"])

    def test_missing_helper_keeps_legacy_save_working(self):
        self.helper.unlink()
        self.assertEqual(self.run_case("manual", "a.example", "rust"),
                         (0, b"overlay\n0.0.0.0 a.example\n"))
        self.assertEqual(self.run_case("allow", "a.example", "rust"), (0, b"a.example\n"))
        self.assertFalse(self.calls.exists())

    def test_partial_or_timed_out_helpers_do_not_publish(self):
        original = self.run_case("manual", "original.example", "rust")[1]
        self.helper.write_text("#!/bin/sh\nprintf 'partial'; exit 124\n")
        result, saved = self.run_case("manual", "changed.example", "rust")
        self.assertNotEqual(result, 0)
        self.assertEqual(saved, original)
        self.assertEqual(self.run_case("deny", "changed.example", "rust"), (1, None))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    BINARY = parser.parse_args().binary.resolve()
    unittest.main(argv=[__file__])
