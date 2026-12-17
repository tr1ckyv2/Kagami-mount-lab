# SPDX-License-Identifier: MIT
"""Unit and CLI checks for the standalone Android build helper."""

import importlib.util
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "build-android.py"
SPEC = importlib.util.spec_from_file_location("build_android", SCRIPT)
BUILDER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BUILDER)


def fixture(path, machine=183, interpreter=b"/system/bin/linker64\0", kind=3):
    ident = b"\x7fELF\x02\x01\x01" + bytes(9)
    header = struct.pack("<16sHHIQQQIHHHHHH", ident, kind, machine, 1,
                         0, 64, 0, 0, 64, 56, 1, 0, 0, 0)
    ph = struct.pack("<IIQQQQQQ", 3, 4, len(header) + 56,
                     0, 0, len(interpreter), len(interpreter), 1)
    path.write_bytes(header + ph + interpreter)


@unittest.skipUnless(sys.platform.startswith("linux"), "requires Linux ELF fixtures and shell")
class AndroidBuildTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / "output"
        self.ndk = self.root / "ndk with spaces"
        tools = self.ndk / "toolchains/llvm/prebuilt/linux-x86_64/bin"
        tools.mkdir(parents=True)
        self.script(tools / "aarch64-linux-android26-clang", "#!/bin/sh\nexit 1\n")
        self.script(tools / "llvm-readelf", '#!/bin/sh\nexec readelf "$@"\n')
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.input = self.root / "fixture.elf"
        fixture(self.input)

    def script(self, path, content):
        path.write_text(content)
        path.chmod(0o755)

    def invoke(self):
        return subprocess.run(
            [sys.executable, SCRIPT, "--ndk", self.ndk, "--output", self.output],
            env={**os.environ, "PATH": f"{self.bin}:{os.environ['PATH']}",
                 "TEST_ANDROID_FIXTURE": str(self.input)},
            text=True, capture_output=True,
        )

    def cargo_fixture(self):
        self.script(self.bin / "cargo", r"""#!/bin/sh
set -eu
case "$CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER" in
  */ndk\ with\ spaces/*/aarch64-linux-android26-clang) ;;
  *) exit 5;;
esac
[ "$#" = 8 ]
[ "$1" = build ]
[ "$2" = --manifest-path ]
[ -f "$3" ]
[ "$4" = --locked ]
[ "$5" = --offline ]
[ "$6" = --release ]
[ "$7" = --target ]
[ "$8" = aarch64-linux-android ]
folder="$CARGO_TARGET_DIR/aarch64-linux-android/release"
mkdir -p "$folder"
cp "$TEST_ANDROID_FIXTURE" "$folder/kagami-hosts-normalize"
""")

    def test_valid_fixture_publishes_once(self):
        self.cargo_fixture()
        result = self.invoke()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.output.read_bytes(), self.input.read_bytes())
        self.assertTrue(os.access(self.output, os.X_OK))
        result = self.invoke()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("refusing to overwrite", result.stderr)

    def test_wrong_target_or_interpreter_never_publishes(self):
        self.cargo_fixture()
        for options in ({"machine": 62}, {"interpreter": b"/lib/ld-linux-aarch64.so.1\0"},
                        {"kind": 2}):
            with self.subTest(options=options):
                fixture(self.input, **options)
                result = self.invoke()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("expected an Android ARM64 PIE", result.stderr)
                self.assertFalse(self.output.exists())

    def test_missing_linker_fails_before_cargo(self):
        (self.ndk / "toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android26-clang").unlink()
        result = self.invoke()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("missing executable NDK tool", result.stderr)
        self.assertFalse(self.output.exists())

    def test_cargo_failure_never_publishes(self):
        self.script(self.bin / "cargo", "#!/bin/sh\nexit 9\n")
        result = self.invoke()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("non-zero exit status 9", result.stderr)
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
