#!/usr/bin/env python3
"""Read-only release archive integrity checks. Does not extract or execute files."""
import argparse
import re
import stat
import zipfile
from pathlib import PurePosixPath

REQUIRED = {"module.prop", "customize.sh", "metamount.sh", "service.sh", "dns.sh", "webroot/index.html",
            "webroot/config.json", "webroot/icon.svg"}
LICENSE_FILES = {"LICENSE", "licenses/lkmloader-MIT.txt"} | {
    f"licenses/webui/LICENSE.{name}" for name in ("webui", "material", "lit", "tslib", "lucide")
}
REQUIRED |= LICENSE_FILES
MAX_UNCOMPRESSED = 512 * 1024 * 1024
MAX_ENTRIES = 4096


KMIS = ("android12-5.10", "android13-5.10", "android13-5.15", "android14-5.15",
        "android14-6.1", "android15-6.6", "android16-6.12", "android17-6.18")


def validate(archive, release=False, no_lkm=False):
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
        required = set(REQUIRED)
        if no_lkm:
            required.discard("licenses/lkmloader-MIT.txt")
            blocked = sorted(
                name for name in names
                if name == "kasumi" or name.startswith("kasumi/")
                or "lkmloader" in name.split("/")
                or name.endswith(".ko")
                or name == "licenses/lkmloader-MIT.txt"
            )
            if blocked:
                raise ValueError("no-LKM package contains LKM entries: " + ", ".join(blocked))
        if missing := required - files:
            raise ValueError(f"missing package files: {', '.join(sorted(missing))}")
        if any(names[name].file_size == 0 for name in required):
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
        if keys["id"] != "kagami_mount_lab":
            raise ValueError("unexpected module ID")
        if release and no_lkm:
            raise ValueError("--release cannot be combined with --no-lkm")
        if release:
            required = {"kasumi/KASUMI-NOTICE", "kasumi/KASUMI-LICENSE-GPL-2.0"}
            for kmi in KMIS:
                required.add(f"kasumi/{kmi}_arm64_kasumi_next_lkm.ko")
                revision = f"kasumi/{kmi}.revision"
                if (revision not in files or names[revision].file_size > 41
                        or not re.fullmatch(rb"[0-9a-f]{40}\n?", package.read(names[revision]))):
                    raise ValueError(f"invalid Kasumi revision: {kmi}")
            for name in sorted(required):
                if name not in files or not names[name].file_size:
                    raise ValueError(f"missing or empty release asset: {name}")
        if not keys["versionCode"].isascii() or not keys["versionCode"].isdigit():
            raise ValueError("invalid module versionCode")
        controllers = sorted(files & {"kagamid", "kagamid-arm64-v8a"})
        if not controllers:
            raise ValueError("missing controller executable")
        executables = controllers if no_lkm else ("lkmloader", *controllers)
        for name in executables:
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
    parser.add_argument("--release", action="store_true")
    parser.add_argument("--no-lkm", action="store_true",
                        help="validate a built-in Kasumi package without lkmloader or LKM assets")
    parser.add_argument("archive")
    args = parser.parse_args()
    try:
        validate(args.archive, args.release, args.no_lkm)
    except (ValueError, OSError, RuntimeError, zipfile.BadZipFile) as error:
        parser.exit(1, f"Package validation failed: {error}\n")
    print("Package integrity validation passed")
