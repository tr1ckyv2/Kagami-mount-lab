#!/usr/bin/env python3
"""Record per-phase CI timings and report them in the job log.

Phases are appended as JSON lines to $KAGAMI_TIMING_FILE (default
build/ci-timing.jsonl). The report command prints one line per phase plus the
total, so a slow download, extraction, or compile step is easy to spot.
"""

import argparse
import json
import os
import sys
from pathlib import Path

PHASES = ("download", "extract", "build", "package")


def timing_path():
    return Path(os.environ.get("KAGAMI_TIMING_FILE", "build/ci-timing.jsonl"))


def record(kmi, phase, seconds, label=None):
    path = timing_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    entry = {
        "kmi": kmi or os.environ.get("KAGAMI_TIMING_KMI", ""),
        "phase": phase,
        "seconds": round(float(seconds), 1),
    }
    if label:
        entry["label"] = label
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(entry) + "\n")


def reset():
    path = timing_path()
    if path.exists():
        path.unlink()


def load():
    path = timing_path()
    if not path.is_file():
        return []
    entries = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            entries.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return entries


def totals(entries):
    sums = {}
    for entry in entries:
        phase = entry.get("phase", "unknown")
        sums[phase] = sums.get(phase, 0.0) + float(entry.get("seconds", 0.0))
    order = [phase for phase in PHASES if phase in sums]
    order += [phase for phase in sums if phase not in PHASES]
    return [(phase, sums[phase]) for phase in order]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    rec = sub.add_parser("record", help="append one phase timing")
    rec.add_argument("--phase", required=True)
    rec.add_argument("--seconds", required=True, type=float)
    rec.add_argument("--kmi", default="")
    rec.add_argument("--label", default="")

    sub.add_parser("reset", help="drop recorded timings")

    rep = sub.add_parser("report", help="print recorded timings")
    rep.add_argument("--kmi", default="")

    args = parser.parse_args()
    if args.command == "record":
        record(args.kmi, args.phase, args.seconds, args.label or None)
        return 0
    if args.command == "reset":
        reset()
        return 0

    entries = load()
    if args.kmi:
        entries = [entry for entry in entries if entry.get("kmi") in ("", args.kmi)]
    title = f"Phase timings for {args.kmi}" if args.kmi else "Phase timings"
    rows = totals(entries)
    lines = [f"{title}:"]
    if not rows:
        lines.append("  (nothing recorded)")
    else:
        width = max(len(phase) for phase, _ in rows)
        for phase, seconds in rows:
            lines.append(f"  {phase:<{width}} {seconds:8.1f} s")
        lines.append(f"  {'total':<{width}} {sum(seconds for _, seconds in rows):8.1f} s")
    print("\n".join(lines), flush=True)

    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as out:
            out.write(f"**{title}**\n\n")
            out.write("| Phase | Seconds |\n| --- | ---: |\n")
            for phase, seconds in rows:
                out.write(f"| {phase} | {seconds:.1f} |\n")
            if rows:
                out.write(f"| total | {sum(seconds for _, seconds in rows):.1f} |\n")
            out.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
