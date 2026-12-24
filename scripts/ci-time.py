#!/usr/bin/env python3
"""Report CPU availability and measured process time for a Linux CI step."""

import os
from pathlib import Path
import subprocess
import sys
import time


def cpu_quota():
    """Find the tightest visible cgroup v2 quota, including parent slices."""
    root = Path("/sys/fs/cgroup")
    try:
        membership = Path("/proc/self/cgroup").read_text().splitlines()
    except OSError:
        return "unknown"
    group = next((line[3:] for line in membership if line.startswith("0::")), None)
    if group is None:
        return "unknown"
    path = root / group.lstrip("/")
    quotas = []
    while path == root or root in path.parents:
        try:
            quota, period = (path / "cpu.max").read_text().split()
            quotas.append(float("inf") if quota == "max" else int(quota) / int(period))
        except (OSError, ValueError, ZeroDivisionError):
            pass
        path = path.parent
    if not quotas:
        return "unknown"
    limit = min(quotas)
    return "unlimited" if limit == float("inf") else f"{limit:g}"


def main():
    if len(sys.argv) < 3:
        raise SystemExit("Usage: ci-time.py LABEL COMMAND [ARG ...]")
    label = sys.argv[1]
    affinity = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else "unknown"
    limits = f"CPU affinity {affinity}, cgroup v2 quota {cpu_quota()}"
    print(f"{label} — {limits}", flush=True)

    start = time.monotonic()
    result = subprocess.run(sys.argv[2:], check=False)
    elapsed = time.monotonic() - start
    usage = os.times()
    cpu = usage.children_user + usage.children_system
    stats = f"{elapsed:.1f} s elapsed, {cpu:.1f} CPU-s, {cpu / max(elapsed, 1e-6):.2f} cores on average"
    print(f"{label} — {stats}", flush=True)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as out:
            out.write(f"**{label}**  \n{limits}  \n{stats}\n\n")
    return result.returncode if result.returncode >= 0 else 128 - result.returncode


if __name__ == "__main__":
    sys.exit(main())
