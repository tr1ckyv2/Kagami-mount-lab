"""Run the isolated Kagami Rust regression and parity checks on Linux."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CRATES = ("hosts-normalize", "module-inventory-rs", "module-props-rs",
          "mountinfo-audit", "source-health-rs")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--android-typecheck", action="store_true",
                        help="also check against the installed Android arm64 stdlib; no linking")
    args = parser.parse_args()
    if not sys.platform.startswith("linux"):
        parser.error("legacy comparison fixtures require Linux")
    with tempfile.TemporaryDirectory(prefix="kagami-rust-check-") as directory:
        temp = Path(directory)
        target = temp / "cargo-target"
        env = {**os.environ, "CARGO_TARGET_DIR": str(target)}

        def run(*argv):
            subprocess.run(argv, cwd=ROOT, env=env, timeout=180, check=True)

        def compare(tool, script, *options):
            run(sys.executable, ROOT / "tools" / tool / script, *options)

        for crate in CRATES:
            manifest = ("--manifest-path", ROOT / "tools" / crate / "Cargo.toml")
            cargo_flags = ("--locked", "--offline", *manifest)
            run("cargo", "fmt", *manifest, "--", "--check")
            run("cargo", "test", *cargo_flags)
            run("cargo", "clippy", *cargo_flags, "--all-targets", "--", "-D", "warnings")
            if args.android_typecheck:
                run("cargo", "check", *cargo_flags, "--target", "aarch64-linux-android")
            run("cargo", "build", *cargo_flags, "--release")

        release = target / "release"
        hosts = release / "kagami-hosts-normalize"
        compare("hosts-normalize", "test_build_android.py")
        compare("hosts-normalize", "compare.py", hosts, "--trials", "1")
        compare("hosts-normalize", "compare.py", hosts, "--sorted", "--trials", "1")
        compare("hosts-normalize", "compare-merge.py", hosts, "--trials", "1")
        compare("hosts-normalize", "test_stage.py", hosts)
        compare("hosts-normalize", "test_refresh_shadow.py", hosts)
        compare("hosts-normalize", "test_manual_rules.py", hosts)
        compare("module-inventory-rs", "compare.py", release / "kagami-module-inventory",
                "--trials", "1")
        subprocess.run(
            [sys.executable, ROOT / "tests/benchmark_module_inventory_test.py"],
            cwd=ROOT, env={**env, "KAGAMI_INVENTORY_TEST_BINARY":
                          str(release / "kagami-module-inventory")}, timeout=180, check=True,
        )
        compare("module-props-rs", "compare.py", release / "kagami-module-props")
        compare("source-health-rs", "compare.py", release / "kagami-source-health")

        native_counts = temp / "native-counts"
        run("c++", "-std=c++20", "-O3", "-Wall", "-Wextra", "-Werror", "-Isrc",
            "tools/mountinfo-audit/tests/native_counts.cpp", "-o", native_counts)
        compare("mountinfo-audit", "compare.py", "--cpp", native_counts, "--rust",
                release / "kagami-mountinfo-audit", "--trials", "1")
        compare("mountinfo-audit", "compare_children.py", release / "kagami-mount-children")

    print("All five offline Rust prototypes, Android build helper fixtures, offline Hosts staging and eight parity checks passed.")


if __name__ == "__main__":
    main()
