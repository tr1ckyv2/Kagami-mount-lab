#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Build only the standalone, offline Hosts normalizer for Android arm64."""

import argparse
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
TARGET = "aarch64-linux-android"
# Match the project's native Android API floor.
API = 26
BINARY = "kagami-hosts-normalize"


def verify_elf(readelf, binary):
    metadata = subprocess.check_output(
        [readelf, "--file-header", "--program-headers", binary],
        env={**os.environ, "LC_ALL": "C"}, text=True, timeout=30,
    )
    for pattern in (
        r"^\s*Class:\s+ELF64\s*$",
        r"^\s*Type:\s+DYN\b",
        r"^\s*Machine:\s+AArch64\s*$",
        r"\[Requesting program interpreter: /system/bin/linker64\]",
    ):
        if not re.search(pattern, metadata, re.MULTILINE):
            raise ValueError("expected an Android ARM64 PIE with /system/bin/linker64")


def build(ndk, destination):
    tag = {"Linux": "linux-x86_64", "Darwin": "darwin-x86_64"}.get(platform.system())
    if not tag:
        raise ValueError("this helper requires a Linux or macOS NDK host")
    bin_dir = ndk / "toolchains" / "llvm" / "prebuilt" / tag / "bin"
    linker = bin_dir / f"{TARGET}{API}-clang"
    readelf = bin_dir / "llvm-readelf"
    for tool in (linker, readelf):
        if not tool.is_file() or not os.access(tool, os.X_OK):
            raise ValueError(f"missing executable NDK tool: {tool}")
    if destination.exists() or destination.is_symlink():
        raise ValueError(f"refusing to overwrite {destination}")
    # Put the temporary build beside the destination so publishing uses one
    # filesystem. Neither a failed link nor a wrong ELF can create the output.
    with tempfile.TemporaryDirectory(prefix=".kagami-hosts-", dir=destination.parent) as scratch:
        target_dir = Path(scratch) / "cargo-target"
        env = {**os.environ, "CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER": str(linker),
               "CARGO_TARGET_DIR": str(target_dir)}
        subprocess.run(
            ["cargo", "build", "--manifest-path", HERE / "Cargo.toml", "--locked",
             "--offline", "--release", "--target", TARGET],
            cwd=HERE, env=env, check=True, timeout=300,
        )
        binary = target_dir / TARGET / "release" / BINARY
        verify_elf(readelf, binary)
        checked = Path(scratch) / BINARY
        shutil.copyfile(binary, checked)
        checked.chmod(0o755)
        os.link(checked, destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ndk", type=Path, required=True, help="path to an installed Android NDK")
    parser.add_argument("--output", type=Path, required=True, help="new file in an existing directory")
    args = parser.parse_args()
    destination = args.output.parent.resolve() / args.output.name
    try:
        build(args.ndk.resolve(), destination)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"Hosts Android build failed: {error}", file=sys.stderr)
        return 1
    print(destination)
    return 0


if __name__ == "__main__":
    sys.exit(main())
