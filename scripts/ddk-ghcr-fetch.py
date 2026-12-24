#!/usr/bin/env python3
"""Fetch one KMI's DDK prebuilts from the Ylarod/ddk-min OCI image on ghcr.io.

The image layers already contain the prepared kdir-min, clang, and optional
rust trees under /opt/ddk. Only those layers are downloaded, with parallel HTTP
range requests, cached by digest, and the needed subtree is extracted into the
DDK root. This avoids the slower Git LFS host used by ddk-prebuilts.
"""

import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ci_timing  # noqa: E402

CHUNK_SIZE = 16 * 1024 * 1024
RANGE_WORKERS = 8
MANIFEST_ACCEPT = ", ".join([
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
])


class RegistryAuth:
    def __init__(self, registry, repo):
        self.registry = registry
        self.repo = repo
        self._lock = threading.Lock()
        self._token = None

    def token(self):
        with self._lock:
            if self._token is None:
                scope = urllib.parse.quote(f"repository:{self.repo}:pull")
                url = f"https://{self.registry}/token?service={self.registry}&scope={scope}"
                with urllib.request.urlopen(url, timeout=60) as response:
                    body = json.load(response)
                self._token = body.get("token") or body.get("access_token")
                if not self._token:
                    raise RuntimeError("registry token response had no token")
            return self._token

    def invalidate(self, token):
        with self._lock:
            if self._token == token:
                self._token = None


def request_with_auth(url, auth, headers=None, method="GET"):
    last_error = None
    for attempt in range(6):
        token = auth.token()
        request_headers = {"Authorization": "Bearer " + token}
        if headers:
            request_headers.update(headers)
        request = urllib.request.Request(url, headers=request_headers, method=method)
        try:
            return urllib.request.urlopen(request, timeout=120)
        except urllib.error.HTTPError as error:
            last_error = error
            if error.code in (401, 403):
                auth.invalidate(token)
            elif error.code != 429 and not 500 <= error.code < 600:
                raise
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            last_error = error
        time.sleep(min(15, 2 ** attempt))
    raise RuntimeError(f"request failed for {url}: {last_error}")


def get_json(url, auth, headers=None):
    with request_with_auth(url, auth, headers) as response:
        return json.load(response)


def resolve_manifest(registry, repo, tag, auth):
    base = f"https://{registry}/v2/{repo}"
    manifest = get_json(f"{base}/manifests/{tag}", auth, {"Accept": MANIFEST_ACCEPT})
    if "manifests" in manifest:
        digest = None
        for entry in manifest["manifests"]:
            platform = entry.get("platform") or {}
            if platform.get("os") == "linux" and platform.get("architecture") == "amd64":
                digest = entry["digest"]
                break
        if digest is None and manifest["manifests"]:
            digest = manifest["manifests"][0]["digest"]
        if digest is None:
            raise RuntimeError(f"no manifest found in image index for {tag}")
        manifest = get_json(f"{base}/manifests/{digest}", auth, {"Accept": MANIFEST_ACCEPT})
    config = get_json(f"{base}/blobs/{manifest['config']['digest']}", auth)
    return base, manifest, config


def layer_for(manifest, config, tag, group, kmi):
    history = [entry for entry in config.get("history", []) if not entry.get("empty_layer")]
    layers = manifest.get("layers", [])
    if len(history) != len(layers):
        raise RuntimeError(f"cannot map history to layers for {tag}")
    for entry, layer in zip(history, layers):
        created_by = entry.get("created_by") or ""
        if group == "clang" and "/mnt/clang.tar.zst" in created_by:
            return layer
        if group == "rust" and "/mnt/rust/" in created_by:
            return layer
        if (
            group == "kdir"
            and f"ANDROID_VER={kmi}" in created_by
            and "/opt/ddk/kdir/" in created_by
        ):
            return layer
    raise RuntimeError(f"no {group} layer found in {tag}")


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download_blob(base, auth, layer, cache):
    digest = layer.get("digest", "")
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        raise RuntimeError(f"unsupported layer digest: {digest}")
    expected = digest.split(":", 1)[1]
    size = int(layer["size"])
    store = os.path.join(cache, "ghcr-blobs")
    os.makedirs(store, exist_ok=True)
    target = os.path.join(store, f"sha256-{expected}")

    if os.path.isfile(target) and os.path.getsize(target) == size:
        print(f"Using cached layer {digest[:19]} ({size / 1e6:.1f} MB)", flush=True)
        return target

    short = digest[:19]
    print(f"Downloading layer {short} ({size / 1e6:.1f} MB)", flush=True)
    url = f"{base}/blobs/{digest}"
    partial = target + ".partial"
    if os.path.exists(partial):
        os.remove(partial)
    with open(partial, "wb") as handle:
        handle.truncate(size)

    ranges = [
        (start, min(size, start + CHUNK_SIZE) - 1)
        for start in range(0, size, CHUNK_SIZE)
    ]
    progress = {"done": 0}
    progress_lock = threading.Lock()
    start_time = time.monotonic()
    stop_reporting = threading.Event()

    def report():
        while not stop_reporting.wait(5):
            elapsed = max(time.monotonic() - start_time, 0.001)
            with progress_lock:
                done = progress["done"]
            print(
                f"  {done / 1e6:.0f}/{size / 1e6:.0f} MB, "
                f"{done * 8 / elapsed / 1e6:.1f} Mbps",
                flush=True,
            )

    def fetch_range(start, end):
        last_error = None
        expected_length = end - start + 1
        for attempt in range(5):
            try:
                response = request_with_auth(
                    url, auth, {"Range": f"bytes={start}-{end}"}
                )
                with response, open(partial, "r+b", buffering=0) as handle:
                    if response.status != 206:
                        raise RuntimeError(
                            f"unexpected HTTP status {response.status} for range"
                        )
                    content_range = response.headers.get("Content-Range", "")
                    if not content_range.startswith(f"bytes {start}-{end}/"):
                        raise RuntimeError(
                            f"unexpected Content-Range {content_range!r} "
                            f"for bytes {start}-{end}"
                        )
                    handle.seek(start)
                    written = 0
                    while written < expected_length:
                        chunk = response.read(min(1024 * 1024, expected_length - written))
                        if not chunk:
                            break
                        view = memoryview(chunk)
                        while view:
                            count = handle.write(view)
                            view = view[count:]
                        written += len(chunk)
                    if written != expected_length:
                        raise RuntimeError(
                            f"short range read at {start}: {written}/{expected_length}"
                        )
                with progress_lock:
                    progress["done"] += expected_length
                return
            except Exception as error:  # noqa: BLE001 - retry any transfer error
                last_error = error
                time.sleep(min(10, 1 + attempt))
        raise RuntimeError(f"range {start}-{end} failed: {last_error}")

    reporter = threading.Thread(target=report, daemon=True)
    reporter.start()
    try:
        if ranges:
            workers = min(RANGE_WORKERS, len(ranges))
            with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
                futures = [pool.submit(fetch_range, start, end) for start, end in ranges]
                for future in concurrent.futures.as_completed(futures):
                    future.result()
    except BaseException:
        stop_reporting.set()
        reporter.join(timeout=1)
        if os.path.exists(partial):
            os.remove(partial)
        raise
    stop_reporting.set()
    reporter.join(timeout=1)

    elapsed = max(time.monotonic() - start_time, 0.001)
    print(
        f"  finished {size / 1e6:.0f} MB in {elapsed:.0f}s "
        f"({size * 8 / elapsed / 1e6:.1f} Mbps)",
        flush=True,
    )
    actual = sha256_file(partial)
    if actual != expected:
        os.remove(partial)
        raise RuntimeError(f"sha256 mismatch for layer {digest}: got {actual}")
    os.replace(partial, target)
    return target


def extract_tree(blob, root, group, name):
    target = os.path.join(root, group, name)
    if os.path.isdir(target):
        print(f"Already extracted {group}/{name}", flush=True)
        return
    os.makedirs(os.path.join(root, group), exist_ok=True)
    staging = tempfile.mkdtemp(prefix=f".staging-{group}-", dir=root)
    try:
        prefix = f"opt/ddk/{group}/{name}"
        result = subprocess.run(
            ["tar", "--force-local", "-xzf", blob, "-C", staging, prefix],
            stdout=subprocess.DEVNULL,
        )
        if result.returncode != 0:
            raise RuntimeError(f"tar failed extracting {prefix}")
        extracted = os.path.join(staging, "opt", "ddk", group, name)
        if not os.path.isdir(extracted):
            raise RuntimeError(f"layer did not contain {prefix}")
        if os.path.exists(target):
            shutil.rmtree(target)
        os.rename(extracted, target)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    print(f"Extracted {group}/{name}", flush=True)


def ensure_kdir_source(root, kmi):
    kdir = os.path.join(root, "kdir", kmi)
    src = os.path.abspath(os.path.join(root, "src", kmi))
    makefile = os.path.join(kdir, "Makefile")
    stat = os.stat(makefile)
    with open(makefile, "r", encoding="utf-8") as handle:
        text = handle.read()
    old_root = "/opt/ddk/"
    new_root = os.path.abspath(root).replace("\\", "/").rstrip("/") + "/"
    if old_root in text:
        text = text.replace(old_root, new_root)
        with open(makefile, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.utime(makefile, ns=(stat.st_atime_ns, stat.st_mtime_ns))
        print(f"Pointed kdir Makefile at {os.path.abspath(root)}", flush=True)
    if old_root in text:
        raise RuntimeError(f"kdir Makefile still references {old_root}")
    source_link = os.path.join(kdir, "source")
    if os.path.islink(source_link):
        if os.readlink(source_link) != src:
            os.unlink(source_link)
            os.symlink(src, source_link)
    elif not os.path.exists(source_link):
        os.symlink(src, source_link)


def verify_tree(root, group, name):
    if group == "kdir":
        needed = os.path.join(root, "kdir", name, "Makefile")
        src_makefile = os.path.join(root, "src", name, "Makefile")
        if not os.path.isfile(src_makefile):
            raise RuntimeError(f"missing {src_makefile} after extraction")
    elif group == "clang":
        needed = os.path.join(root, "clang", name, "bin", "clang")
    else:
        needed = os.path.join(root, "rust", name, "bin", "rustc")
    if not os.path.isfile(needed):
        raise RuntimeError(f"missing {needed} after extraction")


def verify_kdir_include(root, kmi):
    makefile = os.path.join(root, "kdir", kmi, "Makefile")
    with open(makefile, "r", encoding="utf-8") as handle:
        text = handle.read()
    expected = os.path.abspath(os.path.join(root, "src", kmi)).replace("\\", "/")
    if expected not in text:
        raise RuntimeError(f"kdir Makefile does not include {expected}")
    if "/opt/ddk/" in text:
        raise RuntimeError(f"kdir Makefile still references /opt/ddk/")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--registry", default="ghcr.io")
    parser.add_argument("--image", default="ylarod/ddk-min")
    parser.add_argument("--release", default="20260828")
    parser.add_argument("--kmi", required=True)
    parser.add_argument("--clang", required=True)
    parser.add_argument("--rust", default="")
    parser.add_argument("--cache", required=True)
    parser.add_argument("--root", required=True)
    args = parser.parse_args()

    for label, value in (("kmi", args.kmi), ("clang", args.clang), ("release", args.release)):
        if not re.fullmatch(r"[A-Za-z0-9._-]+", value):
            raise RuntimeError(f"unsafe {label} name: {value}")
    if args.rust and not re.fullmatch(r"[A-Za-z0-9._-]+", args.rust):
        raise RuntimeError(f"unsafe rust name: {args.rust}")

    tag = f"{args.kmi}-{args.release}"
    auth = RegistryAuth(args.registry, args.image)
    print(f"Resolving {args.registry}/{args.image}:{tag}", flush=True)
    base, manifest, config = resolve_manifest(args.registry, args.image, tag, auth)

    required = [("kdir", args.kmi), ("clang", args.clang)]
    if args.rust:
        required.append(("rust", args.rust))

    os.makedirs(args.root, exist_ok=True)
    download_seconds = 0.0
    extract_seconds = 0.0
    try:
        for group, name in required:
            layer = layer_for(manifest, config, tag, group, args.kmi)
            started = time.monotonic()
            try:
                blob = download_blob(base, auth, layer, args.cache)
            finally:
                download_seconds += time.monotonic() - started
            started = time.monotonic()
            try:
                if group == "kdir":
                    extract_tree(blob, args.root, "kdir", args.kmi)
                    extract_tree(blob, args.root, "src", args.kmi)
                    ensure_kdir_source(args.root, args.kmi)
                else:
                    extract_tree(blob, args.root, group, name)
                verify_tree(args.root, group, name)
            finally:
                extract_seconds += time.monotonic() - started
        verify_kdir_include(args.root, args.kmi)
    finally:
        ci_timing.record(args.kmi, "download", download_seconds)
        ci_timing.record(args.kmi, "extract", extract_seconds)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(1)
