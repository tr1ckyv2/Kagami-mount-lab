#!/usr/bin/env python3
"""Validate a decoded Android RRO manifest and optionally compare a saved overlay list."""
import argparse
import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ANDROID = "{http://schemas.android.com/apk/res/android}"
PACKAGE = re.compile(r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*\Z")
LIST_ROW = re.compile(r"(\[[Xx]\]|\[ \]|---)\s+(\S+)\Z")
MAX_BYTES = 1024 * 1024


def read_text(path):
    with path.open("rb") as file:
        data = file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("Input exceeds 1 MiB")
    return data.decode("utf-8-sig")


def declaration(source):
    # Do not expand a DTD or accept a compiled binary Android manifest.
    if re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", source, re.I):
        raise ValueError("DTDs and entity declarations are not supported")
    root = ET.fromstring(source)
    if root.tag != "manifest":
        raise ValueError("Expected a manifest root")
    overlays = root.findall("overlay")
    if not overlays:
        return None
    if len(overlays) != 1:
        raise ValueError("Expected exactly one direct overlay declaration")
    applications = root.findall("application")
    if len(applications) != 1 or applications[0].get(ANDROID + "hasCode") != "false":
        raise ValueError("RRO manifest must declare application android:hasCode=false")
    overlay = overlays[0]
    package = root.get("package", "")
    target = overlay.get(ANDROID + "targetPackage", "")
    if not PACKAGE.fullmatch(package) or not PACKAGE.fullmatch(target):
        raise ValueError("A literal overlay package and android:targetPackage are required")
    return dict(package=package, target_package=target,
                target_name=overlay.get(ANDROID + "targetName") or None,
                resources_map=bool(overlay.get(ANDROID + "resourcesMap")))


def observed_status(snapshot, package, target):
    target_header = None
    evidence = set()
    states = {"[X]": "enabled", "[x]": "enabled", "[ ]": "disabled", "---": "unavailable"}
    for line in snapshot.splitlines():
        line = line.strip()
        if not line:
            continue
        if PACKAGE.fullmatch(line):
            target_header = line
            continue
        match = LIST_ROW.fullmatch(line)
        # Unknown/truncated/vendor-specific output cannot prove absence or a match.
        if not match or target_header is None:
            return "unmeasured"
        if match[2] == package:
            evidence.add(states[match[1]] if target_header == target else "different_target")
    if not evidence:
        return "not_listed" if target_header else "unmeasured"
    return evidence.pop() if len(evidence) == 1 else "unmeasured"


def run(manifest, observed=None, expect=None, include_packages=False):
    try:
        declared = declaration(read_text(manifest))
    except (OSError, ValueError, ET.ParseError):
        # Input paths and XML details are deliberately not included.
        return dict(schema_version=1, kind="kagami-rro-preflight", declaration="invalid",
                    observed="unmeasured", expected=expect, comparison="unmeasured")
    report = dict(schema_version=1, kind="kagami-rro-preflight",
                  declaration="declared_rro" if declared else "not_rro",
                  observed="unmeasured", expected=expect, comparison="unmeasured")
    if not declared:
        return report
    report.update(target_name_declared=bool(declared["target_name"]),
                  resources_map_declared=declared["resources_map"])
    if include_packages:
        report.update(package=declared["package"], target_package=declared["target_package"])
    if observed is not None:
        try:
            report["observed"] = observed_status(read_text(observed), declared["package"], declared["target_package"])
        except (OSError, ValueError):
            pass
    if expect and report["observed"] in ("enabled", "disabled", "unavailable", "different_target"):
        report["comparison"] = "matches" if report["observed"] == expect else "differs"
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path, help="decoded UTF-8 AndroidManifest.xml, not an APK")
    parser.add_argument("--observed", type=Path, help="saved, plain Android Overlay Manager listing")
    parser.add_argument("--expect", choices=("enabled", "disabled"), help="desired state for the snapshot's Android user")
    parser.add_argument("--include-packages", action="store_true", help="include package identifiers (off by default)")
    args = parser.parse_args()
    if args.expect and not args.observed:
        parser.error("--expect requires --observed")
    report = run(args.manifest, args.observed, args.expect, args.include_packages)
    json.dump(report, sys.stdout, indent=2)
    print()
    return int(report["declaration"] == "invalid")


if __name__ == "__main__":
    raise SystemExit(main())
