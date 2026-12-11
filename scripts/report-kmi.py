"""Report release-module imports against GKI symbol lists without loading code."""
import shutil
import subprocess
import sys
from pathlib import Path


def report(kernel, module):
    root = Path(kernel).resolve()
    lists = sorted((root / "android").glob("abi_gki_aarch64*"))
    lists += sorted((root / "gki/aarch64/symbols").glob("*"))
    exports = set()
    for path in lists:
        if path.is_file() and not path.suffix:
            for line in path.read_text(errors="replace").splitlines():
                name = line.strip()
                if name.isidentifier():
                    exports.add(name)
    tool = shutil.which("llvm-nm") or shutil.which("nm")
    print("### Android 14 / 6.1 GKI import comparison")
    if not exports or not tool:
        print("Unmeasured: Reference symbol lists or nm unavailable.")
        return
    result = subprocess.run([tool, "-u", module], capture_output=True, text=True)
    if result.returncode:
        print("Unmeasured: symbol table could not be read.")
        return
    if not result.stdout.strip():
        print("Unmeasured: no imports reported by nm.")
        return
    imports = {line.split()[-1] for line in result.stdout.splitlines() if line.strip()}
    missing = sorted(imports - exports)
    print(f"{len(imports)} imports, {len(missing)} outside the supplied GKI lists.")
    for name in missing:
        print(f"- `{name}`")


if __name__ == "__main__":
    report(*sys.argv[1:])
