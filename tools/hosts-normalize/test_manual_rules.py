#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Compare actual Hosts settings saves under legacy and Rust engines."""

import argparse
from collections import Counter
import hashlib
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

    def prepare_fixture(self):
        stock = self.root / "stock.hosts"
        stock.write_bytes(b"127.0.0.1 localhost\n")
        script = self.root / "hosts.sh"
        script.write_text(script.read_text().replace(
            "stock=/system/etc/hosts\n", f"stock={stock}\n", 1))
        (self.root / "hosts-sources.txt").write_text("")
        return script

    def prepare(self, script, engine):
        return subprocess.run(
            ["sh", script, "prepare"], capture_output=True, timeout=8,
            env={**self.control_env, "KAGAMI_HOSTS_ENGINE": engine},
        )

    def test_prepare_reads_saved_manual_rules_through_rust(self):
        script = self.prepare_fixture()
        self.assertEqual(self.run_case("manual", "Ad.example", "legacy"),
                         (0, b"overlay\n0.0.0.0 ad.example\n"))
        prepared = self.prepare(script, "rust")
        self.assertEqual(prepared.returncode, 0, prepared.stderr)
        out = self.data / "kagami_mount_lab/run/hosts-payload/system/etc/hosts"
        self.assertEqual(out.read_bytes(), b"127.0.0.1 localhost\n\n0.0.0.0 ad.example\n")
        self.assertEqual(self.calls.read_text().splitlines(), ["--manual-entries-v1", "--prepare-hosts-v1"])

    def test_prepare_matches_actual_awk_on_precedence_and_counts(self):
        script = self.prepare_fixture()
        root = self.data / "kagami_mount_lab"
        self.assertEqual(self.run_case(
            "manual", "allowed.example\ndenied.example\n192.0.2.4 manual.example\n::1 multi.example\n0.0.0.0 multi.example", "legacy"
        )[0], 0)
        (root / "hosts.allow").write_text("allowed.example\nboth.example\n")
        (root / "hosts.deny").write_text("denied.example\nsecond-denied.example\nboth.example\n")
        url = "https://example.test/hosts"
        (self.root / "hosts-sources.txt").write_text(url + "\n")
        cache = root / "hosts-cache"
        cache.mkdir()
        (cache / hashlib.sha256(url.encode()).hexdigest()).write_text(
            "0.0.0.0 manual.example\n0.0.0.0 multi.example\n0.0.0.0 allowed.example\n"
            "0.0.0.0 denied.example\n0.0.0.0 both.example\n0.0.0.0 feed.example\n"
            "127.0.0.1 feed.example\n192.0.2.8 mapped.example\ninvalid extra fields here\n"
        )
        results = []
        for engine in ("legacy", "rust"):
            prepared = self.prepare(script, engine)
            self.assertEqual(prepared.returncode, 0, prepared.stderr)
            data = (root / "run/hosts.full").read_bytes()
            results.append(data.splitlines())
            self.assertEqual((root / "hosts.count").read_text(), "4\n")
        self.assertEqual(Counter(results[0]), Counter(results[1]))
        self.assertEqual(results[1][:4], [b"127.0.0.1 localhost", b"",
                                         b"0.0.0.0 denied.example", b"0.0.0.0 second-denied.example"])
        self.assertEqual(results[1][-3:], [b"0.0.0.0 feed.example",
                                          b"127.0.0.1 feed.example", b"192.0.2.8 mapped.example"])
        self.assertEqual(self.calls.read_text().splitlines(),
                         ["--manual-entries-v1", "--prepare-legacy-hosts-v1"])

    def test_partial_assembly_or_failed_producer_does_not_publish(self):
        script = self.prepare_fixture()
        root = self.data / "kagami_mount_lab"
        self.assertEqual(self.run_case("manual", "saved.example", "legacy")[0], 0)
        self.assertEqual(self.prepare(script, "rust").returncode, 0)
        full = root / "run/hosts.full"
        before = full.read_bytes()
        self.assertEqual(self.run_case("manual", "changed.example", "legacy")[0], 0)
        feed = self.root / "hosts-feeds.sh"
        original_feed = feed.read_text()
        feed.write_text("#!/bin/sh\nprintf '0.0.0.0 partial.example\\n'\nexit 1\n")
        result = self.prepare(script, "rust")
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertEqual(full.read_bytes(), before)
        self.assertFalse((root / "run/hosts-ready").exists())
        feed.write_text(original_feed)
        self.helper.write_text(
            "#!/bin/sh\nif [ \"$1\" = --prepare-hosts-v1 ]; then echo partial; exit 124; fi\n"
            "exec \"$REAL_RUST_TOOL\" \"$@\"\n"
        )
        result = self.prepare(script, "rust")
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertEqual(full.read_bytes(), before)
        self.assertFalse((root / "run/hosts-ready").exists())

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
