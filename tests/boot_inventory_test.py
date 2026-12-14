"""Exercise the Android command with isolated paths and synthetic boot IDs."""
import json
from pathlib import Path
import shlex
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def main():
    with tempfile.TemporaryDirectory() as directory:
        base = Path(directory)
        (base / "state").mkdir()
        (base / "modules").mkdir()
        script = base / "boot-history.sh"
        data = (ROOT / "module/boot-history.sh").read_text()
        for key, path in {"base": "state", "modules": "modules", "bootfile": "boot"}.items():
            data = "\n".join(
                key + "=" + shlex.quote(str(base / path)) if line.startswith(key + "=") else line
                for line in data.split("\n")
            )
        script.write_text(data)

        def boot(n):
            (base / "boot").write_text(f"00000000-0000-0000-0000-{n:012x}\n")

        def run(operation, check=True):
            return subprocess.run(["sh", str(script), operation], text=True, capture_output=True,
                                  check=check, timeout=5)

        def module(name, version):
            path = base / "modules" / name
            path.mkdir(exist_ok=True)
            (path / "module.prop").write_text(f"id={name}\nversionCode={version}\n")
            return path

        boot(1)
        before = module("same", 1)
        module("gone", 2)
        assert json.loads(run("compare").stdout)["status"] == "no_baseline"
        run("capture")
        assert json.loads(run("compare").stdout)["status"] == "no_baseline"
        boot(2)
        (before / "disable").touch()
        (base / "modules/gone/module.prop").unlink()
        module("added", 3)
        want = {"schema": 1, "status": "observed", "added": 1, "changed": 1, "removed": 1}
        assert json.loads(run("compare").stdout) == want
        run("capture")
        run("capture")
        assert json.loads(run("compare").stdout) == want
        boot(3)
        assert json.loads(run("compare").stdout)["changed"] == 0
        record = base / "state/boot-inventory.v1"
        record.write_text(record.read_text().replace("same 1 disabled", "same invalid disabled"))
        assert run("compare", False).returncode
        assert run("compare", False).stdout == ""
        print("PASS: baseline capture, staged lifecycle markers, same boot, rollover and malformed records")


if __name__ == "__main__":
    main()
