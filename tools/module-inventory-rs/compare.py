#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Verify aggregate and detailed Rust inventory against the existing offline Python scanner."""

import argparse
import json
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import time

LEGACY = Path(__file__).resolve().parents[2] / "scripts/module-inventory.py"


def run(command, root, conflict=False, include_paths=False):
    argv = [*command]
    if conflict:
        argv.append("--fail-on-conflict")
    if include_paths:
        argv.append("--include-paths")
    argv.append(str(root))
    start = time.perf_counter_ns()
    proc = subprocess.run(argv, capture_output=True, timeout=45)
    duration = (time.perf_counter_ns() - start) / 1_000_000
    result = json.loads(proc.stdout) if proc.stdout else None
    if result:
        result.pop("elapsed_ms", None)
    return proc.returncode, result, duration


def touch(root, relative):
    file = root / relative
    file.parent.mkdir(parents=True, exist_ok=True)
    file.touch()


def fixtures(root):
    for file in ("private_a/system/vendor/etc/shared", "private_a/vendor/etc/shared",
                 "private_b/vendor/etc/shared", "private_b/docs/skipped",
                 "private_c/system/etc/CASE", "private_a/system/etc/case",
                 "invalid module/system/etc/ignored", "private_a/system/etc/私"):
        touch(root, file)
    (root / "private_a/system/linked").symlink_to(root / "private_b")
    (root / "linked").symlink_to(root / "private_b")


def detailed_cases(work, rust, python):
    def compare(name, root):
        left = run(python, root, conflict=True, include_paths=True)
        right = run(rust, root, conflict=True, include_paths=True)
        if left[:2] != right[:2] or right[0] != 1:
            raise SystemExit(f"{name}: detailed report or exit status differs")
        return right[1]

    edge = work / "details"
    targets = ['a."quote', "back\\slash", "私-🐈", "e\u0301", "space name",
               "bad\ncontrol", "bad\u200bformat", "bad\u00a0space", "bad\ue000private",
               "bad\udcffbyte"]
    for name in targets:
        touch(edge, f"module_z/system/vendor/etc/{name}")
        touch(edge, f"module_a/vendor/etc/{name}")
    entry = compare("details Unicode and aliases", edge)
    if len(entry["conflicts"]) != 5 or not entry["details_truncated"]:
        raise SystemExit("expected exactly five printable detail paths")

    limit = work / "limits"
    for index in reversed(range(205)):
        for mod in ("z", "a"):
            touch(limit, f"{mod}/system/etc/path-{index:03}")
    for index in reversed(range(40)):
        touch(limit, f"owner-{index:02}/system/etc/00-many")
    detail = compare("detail row and owner caps", limit)
    if len(detail["conflicts"]) != 200 or len(detail["conflicts"][0]["modules"]) != 32:
        raise SystemExit("expected row and owner caps")

    budget = work / "budget"
    segment = "🐈" * 59
    for module in range(8):
        for index in range(120):
            dirs = "/".join([segment] * 12)
            touch(budget, f"mod-{module}/system/{dirs}/item-{index:03}")
    detail = compare("detail byte budget", budget)
    if not 0 < len(detail["conflicts"]) < 120 or not detail["details_truncated"]:
        raise SystemExit("expected detail byte budget to truncate output")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("rust_binary", type=Path)
    parser.add_argument("--trials", type=int, default=11)
    args = parser.parse_args()
    if not 1 <= args.trials <= 25:
        parser.error("--trials must be 1–25")
    rust = [str(args.rust_binary.resolve())]
    python = [sys.executable, str(LEGACY)]
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "fixture"
        root.mkdir()
        fixtures(root)
        status, reference, _ = run(python, root, conflict=True)
        exit_code, report, _ = run(rust, root, conflict=True)
        if (status, reference) != (exit_code, report) or status != 1:
            raise SystemExit("edge-case status or report differs")
        expected = {"modules": 3, "files": 6, "conflicts": 1, "skipped_symlinks": 2, "errors": 0}
        if report["counts"] != expected:
            raise SystemExit("unexpected edge-case count")
        if any(s in json.dumps(report) for s in ("private_a", "shared", str(root))):
            raise SystemExit("names must not be printed")

        link = Path(tmp) / "linked-root"
        link.symlink_to(root)
        for target in (link, str(link) + "/", str(link) + "/."):
            invalid_status, invalid_report, _ = run(rust, target)
            if invalid_status != 2 or invalid_report is not None:
                raise SystemExit("root symlink was not rejected")

        deep = Path(tmp) / "deep"
        touch(deep, "sample/system/" + "nested/" * 70 + "end")
        incomplete, report, _ = run(rust, deep)
        if incomplete != 2 or report["complete"] or report["counts"]["files"] != 0:
            raise SystemExit("deep snapshot did not fail closed")

        detailed_cases(Path(tmp), rust, python)

        large = Path(tmp) / "large"
        for i in range(30):
            partition = "system/vendor" if i % 2 else "vendor"
            for j in range(500):
                touch(large, f"module_{i}/{partition}/etc/{(i * 250 + j):05}.xml")
        variants = {"python": python, "rust": rust}
        samples = {label: [] for label in variants}
        for i in range(args.trials):
            outputs = {}
            for label in tuple(variants)[::(-1 if i % 2 else 1)]:
                code, report, ms = run(variants[label], large)
                if code != 0 or not report["complete"]:
                    raise SystemExit(f"{label}: fixture unexpectedly incomplete")
                samples[label].append(ms)
                outputs[label] = report
            if outputs["python"] != outputs["rust"] or outputs["rust"]["counts"]["files"] != 15_000:
                raise SystemExit("large snapshot report differs")
        left = run(python, large, include_paths=True)
        right = run(rust, large, include_paths=True)
        if left[:2] != right[:2]:
            raise SystemExit("large detailed report differs")
        print(json.dumps({"detailed_fixture_groups": 4,"counts": outputs["rust"]["counts"], "trials": args.trials,
                          **{k + "_p50_ms": round(statistics.median(v), 3)
                             for k, v in samples.items()}}, indent=2))


if __name__ == "__main__":
    main()
