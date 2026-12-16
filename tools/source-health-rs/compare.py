"""Compare the Rust source-checkout report with the original Python tool."""
import argparse
import json
from pathlib import Path
import random
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
REQUIRED = ("CMakeLists.txt", "module.yaml", "module/module.prop",
            "tools/webui/package-lock.json", "LICENSE")


def run(command, root):
    return subprocess.run([*command, "--root", root], capture_output=True, timeout=10)


def compare(legacy, rust, root):
    def semantic(result):
        report = json.loads(result.stdout)
        del report["elapsed_ms"]
        return result.returncode, report
    if semantic(run(legacy, root)) != semantic(run(rust, root)):
        raise SystemExit("source-health reports differ")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("rust", type=Path)
    args = parser.parse_args()
    legacy = (sys.executable, ROOT / "scripts/source-health.py")
    rust = (args.rust.resolve(),)
    compare(legacy, rust, ROOT)
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        compare(legacy, rust, root)
        for name in REQUIRED:
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        props, manifest = root / REQUIRED[2], root / REQUIRED[1]
        rng = random.Random(419)
        ids = ["a", "b_v2", "üç", "other", "", " a"]
        versions = ["v0.0.0", "v2.10.91", "2.10.91", "v2.10.91-rc", ""]
        for _ in range(40):
            declared, actual, version = rng.choice(ids), rng.choice(ids), rng.choice(versions)
            manifest.write_bytes(f"id:#ignore\r\nid:\r\n\t{declared} # comment\r\n".encode())
            props.write_bytes(f"id=discard\r\nid={actual}\u2028version={version}\r".encode())
            compare(legacy, rust, root)
        submodule = root / "third_party/lkmloader"
        submodule.mkdir(parents=True)
        compare(legacy, rust, root)
        (submodule / ".git").touch()
        compare(legacy, rust, root)
        props.write_bytes(b"x" * (1024 * 1024 + 1))
        too_large = run(rust, root)
        assert too_large.returncode == 2 and not too_large.stdout
        props.write_bytes(b"id=a\nversion=\xff")
        invalid_utf8 = run(rust, root)
        assert invalid_utf8.returncode == 2 and not invalid_utf8.stdout
    print("44 checkout cases matched Python; oversized and non-UTF-8 metadata rejected")


if __name__ == "__main__":
    main()
