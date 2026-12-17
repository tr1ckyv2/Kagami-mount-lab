"""Rootless comparison against the original C++ OverlayFS snapshot reader."""
import argparse
from pathlib import Path
import random
import statistics
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]


def cases(snapshot):
    rng = random.Random(23)
    alphabet = [b"/system/a", b"/system-ext/a", b"/system/a\\040b", b"/system",
                b"/system/\\377", b"/system/\\000", b"/system/\\777",
                b"/system/\\134", b"/system", b"", b"/system/a\\040b/c"]
    yield b"/system", b""
    yield b"/system/a b", b"1 2 0:1 / /system/a\\040b/c"
    yield b"/", b"1 2 0:1 / /ordinary\n1 2 0:1 / //unusual\n"
    for _ in range(50):
        tokens = [b"1 2 0:1 / " + rng.choice(alphabet)
                  for _ in range(rng.randrange(100))]
        yield b"/system", b"\n".join(tokens)
    if snapshot is not None:
        data = snapshot.read_bytes()
        for root in (b"/proc", b"/sys", b"/dev"):
            yield root, data


def benchmark(native, rust):
    input_data = b"".join(
        b"%d 1 0:18 / %s%d%s rw - tmpfs none rw\n"
        % (i, b"/system/m" if i % 53 == 0 else b"/unrelated/m", i,
           b"\\040x" if i % 7 == 0 else b"")
        for i in range(1, 20001)
    )
    bins = native, rust
    times = [[], []]
    for run in range(13):
        for i in ((0, 1) if run % 2 == 0 else (1, 0)):
            start = time.perf_counter()
            result = subprocess.run([bins[i], "/system"], input=input_data,
                                    capture_output=True, check=True, timeout=10)
            elapsed = 1000 * (time.perf_counter() - start)
            if run == 0 and i == 0:
                expected = result.stdout
            if result.stdout != expected:
                raise SystemExit("benchmark output differed")
            if run:
                times[i].append(elapsed)
    cpp, rs = map(statistics.median, times)
    print(f"{len(input_data)} bytes; C++ {cpp:.2f} ms / Rust {rs:.2f} ms process p50")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("rust", type=Path)
    parser.add_argument("--snapshot", type=Path)
    parser.add_argument("--cxx", default="c++")
    parser.add_argument("--benchmark", action="store_true")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        native = Path(directory) / "native-children"
        subprocess.run([
            args.cxx, "-std=c++20", "-O2", "-Wall", "-Wextra", "-Werror", "-Isrc",
            "tools/mountinfo-audit/tests/native_children.cpp", "-o", str(native),
        ], cwd=ROOT, check=True)
        total = 0
        for index, (root, data) in enumerate(cases(args.snapshot)):
            cpp = subprocess.run([native, root], input=data, capture_output=True, timeout=5)
            rust = subprocess.run([args.rust.resolve(), root], input=data, capture_output=True, timeout=5)
            if cpp.returncode or rust.returncode or cpp.stdout != rust.stdout:
                raise SystemExit(f"case {index} differed (C++={cpp.returncode}, Rust={rust.returncode})")
            total += 1
        print(f"{total} cases matched the original C++ OverlayFS snapshot reader")
        if args.benchmark:
            benchmark(native, args.rust.resolve())


if __name__ == "__main__":
    main()
