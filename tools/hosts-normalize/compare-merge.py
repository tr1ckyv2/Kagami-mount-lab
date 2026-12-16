#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Compare the offline Rust merge against the module's C-locale sort -m -u."""

import argparse
import json
import os
from pathlib import Path
from statistics import median
import subprocess
from tempfile import TemporaryDirectory
from time import perf_counter_ns


def run(command):
    start = perf_counter_ns()
    result = subprocess.run(command, capture_output=True, timeout=60,
                            env={**os.environ, "LC_ALL": "C"})
    return result, (perf_counter_ns() - start) / 1_000_000


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("rust_binary", type=Path)
    parser.add_argument("--trials", type=int, default=11)
    args = parser.parse_args()
    if not 1 <= args.trials <= 25:
        parser.error("--trials must be 1–25")
    rust = [str(args.rust_binary.resolve()), "--merge-sorted"]
    with TemporaryDirectory() as tmp:
        paths = []
        for i in range(8):
            dest = Path(tmp) / f"source-{i}"
            with dest.open("wb") as out:
                for n in range(i * 10_000, i * 10_000 + 30_000):
                    out.write(f"0.0.0.0 block-{n:06}.example\n".encode("ascii"))
            paths.append(str(dest))
        commands = {"sort": ["sort", "-m", "-u", *paths], "rust": [*rust, *paths]}
        samples = {kind: [] for kind in commands}
        for i in range(args.trials):
            actual = {}
            for kind in tuple(commands)[::(-1 if i % 2 else 1)]:
                check, ms = run(commands[kind])
                samples[kind].append(ms)
                if check.returncode:
                    raise SystemExit(f"{kind}: merge failed ({check.returncode})")
                actual[kind] = check.stdout
            if actual["sort"] != actual["rust"] or actual["rust"].count(b"\n") != 100_000:
                raise SystemExit("result differs from the reference")

        empty = Path(tmp) / "empty"
        empty.touch()
        result, _ = run([*rust, str(empty)])
        if result.returncode != 0 or result.stdout:
            raise SystemExit("empty merge failed")
        bad = Path(tmp) / "bad"
        bad.write_bytes(b"0.0.0.0 z.example\n0.0.0.0 a.example\n")
        result, _ = run([*rust, str(bad)])
        if result.returncode != 2:
            raise SystemExit("unsorted input was not rejected")
        result, _ = run([*rust, *([str(empty)] * 33)])
        if result.returncode != 2:
            raise SystemExit("too many inputs were not rejected")

        print(json.dumps({"input_rows": 240_000, "input_bytes": sum(os.stat(p).st_size for p in paths),
                          "unique_rows": 100_000, "trials": args.trials,
                          **{k + "_p50_ms": round(median(v), 3) for k, v in samples.items()}},
                         indent=2))


if __name__ == "__main__":
    main()
