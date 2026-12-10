#!/usr/bin/env python3
"""Read-only release archive integrity checks. Does not extract or execute files."""
import argparse
import stat
import zipfile
from pathlib import PurePosixPath

REQUIRED = {"module.prop", "customize.sh", "metamount.sh", "webroot/index.html",
            "webroot/config.json", "webroot/icon.svg"}
MAX_UNCOMPRESSED = 512 * 1024 * 1024
MAX_ENTRIES = 4096


def validate(archive):
    with zipfile.ZipFile(archive) as package:
        entries = package.infolist()
        if len(entries) > MAX_ENTRIES or sum(item.file_size for item in entries) > MAX_UNCOMPRESSED:
            raise ValueError("package exceeds integrity-check limits")
        names = {}
        for item in entries:
            name = item.filename.removeprefix("./")
            if name in ("", ".") and item.is_dir():
                continue
            parts = name.rstrip("/").split("/")
            mode = stat.S_IFMT(item.external_attr >> 16)
            if (not name or "\\" in name or any(part in ("", ".", "..") for part in parts)
                    or PurePosixPath(name).is_absolute() or ":" in parts[0]
                    or mode not in (0, stat.S_IFREG, stat.S_IFDIR)):
                raise ValueError(f"unsafe archive entry: {name!r}")
            normalized = name.rstrip("/")
            if normalized in names:
                raise ValueError(f"duplicate archive entry: {name!r}")
            names[normalized] = item
        files = {name for name, item in names.items() if not item.is_dir()}
        if missing := REQUIRED - files:
            raise ValueError(f"missing package files: {', '.join(sorted(missing))}")
        if any(names[name].file_size == 0 for name in REQUIRED):
            raise ValueError("empty required package file")
        metadata = package.read(names["module.prop"]).decode("utf-8")
        keys = {}
        for line in metadata.splitlines():
            if "=" not in line:
                continue
            key, value = line.split("=", 1)
            if key in keys:
                raise ValueError(f"duplicate module metadata: {key}")
            keys[key] = value
        if not all(keys.get(key, "").strip() for key in ("id", "name", "version", "versionCode", "author")):
            raise ValueError("incomplete module metadata")
        if not keys["versionCode"].isascii() or not keys["versionCode"].isdigit():
            raise ValueError("invalid module versionCode")
        controllers = sorted(files & {"kagamid", "kagamid-arm64-v8a"})
        if not controllers:
            raise ValueError("missing controller executable")
        for name in ("lkmloader", *controllers):
            if name not in files:
                raise ValueError(f"missing executable: {name}")
            with package.open(names[name]) as executable:
                header = executable.read(64)
            # ARM64 little-endian ELF64 executable or PIE. Structural check only,
            # not a claim of ABI/KMI compatibility.
            if (len(header) != 64 or header[:7] != b"\x7fELF\x02\x01\x01"
                    or int.from_bytes(header[16:18], "little") not in (2, 3)
                    or int.from_bytes(header[18:20], "little") != 183
                    or int.from_bytes(header[52:54], "little") != 64):
                raise ValueError(f"invalid ARM64 ELF header: {name}")
        if bad := package.testzip():
            raise ValueError(f"CRC failure: {bad}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    args = parser.parse_args()
    try:
        validate(args.archive)
    except (ValueError, OSError, RuntimeError, zipfile.BadZipFile) as error:
        parser.exit(1, f"Package validation failed: {error}\n")
    print("Package integrity validation passed")
