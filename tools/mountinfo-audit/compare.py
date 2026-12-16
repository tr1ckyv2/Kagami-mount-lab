#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Compare host count tools on saved snapshots; report no input paths or fields."""

import argparse
import json
import math
import os
from pathlib import Path
from statistics import median
import sys
import tempfile
import time

# Shared envelope for the normal C++ display parser and standalone Rust auditor.
MAX_BYTES = 1024 * 1024
COUNTS = ("mounts", "overlay", "tmpfs", "other")
ESCAPED = (
    b"17 4 0:44 / /mount\\040point rw shared:9 unknown:opaque - tmpfs tmpfs rw\n"
    b"18 17 0:45 / /mount\\040point/sub rw - overlay overlay rw\n"
    b"19 17 8:1 / /other\\134path ro - ext4 /dev/test ro"
)
MALFORMED = b"1 0 0:1 / /example rw - tmpfs\n"


def sample(binary, snapshot):
    # Each invocation gets independent files and resource usage, not the
    # cumulative maximum of all previous subprocesses.
    with tempfile.TemporaryFile() as output, open(os.devnull, "wb") as discard:
        snapshot.seek(0)
        actions = [(os.POSIX_SPAWN_DUP2, handle.fileno(), fd)
                   for fd, handle in enumerate((snapshot, output, discard))]
        started = time.perf_counter_ns()
        pid = os.posix_spawn(binary, [binary], os.environ, file_actions=actions)
        _, status, usage = os.wait4(pid, 0)
        elapsed_ms = (time.perf_counter_ns() - started) / 1_000_000
        if output.seek(0, os.SEEK_END) > 4096:
            raise ValueError("count tool emitted oversized output")
        output.seek(0)
        return os.waitstatus_to_exitcode(status), json.load(output), elapsed_ms, usage.ru_maxrss


def metrics(samples):
    ms = sorted(row[2] for row in samples)
    return {
        "median_ms": round(median(ms), 3),
        "p95_ms": round(ms[math.ceil(0.95 * len(ms)) - 1], 3),
        "max_rss_kib": max(row[3] for row in samples),
    }


def compare(cpp, rust, payload, trials, malformed=False, expected=None):
    with tempfile.TemporaryFile() as snapshot:
        snapshot.write(payload)
        cpp_runs, rust_runs = [], []
        for trial in range(trials):
            if trial % 2:
                rust_runs.append(sample(rust, snapshot))
                cpp_runs.append(sample(cpp, snapshot))
            else:
                cpp_runs.append(sample(cpp, snapshot))
                rust_runs.append(sample(rust, snapshot))
    c_status, c_counts = cpp_runs[0][:2]
    r_status, r_report = rust_runs[0][:2]
    if any(row[:2] != (c_status, c_counts) for row in cpp_runs) or any(
        row[:2] != (r_status, r_report) for row in rust_runs
    ):
        raise ValueError("a tool returned inconsistent results")
    r_counts = {key: r_report[key] for key in COUNTS}
    if malformed:
        if not (c_status == 0 and r_status == 2 and r_report["complete"] is False
                and r_report["malformed"] == 1 and c_counts["tmpfs"] == 1
                and r_counts["mounts"] == 0):
            raise ValueError("malformed-row behavior changed")
        return {"expected_policy_difference": True}
    if not (c_status == r_status == 0 and r_report["complete"] is True
            and r_report["malformed"] == 0 and c_counts == r_counts
            and (expected is None or tuple(r_counts.values()) == expected)):
        raise ValueError("ordinary snapshot did not match")
    return {"bytes": len(payload), "counts": r_counts, "trials": trials,
            "cpp": metrics(cpp_runs), "rust": metrics(rust_runs)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cpp", required=True, type=Path)
    parser.add_argument("--rust", required=True, type=Path)
    parser.add_argument("--snapshot", type=Path, help="Optional saved ordinary snapshot")
    parser.add_argument("--trials", type=int, default=21)
    args = parser.parse_args()
    if not sys.platform.startswith("linux"):
        parser.error("comparison requires Linux wait4 RSS accounting")
    if not 1 <= args.trials <= 101:
        parser.error("trials must be between 1 and 101")
    cpp, rust = os.fspath(args.cpp.resolve()), os.fspath(args.rust.resolve())
    try:
        report = {
            "empty": compare(cpp, rust, b"", args.trials, expected=(0, 0, 0, 0)),
            "escaped_fixture": compare(cpp, rust, ESCAPED, 1, expected=(3, 1, 1, 1)),
            "malformed_fixture": compare(cpp, rust, MALFORMED, 1, malformed=True),
        }
        if args.snapshot:
            with args.snapshot.open("rb") as saved:
                payload = saved.read(MAX_BYTES + 1)
            if len(payload) > MAX_BYTES:
                raise ValueError("saved snapshot exceeds common parser byte limit")
            report["saved_snapshot"] = compare(cpp, rust, payload, args.trials)
    except (OSError, ValueError, KeyError) as exc:
        # An OS error can contain the private snapshot filename.
        if isinstance(exc, OSError):
            parser.exit(2, f"Comparison failed: OS error {exc.errno}\n")
        if isinstance(exc, json.JSONDecodeError):
            parser.exit(2, "Comparison failed: count tool did not produce valid JSON\n")
        parser.exit(2, f"Comparison failed: {exc}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
