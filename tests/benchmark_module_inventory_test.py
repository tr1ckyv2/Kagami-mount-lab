#!/usr/bin/env python3
"""The benchmark contract and optional budget are independent of host speed."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "benchmark-module-inventory.py"


RUST_BINARY = os.environ.get("KAGAMI_INVENTORY_TEST_BINARY")


@unittest.skipUnless(RUST_BINARY, "run scripts/check-rust-prototypes.py to test the Rust benchmark")
class BenchmarkTest(unittest.TestCase):
    def run_cli(self, *args, code=0):
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--modules", "2", "--files-per-module", "3",
             "--runs", "3", "--fresh-process", "--binary", RUST_BINARY, *map(str, args)],
            capture_output=True, text=True, timeout=12, check=False,
        )
        self.assertEqual(result.returncode, code, result.stderr)
        return json.loads(result.stdout) if code != 2 else result.stderr

    def test_same_fixture_budgets_and_incomparable_inputs(self):
        baseline = self.run_cli()
        self.assertEqual((baseline["schema"], baseline["engine"]), (2, "rust"))
        self.assertEqual((baseline["modules"], baseline["files"], baseline["conflicts"]), (2, 6, 1))
        self.assertEqual(set(baseline["results"]), {"pathlib_reference", "inventory", "fresh_process"})
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "baseline.json"

            def write():
                path.write_text(json.dumps(baseline), encoding="utf-8")

            for key in ("inventory", "fresh_process"):
                baseline["results"][key]["p95_ms"] = 0.000001
            write()
            report = self.run_cli("--baseline", path, code=1)
            self.assertTrue(report["budget"]["phases"]["fresh_process"]["exceeds_budget"])
            self.assertTrue(report["budget"]["phases"]["inventory"]["exceeds_budget"])
            del baseline["results"]["fresh_process"]
            write()
            self.assertIn("incomparable measurement phases", self.run_cli("--baseline", path, code=2))
            baseline["schema"] = 1
            write()
            self.assertIn("incomparable host or inventory fixture", self.run_cli("--baseline", path, code=2))
            baseline["schema"] = 2
            baseline["modules"] = 3
            write()
            self.assertIn("incomparable host or inventory fixture", self.run_cli("--baseline", path, code=2))


if __name__ == "__main__":
    unittest.main()
