#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Offline exact comparison against the current module feed normalizer."""

import argparse
import json
import os
from pathlib import Path
import random
import statistics
import subprocess
import time

ROOT = Path(__file__).resolve().parents[2]
MAX_SNAPSHOT = 32 * 1024 * 1024


def oracle():
    source = (ROOT / "module/hosts-feeds.sh").read_text(encoding="utf-8")
    function = source.split("\nnormalize() {\n", 1)[1].split("\n}\n", 1)[0]
    # Only invoke the isolated transform; never source/download/mount.
    return ["sh", "-c", "normalize() {\n" + function + "\n}\nnormalize"]


def run(command, payload, sort_after=False):
    started = time.perf_counter_ns()
    child = subprocess.run(command, input=payload, capture_output=True, timeout=90,
                           env={**os.environ, "LC_ALL": "C"})
    if child.returncode == 0 and sort_after:
        child = subprocess.run(["sort", "-u"], input=child.stdout, capture_output=True,
                               timeout=90, env={**os.environ, "LC_ALL": "C"})
    return (child.returncode, child.stdout), (time.perf_counter_ns() - started) / 1e6


def check(name, commands, payload, expected=None, trials=1, sorted_rows=False):
    timings = {"awk": [], "rust": []}
    for i in range(trials):
        order = tuple(commands) if i % 2 == 0 else tuple(reversed(commands))
        results = {}
        for key in order:
            results[key], ms = run(commands[key], payload, sort_after=sorted_rows and key == "awk")
            timings[key].append(ms)
        if (results["awk"] != results["rust"] or results["awk"][0] not in (0, 42)
                or (expected is not None and expected != results["rust"])):
            raise SystemExit(f"{name}: normalization output or exit status differs")
    return {"bytes": len(payload), "rows_out": results["rust"][1].count(b"\n"),
            "trials": trials,
            **{f"{key}_p50_ms": round(statistics.median(values), 3)
               for key, values in timings.items()}}


def corpus():
    rng = random.Random(2957)
    rows = []
    for i in range(150_000):
        block = f"Site-{i}.EXAMPLE".encode()
        choice = rng.choice((b"%s", b"127.0.0.1 %s another.test", b"::1 %s # comment",
                             b"%s. 3600 in CNAME .", b"  %s # comment",
                             b"%s##selector", b"# example %s", b"1.2.3.4 %s"))
        rows.append((choice % block) + rng.choice((b"\n", b"\n", b"\r\n")))
    return b"".join(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("rust_binary", type=Path)
    parser.add_argument("--snapshot", type=Path, help="Optional saved feed; never uploaded")
    parser.add_argument("--sorted", action="store_true", help="Compare the complete normalize + sort stage")
    parser.add_argument("--stress-sort", action="store_true",
                        help="Also compare a deterministic 330,000-row snapshot near the sort byte limit")
    parser.add_argument("--trials", type=int, default=9)
    args = parser.parse_args()
    if not 1 <= args.trials <= 25:
        parser.error("--trials must be 1–25")
    if args.stress_sort and not args.sorted:
        parser.error("--stress-sort requires --sorted")
    commands = {"awk": oracle(), "rust": [os.fspath(args.rust_binary.resolve())]}
    empty = b"# empty\n## cosmetic\n127.0.0.1 localhost\n"
    mixed = (b"0.0.0.0 One.Example two.example # comment\r\n\tTHREE.example. 60 IN cname .\n"
             b"one.example\nexample.com##ad\n0.0.0.0\nlast.example")
    if args.sorted:
        commands["rust"].append("--sorted")
    expected_rows = [
        b"0.0.0.0 one.example", b"0.0.0.0 two.example", b"0.0.0.0 three.example",
        b"0.0.0.0 one.example", b"0.0.0.0 last.example",
    ]
    if args.sorted:
        expected_rows = sorted(set(expected_rows))
    report = {
        "empty": check("empty", commands, empty, (42, b""), sorted_rows=args.sorted),
        "mixed": check("mixed", commands, mixed,
                       (0, b"\n".join(expected_rows) + b"\n"), sorted_rows=args.sorted),
        "generated": check("generated", commands, corpus(), trials=args.trials, sorted_rows=args.sorted),
    }
    if args.stress_sort:
        size = 330_000
        payload = b"".join(
            f"t{(i * 982451653) % size:06d}.example\n".encode("ascii")
            for i in range(size)
        )
        report["near_sort_limit"] = check("near sort limit", commands, payload,
                                          trials=args.trials, sorted_rows=True)
        if report["near_sort_limit"]["rows_out"] != size:
            raise SystemExit("near sort limit: unexpected output row count")
        # The row cap applies before deduplication. A rejected candidate
        # must emit nothing; the isolated legacy transform can still succeed.
        duplicates = b"a.test\n" * 400_001
        legacy, _ = run(commands["awk"], duplicates, sort_after=True)
        candidate, _ = run(commands["rust"], duplicates)
        if legacy != (0, b"0.0.0.0 a.test\n") or candidate != (2, b""):
            raise SystemExit("sort row cap: unexpected legacy or candidate result")
        report["row_cap"] = {"input_rows": 400_001, "legacy_rows_out": 1,
                             "rust_exit": 2, "rust_output_bytes": 0}
    if args.snapshot:
        with args.snapshot.open("rb") as f:
            payload = f.read(MAX_SNAPSHOT + 1)
        if len(payload) > MAX_SNAPSHOT:
            parser.error("snapshot exceeds the input limit")
        report["saved"] = check("saved", commands, payload, trials=args.trials, sorted_rows=args.sorted)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
