"""Exercise removal only inside a disposable mock Android filesystem."""
from pathlib import Path
import subprocess
import tempfile
import os

module = Path(__file__).resolve().parents[1] / "module"
with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    data = root / "kagami_mount_lab"
    link = root / "ap/bin/kagami_mount_lab"
    link.parent.mkdir(parents=True)
    mounts = root / "mountinfo"
    for name in ("uninstall.sh", "dns.sh"):
        source = (module / name).read_text().replace("/data/adb", directory)
        source = source.replace("/proc/self/mountinfo", str(mounts))
        source = source.replace('= 0 ] &&', f'= {os.getuid()} ] &&') if name == "uninstall.sh" else source
        (root / name).write_text(source)
    def run():
        return subprocess.run(["sh", root / "uninstall.sh"], env={"PATH": "/usr/bin:/bin"}).returncode
    safe = "1 2 3:4 / / rw - tmpfs tmpfs rw\n"
    mounts.write_text(safe)
    other = root / "other"
    other.mkdir()
    (other / "keep").touch()
    data.mkdir()
    (data / "hosts-cache").mkdir()
    backup = data / "config.json.checkpoint"
    saved = b'{"example":true}\n'
    backup.write_bytes(saved)
    (data / "config.json").write_text("{}")
    (data / ".temp").touch()
    (data / "external").symlink_to(other)
    link.symlink_to(root / "kagamid")
    mounts.write_text(safe + safe.replace(" / rw", f" {data}/nested rw"))
    assert run() != 0 and data.exists()
    mounts.write_text(safe)
    assert run() == 0 and not link.is_symlink()
    assert list(data.iterdir()) == [backup] and backup.read_bytes() == saved
    assert run() == 0 and backup.read_bytes() == saved
    backup.unlink()
    backup.symlink_to(other / "keep")
    assert run() == 0 and not data.exists()
    data.mkdir()
    assert run() == 0 and not data.exists()
    link.symlink_to(other)
    data.symlink_to(other)
    assert run() == run() == 0 and link.is_symlink() and (other / "keep").exists()
