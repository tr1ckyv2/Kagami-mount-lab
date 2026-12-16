#!/usr/bin/env python3
"""Historical Python inventory, retained only as a Rust parity test oracle."""
import argparse
import json
import os
import re
import stat
import time
from pathlib import Path

PARTITIONS = frozenset(("system", "vendor", "product", "system_ext", "odm"))
SYSTEM_ALIASES = PARTITIONS - {"system"}
MODULE_NAME = re.compile(r"[A-Za-z0-9_.-]{1,96}\Z")
MAX_ENTRIES = 250_000
MAX_DETAILS = 200
MAX_DETAIL_BYTES = 800_000
MAX_MODULES_PER_DETAIL = 32
MAX_TARGET_LENGTH = 768


def target_for(parts):
    """Normalize conventional standalone and system/<partition> layouts."""
    if len(parts) > 1 and parts[0] == "system" and parts[1] in SYSTEM_ALIASES:
        parts = parts[1:]
    return "/" + "/".join(parts)


def scan(root, *, include_paths=False, max_entries=MAX_ENTRIES):
    started = time.perf_counter()
    # Only retain sets for targets seen in different modules.
    owners = {}
    overlaps = {}
    counts = dict(modules=0, files=0, conflicts=0, skipped_symlinks=0, errors=0)
    visited = 0
    truncated = False
    stack = [(Path(root), None, ())]
    try:
        if not stat.S_ISDIR(stack[0][0].lstat().st_mode):
            return None
    except OSError:
        return None

    while stack and not truncated:
        directory, module, parts = stack.pop()
        try:
            with os.scandir(directory) as entries:
                for entry in entries:
                    if visited >= max_entries:
                        truncated = True
                        break
                    visited += 1
                    try:
                        if entry.is_symlink():
                            counts["skipped_symlinks"] += 1
                            continue
                        if module is None:
                            if entry.is_dir(follow_symlinks=False) and MODULE_NAME.fullmatch(entry.name):
                                counts["modules"] += 1
                                stack.append((entry.path, entry.name, ()))
                            continue
                        if not parts and entry.name not in PARTITIONS:
                            continue
                        path = (*parts, entry.name)
                        if entry.is_dir(follow_symlinks=False):
                            stack.append((entry.path, module, path))
                        elif parts and entry.is_file(follow_symlinks=False):
                            target = target_for(path)
                            counts["files"] += 1
                            first = owners.setdefault(target, module)
                            if first != module:
                                overlaps.setdefault(target, {first}).add(module)
                    except OSError:
                        counts["errors"] += 1
        except OSError:
            counts["errors"] += 1

    counts["conflicts"] = len(overlaps)
    details = []
    partial_details = False
    if include_paths:
        detail_bytes = 0
        for target, modules in sorted(overlaps.items()):
            if len(details) >= MAX_DETAILS:
                partial_details = True
                break
            if len(target) > MAX_TARGET_LENGTH or not target.isprintable():
                partial_details = True
                continue
            names = sorted(modules)
            partial_details |= len(names) > MAX_MODULES_PER_DETAIL
            detail = dict(target=target, modules=names[:MAX_MODULES_PER_DETAIL])
            # Leave room for enclosing indentation and report metadata.
            detail_bytes += len(json.dumps(detail, indent=2)) + 256
            if detail_bytes > MAX_DETAIL_BYTES:
                partial_details = True
                break
            details.append(detail)
    return dict(schema_version=1, kind="kagami-module-inventory",
                counts=counts, conflicts=details, details_included=include_paths,
                details_truncated=partial_details, entries_scanned=visited,
                complete=not truncated and not counts["errors"],
                elapsed_ms=round((time.perf_counter() - started) * 1000, 3))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("modules_root", type=Path, help="offline directory containing one subdirectory per module")
    parser.add_argument("--include-paths", action="store_true", help="include module names and relative device targets")
    parser.add_argument("--fail-on-conflict", action="store_true", help="return status 1 when overlaps are found")
    args = parser.parse_args()
    report = scan(args.modules_root, include_paths=args.include_paths)
    if report is None:
        parser.error("modules_root must be a readable directory, not a symbolic link")
    print(json.dumps(report, indent=2))
    if not report["complete"]:
        return 2
    return int(args.fail_on_conflict and report["counts"]["conflicts"] > 0)


if __name__ == "__main__":
    raise SystemExit(main())
