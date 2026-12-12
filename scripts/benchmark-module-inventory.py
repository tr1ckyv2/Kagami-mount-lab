#!/usr/bin/env python3
"""Compare the inventory scanner with a basic pathlib reference on synthetic data."""
import argparse
import importlib.util
import json
import math
import platform
import statistics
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


def optimized(root):
    report = inventory.scan(root)
    if not report["complete"]:
        raise RuntimeError("synthetic scan did not finish")
    return tuple(report["counts"][key] for key in ("modules", "files", "conflicts"))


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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--modules", type=int, default=20, choices=range(2, 65), metavar="2..64")
    parser.add_argument("--files-per-module", type=int, default=750, choices=range(2, 2001), metavar="2..2000")
    parser.add_argument("--runs", type=int, default=15, choices=range(3, 31), metavar="3..30")
    args = parser.parse_args()
    scans = [("pathlib_reference", reference), ("inventory", optimized)]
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
    print(json.dumps(dict(
        platform=platform.system(), machine=platform.machine(), python=platform.python_version(),
        modules=expected[0], files=expected[1], conflicts=expected[2], runs=args.runs,
        results={name: summarize(samples) for name, samples in timings.items()}), indent=2))


if __name__ == "__main__":
    main()
