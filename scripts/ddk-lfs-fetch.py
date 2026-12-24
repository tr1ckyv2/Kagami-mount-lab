#!/usr/bin/env python3
"""Download selected Git LFS objects for a commit with the Python stdlib."""

import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.request


def git_show(git_dir, spec):
    return subprocess.check_output(
        ["git", "-C", git_dir, "show", spec],
        stderr=subprocess.PIPE,
    ).decode("utf-8")


def parse_pointer(text, path):
    oid = None
    size = None
    for line in text.splitlines():
        if line.startswith("oid sha256:"):
            oid = line.split(":", 1)[1].strip()
        elif line.startswith("size "):
            size = int(line.split(" ", 1)[1].strip())
    if not oid or not re.fullmatch(r"[0-9a-f]{64}", oid) or size is None:
        raise ValueError(f"{path} is not a Git LFS pointer")
    return oid, size


def lfs_url(git_dir, commit, fallback):
    try:
        config = git_show(git_dir, f"{commit}:.lfsconfig")
    except subprocess.CalledProcessError:
        return fallback.rstrip("/")
    match = re.search(r"^\s*url\s*=\s*(\S+)\s*$", config, re.MULTILINE)
    if not match:
        return fallback.rstrip("/")
    return match.group(1).rstrip("/")


def batch_downloads(base_url, objects):
    payload = {
        "operation": "download",
        "transfers": ["basic"],
        "objects": [{"oid": oid, "size": size} for oid, size in objects],
    }
    request = urllib.request.Request(
        base_url + "/objects/batch",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Accept": "application/vnd.git-lfs+json",
            "Content-Type": "application/vnd.git-lfs+json",
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=120) as response:
        body = json.load(response)
    actions = {}
    for item in body.get("objects", []):
        oid = item.get("oid")
        if item.get("error") or oid not in {entry[0] for entry in objects}:
            if item.get("error"):
                raise RuntimeError(f"LFS batch error for {oid}: {item['error']}")
            continue
        download = item.get("actions", {}).get("download")
        if not download or not download.get("href"):
            raise RuntimeError(f"no LFS download action for {oid}")
        actions[oid] = download
    return actions


def download_object(action, oid, size, target):
    request = urllib.request.Request(
        action["href"],
        headers=action.get("header") or {},
    )
    digest = hashlib.sha256()
    written = 0
    partial = target + ".part"
    try:
        with urllib.request.urlopen(request, timeout=300) as response, open(partial, "wb") as output:
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                output.write(chunk)
                digest.update(chunk)
                written += len(chunk)
    except Exception:
        try:
            os.remove(partial)
        except FileNotFoundError:
            pass
        raise
    if written != size:
        os.remove(partial)
        raise RuntimeError(f"size mismatch for {oid}: got {written}, expected {size}")
    if digest.hexdigest() != oid:
        os.remove(partial)
        raise RuntimeError(f"sha256 mismatch for {oid}")
    os.replace(partial, target)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--git-dir", required=True)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--remote-url", required=True)
    parser.add_argument("--cache", required=True)
    parser.add_argument("paths", nargs="+")
    args = parser.parse_args()

    store = os.path.join(args.cache, "lfs-objects")
    os.makedirs(store, exist_ok=True)

    missing = []
    for path in args.paths:
        pointer = git_show(args.git_dir, f"{args.commit}:{path}")
        oid, size = parse_pointer(pointer, path)
        target = os.path.join(store, oid)
        if os.path.isfile(target) and os.path.getsize(target) == size:
            print(f"Using cached LFS object for {path}")
            continue
        missing.append((oid, size, path, target))

    if not missing:
        return 0

    base_url = lfs_url(args.git_dir, args.commit, args.remote_url)
    actions = batch_downloads(base_url, [(oid, size) for oid, size, _, _ in missing])
    downloads = []
    for oid, size, path, target in missing:
        action = actions.get(oid)
        if action is None:
            raise RuntimeError(f"LFS batch response omitted {path} ({oid})")
        print(f"Downloading {path} ({size} bytes)", flush=True)
        downloads.append((action, oid, size, target))
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(3, len(downloads))) as pool:
        futures = [pool.submit(download_object, action, oid, size, target)
                   for action, oid, size, target in downloads]
        for future in concurrent.futures.as_completed(futures):
            future.result()
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(1)
