"""Exercise the shipped hosts helper with temporary Android paths."""
import fcntl
import hashlib
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import unittest


class HostsTest(unittest.TestCase):
    def test_inspect_domain_only_reads_current_prepared_hosts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = Path(__file__).resolve().parents[1] / "module" / "hosts.sh"
            script = root / "hosts.sh"
            script.write_text(source.read_text().replace("/data/adb", tmp))
            run_dir = root / "kagami_mount_lab" / "run"
            run_dir.mkdir(parents=True)
            boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
            marker = run_dir / "hosts-ready"
            full = run_dir / "hosts.full"
            payload = (
                "0.0.0.0 block.example Suffix.Example. # ignored.example\n"
                "192.0.2.20 redirect.example mixed.example\n"
                "::1 mixed.example\n"
            )
            full.write_text(payload, encoding="utf-8")
            shell = os.environ.get("KAGAMI_TEST_ANDROID_SHELL", "sh")

            def check(domain):
                return subprocess.run([shell, script, "inspect-domain", domain],
                                      capture_output=True, text=True)

            self.assertEqual(check("block.example").stdout, "not_ready\n")
            marker.write_text("old-boot kasumi\n")
            self.assertEqual(check("block.example").stdout, "not_ready\n")
            marker.write_text(f"{boot} kasumi\n")
            self.assertEqual(check("SUFFIX.EXAMPLE.").stdout, "blocked\n0.0.0.0\n")
            self.assertEqual(check("sub.block.example").stdout, "not_listed\n")
            self.assertEqual(check("ignored.example").stdout, "not_listed\n")
            self.assertEqual(check("redirect.example").stdout, "redirected\n192.0.2.20\n")
            self.assertEqual(check("mixed.example").stdout, "mixed\n192.0.2.20\n::1\n")
            self.assertNotEqual(check("https://block.example/").returncode, 0)
            self.assertNotEqual(check("a..example").returncode, 0)
            self.assertEqual(full.read_text(), payload)
            self.assertEqual(subprocess.check_output(
                [shell, script, "inspect-domain-why", "block.example"], text=True), "unverified\n")
            self.assertFalse((run_dir / "hosts.live.lock").exists())

    def test_boot_settings_and_conflicts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = Path(__file__).resolve().parents[1] / "module" / "hosts.sh"
            (root / "hosts-feeds.sh").write_text((source.parent / "hosts-feeds.sh").read_text().replace("/data/adb", tmp))
            (root / "hosts-sources.txt").write_text("")
            script = root / "hosts.sh"
            script.write_text(source.read_text().replace("/data/adb", tmp)
                              .replace("/system/etc/hosts\n", str(root / "stock") + "\n", 1)
                              .replace("/proc/1/root/system/etc/hosts", str(root / "visible")))
            backend = root / "backend"
            daemon = root / "kagamid"
            daemon.write_text(f'#!/bin/sh\n[ "$*" = "api hosts-mount" ] && cat "{backend}"\n')
            daemon.chmod(0o700)
            (root / "stock").write_text("127.0.0.1 localhost\n")
            modules = root / "modules"
            modules.mkdir()
            bin_dir = root / "bin"
            bin_dir.mkdir()
            # Model the portable Android invocation: the lock must be open on
            # stdin, not on a non-standard fd inherited across exec.
            flock = bin_dir / "flock"
            flock_path = shutil.which("flock")
            self.assertIsNotNone(flock_path)
            real_flock = shlex.quote(flock_path)
            flock.write_text(
                '#!/bin/sh\n'
                'case "$(readlink /proc/$$/fd/0)" in\n'
                '  */hosts.live.lock) [ "$*" = "-x -n 0" ] || exit 9 ;;\n'
                '  */snapshot.lock) [ "$*" = "-s -n 0" ] || exit 9 ;;\n'
                '  *) exit 9 ;;\n'
                'esac\n'
                f'exec {real_flock} "$@"\n'
            )
            flock.chmod(0o700)
            env = dict(os.environ, PATH=f"{bin_dir}:{os.environ['PATH']}")
            shell = os.environ.get("KAGAMI_TEST_ANDROID_SHELL", "sh")

            def run(*args, ok=True):
                proc = subprocess.run([shell, script, *args], env=env, capture_output=True, text=True)
                self.assertEqual(proc.returncode == 0, ok, proc.stderr)
                return proc.stdout

            self.assertEqual(run("read"), "provider=\noff\n")
            state = root / "kagami_mount_lab/run"
            for mode in ("kasumi", "overlay", "magic"):
                run("save", mode, "Ads.example\n192.0.2.1 local.example")
                run("prepare")
                self.assertEqual((state / "hosts-ready").read_text().split()[1], mode)
                self.assertEqual((state / "hosts-payload/system/etc/hosts").read_text(),
                                 "127.0.0.1 localhost\n\n0.0.0.0 ads.example\n192.0.2.1 local.example\n")
                visible = root / "visible"
                payload = state / "hosts-payload/system/etc/hosts"
                expected = payload.read_bytes()
                backend.write_text("not_mounted")
                self.assertEqual(run("status").strip(), f"not_mounted {mode} -")
                run("unload", ok=False)
                active_backend = mode
                backend.write_text(active_backend)
                if mode == "magic":
                    visible.hardlink_to(payload)
                elif mode == "overlay":
                    visible.write_bytes(expected)
                    self.assertEqual(run("status").strip(), "loaded overlay overlay")
                    run("unload", ok=False)
                    visible.unlink()
                    continue
                else:
                    # A privileged/root view can see stock even while the
                    # runtime record confirms the Kasumi mapping is active.
                    visible.write_bytes((root / "stock").read_bytes())
                self.assertEqual(run("status").strip(), f"loaded {mode} {active_backend}")
                for action in ("unload", "unload", "load", "load"):
                    run(action)
                    self.assertEqual(payload.read_bytes(), expected if action == "load"
                                     else (root / "stock").read_bytes())
                partial = (root / "stock").stat().st_size + 6
                payload.write_bytes(expected[:partial])
                self.assertEqual(run("status").strip(), f"interrupted {mode} {active_backend}")
                run("load")
                self.assertEqual(payload.read_bytes(), expected)
                if mode == "kasumi":
                    backend.write_text("unverified")
                    run("unload", ok=False)
                    self.assertEqual(payload.read_bytes(), expected)
                    self.assertEqual(visible.read_bytes(), (root / "stock").read_bytes())
                else:
                    visible.unlink()
                    visible.write_bytes(expected)
                    run("unload", ok=False)
                    self.assertEqual(payload.read_bytes(), expected)
                visible.unlink()
            def feeds(*args):
                return subprocess.check_output(["sh", root / "hosts-feeds.sh", *args], text=True)

            feeds("allow", "ads.example")
            feeds("deny", "ads.example\ntracker.example")
            feeds("schedule", "12")
            run("prepare")
            generated = (state / "hosts-payload/system/etc/hosts").read_text()
            self.assertNotIn("ads.example", generated)
            self.assertIn("0.0.0.0 tracker.example", generated)
            self.assertIn("192.0.2.1 local.example", generated)
            self.assertEqual(feeds("status").splitlines(), ["1", "12"])
            cache = state.parent / "hosts-cache"
            cache.mkdir()
            urls = ["https://a.example/list", "https://b.example/list"]
            (root / "hosts-sources.txt").write_text("\n".join(urls) + "\n")
            for url in urls:
                (cache / hashlib.sha256(url.encode()).hexdigest()).write_text(
                    "0.0.0.0 ads.example\n0.0.0.0 tracker.example\n"
                    "0.0.0.0 local.example\n0.0.0.0 feed.example\n")
            run("prepare")
            expected = payload.read_bytes()
            self.assertEqual(expected.count(b"0.0.0.0 feed.example\n"), 1)
            self.assertEqual(expected.count(b"0.0.0.0 tracker.example\n"), 1)
            self.assertNotIn(b"0.0.0.0 local.example\n", expected)
            self.assertNotIn(b"ads.example", expected)
            self.assertEqual(feeds("status").splitlines()[:2], ["2", "12"])
            why = run("inspect-domain-why", "FEED.example.")
            self.assertEqual(why, "reason feed\nfeed 1 a.example\nfeed 2 b.example\n")
            self.assertTrue(run("inspect-domain-why", "ads.example").startswith("reason allow\n"))
            self.assertTrue(run("inspect-domain-why", "tracker.example").startswith("reason deny\n"))
            self.assertTrue(run("inspect-domain-why", "local.example").startswith("reason manual\n"))
            feeds("allow", "")
            self.assertTrue(run("inspect-domain-why", "ads.example").startswith("reason allow\n"))
            self.assertEqual(len(list(state.glob(".hosts-evidence.*"))), 1)

            feed_script = root / "hosts-feeds.sh"
            original_feed = feed_script.read_text()
            feed_script.write_text("echo '0.0.0.0 partial.example'; exit 4\n")
            run("prepare", ok=False)
            self.assertEqual(payload.read_bytes(), expected)
            self.assertFalse((state / "hosts-ready").exists())
            self.assertEqual(list(state.glob(".rows.*")), [])
            feed_script.write_text(original_feed)
            before = run("read")
            run("save", "overlay", "bad;command", ok=False)
            self.assertEqual(before, run("read"))
            for path in (modules / "bindhosts", root / "modules_update/test/system/etc"):
                path.mkdir(parents=True)
                if path.name == "etc":
                    (path / "hosts").touch()
                run("save", "magic", "ads.example", ok=False)
                run("prepare", ok=False)
                self.assertFalse((state / "hosts-ready").exists())
                if path.name == "bindhosts":
                    path.rmdir()
            active_provider = modules / "bindhosts"
            active_provider.mkdir()
            (active_provider / "disable").touch()
            self.assertIn("bindhosts installed inactive", run("providers").splitlines())
            self.assertIn("test staged staged", run("providers").splitlines())
            shutil.rmtree(root / "modules_update")
            self.assertIn("provider=\n", run("read"))
            run("save", "magic", "ads.example")
            run("prepare")
            external = active_provider / "system/etc/hosts"
            external.parent.mkdir(parents=True)
            external.write_text("0.0.0.0 external.example\n")
            visible.hardlink_to(external)
            self.assertIn("bindhosts installed observed", run("providers").splitlines())
            self.assertTrue(run("status").startswith("conflict "))
            visible.unlink()
            with (state / "hosts.live.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                self.assertEqual(run("status"), "busy magic -\n")
            run("save", "off", "")
            self.assertIn("off", run("read"))


if __name__ == "__main__":
    unittest.main()
