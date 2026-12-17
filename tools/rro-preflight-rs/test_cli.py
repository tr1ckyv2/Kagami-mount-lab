"""Compare the documented Rust RRO command with the previous Python CLI."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
ORACLE = ROOT / "tests/rro_preflight_oracle.py"
URI = "http://schemas.android.com/apk/res/android"
PACKAGE = "dev.example.overlay"
TARGET = "dev.example.target"
MANIFEST = (
    f'<manifest xmlns:a="{URI}" package="{PACKAGE}">'
    f'<overlay a:targetPackage="{TARGET}" a:targetName="Colors" a:resourcesMap="@xml/test"/>'
    '<application a:hasCode="false"/></manifest>'
)


def compare(binary, manifest, *args):
    outputs = []
    for cmd in ([sys.executable, ORACLE], [binary]):
        result = subprocess.run([*cmd, manifest, *args], capture_output=True, timeout=10)
        outputs.append((result.returncode, json.loads(result.stdout)))
    assert outputs[0] == outputs[1], outputs
    return outputs[1][1]


def main(binary):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        manifest = root / "AndroidManifest.xml"
        snapshot = root / "observed"
        inputs = [
            MANIFEST, "<manifest/>", MANIFEST.replace('="Colors"', '=""'),
            MANIFEST.replace('="@xml/test"', '=""'),
            MANIFEST.replace("false", "true"), MANIFEST.replace("false", "fals&#x65;"),
            f'<!DOCTYPE manifest>{MANIFEST}', f'<!DOCtype manifest>{MANIFEST}',
            f'<wrapper>{MANIFEST}</wrapper>', f"{MANIFEST}<manifest/>",
            MANIFEST.replace("package=", 'xmlns="urn:wrong" package='),
            MANIFEST.replace("<overlay ", '<overlay xmlns="urn:ignore" '),
            MANIFEST.replace("<application ", '<application xmlns="urn:wrong" '),
            MANIFEST.replace("<application", "<overlay/><application"),
            MANIFEST.replace("<application", '<application a:hasCode="false"/><application'),
            MANIFEST.replace(PACKAGE, "dev..broken"),
            MANIFEST.replace(PACKAGE, "dev.é"),
            MANIFEST.replace(TARGET, "@string/target"),
            MANIFEST.replace("Colors", "A &amp; B"), MANIFEST.replace("Colors", "A &custom; B"),
            '\ufeff' + MANIFEST, MANIFEST[:-4], "x" * (1024 * 1024 + 1),
        ]
        count = 0
        for text in inputs:
            manifest.write_text(text, encoding="utf-8")
            compare(binary, manifest)
            compare(binary, manifest, "--include-packages")
            count += 2
        manifest.write_bytes(b"<manifest>\xff</manifest>")
        compare(binary, manifest)
        count += 1
        manifest.write_text(MANIFEST, encoding="utf-8")
        variants = [
            "", "Local unrecognized listing", f"[X] {PACKAGE}",
            f"{TARGET}\n[X] {PACKAGE}", f"{TARGET}\n[ ] {PACKAGE}",
            f"{TARGET}\u2028[x]\t{PACKAGE}", f"{TARGET}\n--- {PACKAGE}",
            f"{TARGET}\n[X] app.other", f"dev.other\n[X] {PACKAGE}",
            f"{TARGET}\n[X] {PACKAGE}\n[ ] {PACKAGE}",
            f"{TARGET}\n[X] {PACKAGE}\ninvalid extra row",
            f"{TARGET}\n[X] {PACKAGE}\n[X] {PACKAGE}",
            f"{TARGET}\n[X]{PACKAGE}", f"{TARGET}\n[X] {PACKAGE} extra",
            "x" * (1024 * 1024 + 1),
        ]
        for text in variants:
            snapshot.write_text(text, encoding="utf-8")
            report = compare(binary, manifest, "--observed", snapshot, "--expect", "enabled")
            assert PACKAGE not in repr(report) and TARGET not in repr(report), report
            count += 1
        for args in ((), (manifest, "--expect", "enabled"), (manifest, "--extra")):
            result = subprocess.run([binary, *args], capture_output=True, timeout=10)
            assert result.returncode == 2 and not result.stdout, result
        print(f"{count} report fixtures matched Python; invalid arguments returned 2")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
