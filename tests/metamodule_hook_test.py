"""Check the sourced installer contract with synthetic manager capabilities."""
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
HOOK = str(ROOT / "module" / "metainstall.sh")
def invoke(capability, status):
    harness = """ui_print() { printf '%s\\n' "$1"; }
install_module() { printf 'install-module\\n'; return "$result"; }
result=$2
case "$3" in unknown) unset KSU_HAS_HOT_INSTALL ;; *) export KSU_HAS_HOT_INSTALL="$3" ;; esac
. "$1"
"""
    return subprocess.run(["sh", "-c", harness, "fixture", HOOK, str(status), capability],
                          capture_output=True, text=True, timeout=5)

for capability in ("unknown", "true", "false"):
    success = invoke(capability, 0)
    assert success.returncode == 0 and success.stdout.count("install-module") == 1
    assert "Manager installation step complete" in success.stdout
    failed = invoke(capability, 6)
    assert failed.returncode == 6 and failed.stdout.count("install-module") == 1
    assert "did not complete" in failed.stdout and "installation step complete" not in failed.stdout
print("PASS: one Manager invocation and accurate outcomes across fixture capabilities")
