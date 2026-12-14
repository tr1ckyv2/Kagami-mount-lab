#!/usr/bin/env python3
"""Compare the inventory scanner with a basic pathlib reference on synthetic data."""
import argparse
import importlib.util
import json
import math
import os
import platform
import stat
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

SPEC = importlib.util.spec_from_file_location("module_inventory", Path(__file__).with_name("module-inventory.py"))
inventory = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(inventory)


def reference(root):
    owners = {}
    files = 0
    modules = [entry for entry in root.iterdir() if entry.is_dir()]
    for module in modules:
        for path in (module / "system").rglob("*"):
            if path.is_file():
                files += 1
                target = inventory.target_for(path.relative_to(module).parts)
                owners.setdefault(target, set()).add(module.name)
    return len(modules), files, sum(len(modules) > 1 for modules in owners.values())


def counts(report):
    if not report["complete"]:
        raise RuntimeError("synthetic scan did not finish")
    return tuple(report["counts"][key] for key in ("modules", "files", "conflicts"))


def optimized(root):
    return counts(inventory.scan(root))


def fresh_process(root):
    run = subprocess.run(
        [sys.executable, str(Path(__file__).with_name("module-inventory.py")), str(root)],
        capture_output=True, check=True, text=True, timeout=30,
    )
    return counts(json.loads(run.stdout))


def measure(scanner, root, expected):
    start = time.perf_counter()
    result = scanner(root)
    elapsed = (time.perf_counter() - start) * 1000
    if result != expected:
        raise RuntimeError(f"scanner disagreed: {result} != {expected}")
    return elapsed


def summarize(values):
    ordered = sorted(values)
    return dict(median_ms=round(statistics.median(ordered), 3),
                p95_ms=round(ordered[math.ceil(len(ordered) * .95) - 1], 3))


def read_baseline(path):
    if not stat.S_ISREG(path.stat().st_mode):
        raise ValueError("expected a regular benchmark report")
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            raise ValueError("expected a regular benchmark report")
        raw = stream.read(65_537)
    if len(raw) > 65_536:
        raise ValueError("benchmark report exceeds 64 KiB")
    report = json.loads(raw)
    if not isinstance(report, dict):
        raise ValueError("expected a benchmark report object")
    return report


PROFILE = ("schema", "workload", "platform", "machine", "python", "modules", "files", "conflicts", "runs")


def compare_budget(current, previous, max_regression):
    if not all(current[key] == previous.get(key) for key in PROFILE):
        raise ValueError("incomparable host or inventory fixture")
    phases = {}
    for key in ("inventory", "fresh_process"):
        after = current["results"].get(key)
        before = previous.get("results")
        if not isinstance(before, dict):
            raise ValueError("missing prior timing results")
        before = before.get(key)
        if after is None and before is None:
            continue
        if after is None or not isinstance(before, dict):
            raise ValueError("incomparable measurement phases")
        prior = before.get("p95_ms")
        if (type(prior) not in (int, float) or not 0 < prior <= 300_000):
            raise ValueError("invalid prior p95 timing")
        change = 100 * ((after["p95_ms"] - prior) / prior)
        phases[key] = {"before_p95_ms": prior, "after_p95_ms": after["p95_ms"],
                       "change_percent": round(change, 3), "exceeds_budget": change > max_regression}
    return {"max_p95_regression_percent": max_regression, "phases": phases}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--modules", type=int, default=20, choices=range(2, 65), metavar="2..64")
    parser.add_argument("--files-per-module", type=int, default=750, choices=range(2, 2001), metavar="2..2000")
    parser.add_argument("--runs", type=int, default=15, choices=range(3, 31), metavar="3..30")
    parser.add_argument("--fresh-process", action="store_true",
                        help="also measure a new CLI process including startup (not cold disk cache)")
    parser.add_argument("--baseline", type=Path,
                        help="compare against an earlier report produced on the same host and fixture")
    parser.add_argument("--max-p95-regression-percent", type=float, default=15,
                        help="with --baseline, exit 1 if measured p95 rises by more than this percent")
    args = parser.parse_args()
    if not 0 <= args.max_p95_regression_percent <= 1000:
        parser.error("p95 regression threshold must be between 0 and 1000 percent")
    scans = [("pathlib_reference", reference), ("inventory", optimized)]
    if args.fresh_process:
        scans.append(("fresh_process", fresh_process))
    timings = {name: [] for name, _ in scans}
    shared = max(1, args.files_per_module // 10)
    with tempfile.TemporaryDirectory(prefix="kagami-benchmark-") as temp:
        root = Path(temp)
        for index in range(args.modules):
            base = root / f"module-{index}" / "system" / "etc"
            for offset in range(args.files_per_module):
                directory = base / f"bucket-{offset // 100}"
                directory.mkdir(parents=True, exist_ok=True)
                name = f"shared-{offset}" if offset < shared else f"unique-{index}-{offset}"
                (directory / name).touch()
        expected = args.modules, args.modules * args.files_per_module, shared
        # Warm both implementations, then alternate which one runs first.
        for _, scanner in scans:
            measure(scanner, root, expected)
        for run in range(args.runs):
            for name, scanner in scans[::1 if run % 2 == 0 else -1]:
                timings[name].append(measure(scanner, root, expected))
    report = dict(
        schema=1, workload="synthetic_offline_inventory_v1",
        platform=platform.system(), machine=platform.machine(), python=platform.python_version(),
        modules=expected[0], files=expected[1], conflicts=expected[2], runs=args.runs,
        results={name: summarize(samples) for name, samples in timings.items()})
    if args.baseline:
        try:
            report["budget"] = compare_budget(report, read_baseline(args.baseline), args.max_p95_regression_percent)
        except (ValueError, OSError, RecursionError) as exc:
            parser.error(f"cannot compare benchmark: {exc}")
    print(json.dumps(report, indent=2))
    return int(any(row["exceeds_budget"] for row in report.get("budget", {}).get("phases", {}).values()))


if __name__ == "__main__":
    sys.exit(main())
