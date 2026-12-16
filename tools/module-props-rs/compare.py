"""Compare the Rust stdin inspector against the native scanner on Linux."""
import argparse
from pathlib import Path
import random
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
LIMIT = 1024 * 1024


def cases():
    yield "project metadata", (ROOT / "module/module.prop").read_bytes(), 0
    yield "empty", b"", 0
    yield "repeat/empty name", b"name=one\nname=\nunknown=x", 0
    yield "binary and CRLF", b"name=\xff\0\r\nauthor= x = y\r\n", 0
    yield "exact limit", b"description=" + b"x" * (LIMIT - len(b"description=")), 0
    yield "over limit", b"x" * (LIMIT + 1), 2
    rng = random.Random(30019)
    keys = (b"name", b"version", b"author", b"description", b" name", b"#name")
    for i in range(64):
        lines = [
            rng.choice(keys) + rng.choice((b"=", b"=", b"")) + rng.randbytes(rng.randrange(48))
            for _ in range(rng.randrange(40))
        ]
        yield f"generated-{i}", b"\n".join(lines), 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("rust", type=Path)
    parser.add_argument("--cxx", default="c++")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as path:
        tmp = Path(path)
        native = tmp / "native-reference"
        module = tmp / "module"
        module.mkdir()
        subprocess.run([
            args.cxx, "-std=c++17", "-O2", "-Wall", "-Wextra", "-Werror",
            "-Isrc", "-Iinclude", str(Path(__file__).with_name("native_reference.cpp").resolve()),
            "src/mount/module_scan.cpp", "-o", str(native),
        ], cwd=ROOT, check=True)
        count = 0
        for label, data, expected in cases():
            (module / "module.prop").write_bytes(data)
            cpp = subprocess.run([native, module], capture_output=True, timeout=5)
            rust = subprocess.run([args.rust.resolve()], input=data, capture_output=True, timeout=5)
            if cpp.returncode != expected or rust.returncode != expected or cpp.stdout != rust.stdout:
                raise SystemExit(f"mismatch: {label} (C++ {cpp.returncode}, Rust {rust.returncode})")
            count += 1
        print(f"{count} fixtures matched the original C++ scanner")


if __name__ == "__main__":
    main()
