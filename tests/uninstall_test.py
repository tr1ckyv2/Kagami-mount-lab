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
    bin_dir = root / "bin"
    bin_dir.mkdir()
    settings = bin_dir / "settings"
    settings.write_text("#!/bin/sh\nexit 1\n")
    settings.chmod(0o700)

    def run():
        return subprocess.run(["sh", root / "uninstall.sh"], env={"PATH": f"{bin_dir}:/usr/bin:/bin"}).returncode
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
    target = root / "modules/kagami_mount_lab/kagamid"
    link.symlink_to(target)
    mounts.write_text(safe + safe.replace(" / rw", f" {data}/nested rw"))
    assert run() != 0 and data.exists()
    mounts.write_text(safe)
    assert run() == 0 and not link.is_symlink()
    assert not data.exists() and (other / "keep").exists()
    assert run() == 0 and not data.exists()

    data.mkdir()
    backup.symlink_to(other / "keep")
    assert run() == 0 and not data.exists() and (other / "keep").exists()

    # A failed legacy settings restore must not delete the recovery snapshot.
    data.mkdir()
    backup.write_bytes(saved)
    previous = data / "dns.private-before"
    previous.write_text("hostname")
    link.symlink_to(target)
    assert run() != 0 and link.is_symlink()
    assert previous.read_text() == "hostname" and backup.read_bytes() == saved
    previous.unlink()
    assert run() == 0 and not data.exists() and not link.is_symlink()

    # Don't use an AP parent symlink to remove another directory's entries.
    external_bin = other / "bin"
    external_bin.mkdir()
    foreign = external_bin / link.name
    foreign.symlink_to(target)
    link.parent.rmdir()
    link.parent.symlink_to(external_bin, target_is_directory=True)
    assert run() == 0 and foreign.is_symlink()
    link.parent.unlink()
    link.parent.mkdir()
    link.symlink_to(other)
    data.symlink_to(other)
    assert run() == run() == 0 and link.is_symlink() and (other / "keep").exists()
