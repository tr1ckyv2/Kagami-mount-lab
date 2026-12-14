#!/usr/bin/env python3
"""Inspect a local module ZIP and optionally compare disposable Manager state snapshots."""
import argparse
import json
import os
from pathlib import Path
import re
import stat
import zipfile


MAX_ARCHIVE = 512 * 1024 * 1024
MAX_ENTRIES = 4096
MAX_PROP = 16 * 1024
ID = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,127}")
MARKERS = ("disable", "remove", "update", "skip_mount")
HOOKS = ("customize.sh", "post-fs-data.sh", "post-mount.sh", "service.sh",
         "boot-completed.sh", "uninstall.sh", "action.sh", "metainstall.sh",
         "metamount.sh", "metauninstall.sh")
PARTITIONS = ("system", "vendor", "product", "system_ext", "odm", "oem")


def kind(path):
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        return "absent"
    except OSError:
        return "unknown"
    if stat.S_ISDIR(mode):
        return "directory"
    if stat.S_ISREG(mode):
        return "regular"
    return "unknown"


def inspect_zip(path):
    if kind(path) != "regular":
        raise ValueError("expected a regular ZIP file")
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_ARCHIVE:
            raise ValueError("ZIP exceeds input limits")
        with zipfile.ZipFile(stream) as archive:
            entries = archive.infolist()
            if len(entries) > MAX_ENTRIES or sum(row.file_size for row in entries) > MAX_ARCHIVE:
                raise ValueError("ZIP exceeds inspection limits")
            names = {}
            for row in entries:
                original = row.orig_filename.removeprefix("./")
                name = original.rstrip("/")
                mode = stat.S_IFMT(row.external_attr >> 16)
                if (not name or any(c in original for c in ("\\", ":", "\x00"))
                        or any(ord(c) < 32 for c in name)
                        or any(p in ("", ".", "..") for p in name.split("/"))
                        or mode not in (0, stat.S_IFDIR if row.is_dir() else stat.S_IFREG)
                        or name in names):
                    raise ValueError("invalid or duplicate ZIP entry")
                names[name] = row
            for name in names:
                parent = name.rpartition("/")[0]
                while parent:
                    if parent in names and not names[parent].is_dir():
                        raise ValueError("file is also a ZIP directory")
                    parent = parent.rpartition("/")[0]
            prop = names.get("module.prop")
            if not prop or prop.is_dir() or not 0 < prop.file_size <= MAX_PROP:
                raise ValueError("missing or oversized root module.prop")
            with archive.open(prop) as source:
                data = source.read(MAX_PROP + 1)
            if len(data) > MAX_PROP:
                raise ValueError("module.prop exceeds inspection limit")
            fields = {}
            for line in data.decode("utf-8").splitlines():
                if not line.strip() or line.lstrip().startswith("#"):
                    continue
                key, sep, value = line.partition("=")
                if not sep or not key or key in fields:
                    raise ValueError("invalid or duplicate module property")
                fields[key] = value.strip()
            module = fields.get("id", "")
            version = fields.get("version", "")
            code = fields.get("versionCode", "")
            if (not ID.fullmatch(module) or not version or len(version) > 120
                    or not version.isprintable() or not re.fullmatch(r"[0-9]{1,10}", code)):
                raise ValueError("invalid module identity or version")
            files = [name for name, row in names.items() if not row.is_dir()]
            return {"id": module, "version": version, "version_code": int(code),
                    "metamodule_declared": fields.get("metamodule", "").lower() in ("1", "true"),
                    "hooks_present": [hook for hook in HOOKS if hook in files],
                    "partitions_present": [p for p in PARTITIONS if any(
                        item.startswith((p + "/", "system/" + p + "/")) for item in files)],
                    "archive_entries": len(entries), "compatibility": "unmeasured",
                    "execution": "not_attempted"}


def markers(root, module, area):
    if root is None:
        return {"directory": "unmeasured"}
    base = root / area
    area_kind = kind(base) if kind(root) == "directory" else "unknown"
    if area_kind != "directory":
        return {"directory": "absent" if area_kind == "absent" else "unknown"}
    directory = base / module
    state = kind(directory)
    if state != "directory":
        return {"directory": "absent" if state == "absent" else "unknown"}
    values = {}
    for name in MARKERS:
        v = kind(directory / name)
        values[name] = {"absent": "absent", "regular": "present"}.get(v, "unknown")
    return {"directory": "present", **values}


def removal_preview(root):
    # Deliberately never enumerate unknown children or follow configuration paths.
    base = root / "kagami_mount_lab"
    base_kind = kind(base) if kind(root) == "directory" else "unknown"
    if base_kind == "directory":
        checkpoint = kind(base / "config.json.checkpoint")
        saved_settings = kind(base / "config.json")
    else:
        checkpoint = saved_settings = "absent" if base_kind == "absent" else "unknown"
    return {
        "private_data_directory": base_kind,
        "settings": {"observation": saved_settings, "policy": "remove_on_success"},
        "manual_checkpoint": {"observation": checkpoint, "policy": "retain_regular_file"},
        "shared_or_external_mirror": "not_inspected",
        "live_mounts_and_dns_cleanup": "unmeasured",
        "removal": "not_attempted",
    }


def preview(package, state_root=None, current_provider=None):
    result = inspect_zip(package)
    installed = markers(state_root, result["id"], "modules")
    staged = markers(state_root, result["id"], "modules_update")
    notices = []
    if installed.get("disable") == "present":
        notices.append("installed_disabled_check_after_update")
    if staged["directory"] == "present":
        notices.append("staged_candidate_present")
    if result["metamodule_declared"] and current_provider and current_provider != result["id"]:
        notices.append("different_metamodule_reported_review_before_switch")
    return {"schema": 1, "kind": "kagami-install-preview", "package": result,
            "installed": installed, "staged": staged, "notices": notices,
            "provider_evidence": "caller_supplied" if current_provider else "unmeasured",
            "live_mounts": "unmeasured"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    parser.add_argument("--state-root", type=Path, help="trusted offline Manager state snapshot")
    parser.add_argument("--removal-snapshot", type=Path, help="trusted offline copy of /data/adb")
    parser.add_argument("--current-provider", help="explicitly reported current metamodule ID")
    args = parser.parse_args()
    if args.current_provider and not ID.fullmatch(args.current_provider):
        parser.error("invalid current provider ID")
    try:
        result = preview(args.package, args.state_root, args.current_provider)
    except (OSError, ValueError, RuntimeError, NotImplementedError, zipfile.BadZipFile, EOFError):
        parser.exit(2, "Could not inspect the ZIP or its module metadata.\n")
    if args.removal_snapshot is not None:
        result["removal_preview"] = removal_preview(args.removal_snapshot)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
