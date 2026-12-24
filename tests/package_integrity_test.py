#!/usr/bin/env python3
import importlib.util
import stat
import subprocess
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "package_check", Path(__file__).resolve().parents[1] / "scripts/check-package.py")
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)


class PackageIntegrityTest(unittest.TestCase):
    def test_license_staging(self):
        script = Path(__file__).resolve().parents[1] / "cmake/StagePackageLicenses.cmake"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "source with spaces"
            assets = root / "webui/assets"
            assets.mkdir(parents=True)
            loader = root / "third_party/lkmloader"
            loader.mkdir(parents=True)
            (root / "LICENSE").write_bytes(b"Kagami license\n")
            (loader / "LICENSE").write_bytes(b"loader license\n")
            for name in ("webui", "preact", "htm", "lucide"):
                (assets / f"LICENSE.{name}").write_text(f"{name} license\n")

            def stage(package, flag):
                return subprocess.run(["cmake", f"-DSOURCE_ROOT={root}",
                                       f"-DPACKAGE_ROOT={package}", f"-DINCLUDE_WEBUI={flag}",
                                       "-P", str(script)], capture_output=True, check=False)

            package = Path(directory) / "package with spaces"
            result = stage(package, "ON")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual({p.relative_to(package).as_posix() for p in package.rglob("*") if p.is_file()},
                             check.LICENSE_FILES)
            self.assertEqual((package / "LICENSE").read_bytes(), (root / "LICENSE").read_bytes())
            self.assertEqual((package / "licenses/lkmloader-MIT.txt").read_bytes(),
                             (loader / "LICENSE").read_bytes())
            for source in assets.iterdir():
                self.assertEqual((package / "licenses/webui" / source.name).read_bytes(),
                                 source.read_bytes())
            archive_path = Path(directory) / "license-fixture.zip"
            subprocess.run(["cmake", "-E", "tar", "cf", str(archive_path), "--format=zip", "."],
                           cwd=package, check=True)
            with zipfile.ZipFile(archive_path) as archive:
                contents = {name.removeprefix("./"): name for name in archive.namelist()}
                for path in check.LICENSE_FILES:
                    self.assertEqual(archive.read(contents[path]), (package / path).read_bytes())
            (assets / "LICENSE.webui").write_bytes(b"")
            self.assertNotEqual(stage(package, "ON").returncode, 0)
            (assets / "LICENSE.webui").unlink()
            self.assertNotEqual(stage(package, "ON").returncode, 0)
            no_ui = Path(directory) / "no_webui"
            self.assertEqual(stage(no_ui, "OFF").returncode, 0)
            self.assertFalse((no_ui / "licenses/webui").exists())

    def test_cases(self):
        elf = bytearray(64)
        elf[:7] = b"\x7fELF\x02\x01\x01"
        elf[16:20] = b"\x03\x00\xb7\x00"
        elf[52:54] = b"\x40\x00"
        files = {name: b"fixture" for name in check.REQUIRED}
        files["module.prop"] = b"id=kagami_mount_lab\nname=Test\nversion=1\nversionCode=1\nauthor=Test\n"
        files.update({"lkmloader": elf, "kagamid-arm64-v8a": elf})
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.zip"

            def write(entries, extra=None):
                with zipfile.ZipFile(path, "w") as archive:
                    for name, content in entries.items():
                        archive.writestr(name, content)
                    if extra:
                        archive.writestr(*extra)

            write(files)
            check.validate(path)
            check.validate(path, no_lkm=True)
            write({**files, "kasumi/README.md": b"readme"})
            check.validate(path, no_lkm=True)
            for asset in ("kasumi/android14-6.1_arm64_kasumi_next_lkm.ko", "kasumi/extra.txt", "extra.ko"):
                with self.subTest(asset=asset):
                    write({**files, "kasumi/README.md": b"readme", asset: b"fixture"})
                    with self.assertRaisesRegex(ValueError, "unexpected LKM assets"):
                        check.validate(path, no_lkm=True)
            write({**files, "extra.apk": b"fixture"})
            with self.assertRaisesRegex(ValueError, "unexpected APK"):
                check.validate(path)
            write({name: value for name, value in files.items() if name != check.VIEWER_APK})
            with self.assertRaisesRegex(ValueError, "missing package files"):
                check.validate(path)
            for name in sorted(check.LICENSE_FILES):
                with self.subTest(license=name):
                    write({key: value for key, value in files.items() if key != name})
                    with self.assertRaisesRegex(ValueError, "missing package files"):
                        check.validate(path)
                    write({**files, name: b""})
                    with self.assertRaisesRegex(ValueError, "empty required package file"):
                        check.validate(path)
            with self.assertRaises(ValueError):
                check.validate(path, release=True)
            release = {**files, "kasumi/KASUMI-NOTICE": b"notice", "kasumi/KASUMI-LICENSE-GPL-2.0": b"license"}
            for kmi in check.KMIS:
                release[f"kasumi/{kmi}_arm64_kasumi_next_lkm.ko"] = b"fixture"
                release[f"kasumi/{kmi}.revision"] = b"a" * 40
            write(release)
            check.validate(path, release=True)
            for missing in ("dns.sh", "kasumi/KASUMI-NOTICE", "kasumi/android14-6.1_arm64_kasumi_next_lkm.ko"):
                write({name: data for name, data in release.items() if name != missing})
                with self.assertRaises(ValueError):
                    check.validate(path, release=True)
            write({**files, "module.prop": files["module.prop"].replace(b"kagami_mount_lab", b"kagami")})
            with self.assertRaises(ValueError):
                check.validate(path)
            write({"./" + name: value for name, value in files.items()})
            check.validate(path)
            write({("kagamid" if name == "kagamid-arm64-v8a" else name): value for name, value in files.items()})
            check.validate(path)
            write({**files, "kagamid": elf, "kagamid-arm64-v8a": b"bad"})
            with self.assertRaises(ValueError):
                check.validate(path)
            for name, content in (("../bad", b"x"), ("/bad", b"x"), ("kagamid-arm64-v8a", b"bad")):
                with self.subTest(name=name):
                    write({**files, name: content})
                    with self.assertRaises(ValueError):
                        check.validate(path)
            write({name: value for name, value in files.items() if name != "module.prop"})
            with self.assertRaises(ValueError):
                check.validate(path)
            link = zipfile.ZipInfo("link")
            link.create_system = 3
            link.external_attr = (stat.S_IFLNK | 0o777) << 16
            write(files, (link, b"elsewhere"))
            with self.assertRaises(ValueError):
                check.validate(path)
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", UserWarning)
                write(files, ("module.prop", b"duplicate"))
            with self.assertRaises(ValueError):
                check.validate(path)


if __name__ == "__main__":
    unittest.main()
