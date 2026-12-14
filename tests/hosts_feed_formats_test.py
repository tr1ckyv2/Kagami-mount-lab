"""Check mixed feed formats through the download, cache and merge entry points."""
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest


class FeedFormatsTest(unittest.TestCase):
    def test_rpz_and_cosmetic_rules(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            helper = root / "hosts-feeds.sh"
            source = Path(__file__).resolve().parents[1] / "module" / helper.name
            helper.write_text(source.read_text().replace("/data/adb/kagami_mount_lab", directory))
            (root / "hosts-sources.txt").write_text("https://test.example/list\n")
            curl = root / "curl"
            curl.write_text("""#!/bin/sh
if [ "${CURL_ERROR:-0}" != 0 ]; then exit "$CURL_ERROR"; fi
while [ "$#" -gt 0 ]; do
    case "$1" in
        -H) conditional=$2; shift ;;
        -D) headers=$2; shift ;;
        -o) body=$2; shift ;;
    esac
    shift
done
if [ "${FEED_304:-0}" = 1 ] && [ "$conditional" = 'If-None-Match: "fixture"' ]; then
    printf 'HTTP/1.1 304 Not Modified\\r\\n\\r\\n' > "$headers"
    printf '304:0'
    exit 0
fi
printf 'HTTP/1.1 200 OK\\r\\nETag: "fixture"\\r\\n\\r\\n' > "$headers"
cp "$FEED" "$body" || exit 1
printf '200:0'
""")
            curl.chmod(0o700)
            feed = root / "input"
            env = dict(os.environ, PATH=f"{root}:{os.environ['PATH']}", FEED=str(feed))

            def run(action, *args, check=True):
                return subprocess.run(["sh", helper, action, *args], env=env, capture_output=True,
                                      text=True, check=check)

            feed.write_text("Ad.Example. 60 IN CNAME .\ntracker.example cname .\n"
                            "0.0.0.0 a.example b.example # aliases\nnews.example##.banner\n"
                            "news.example#@#.banner\n*.wild.example CNAME .\n"
                            "redirect.example CNAME service.example.\n")
            self.assertEqual(run("status", "health-v1").stdout.splitlines()[-1],
                             "0 unknown https://test.example/list")
            run("refresh")
            stamp, url = run("status").stdout.splitlines()[-1].split()
            self.assertEqual(url, "https://test.example/list")
            self.assertGreater(int(stamp), 0)
            self.assertEqual(run("status", "health-v1").stdout.splitlines()[-1],
                             f"{stamp} updated {url}")
            env["FEED_304"] = "1"
            run("refresh")
            self.assertEqual(run("status", "health-v1").stdout.splitlines()[-1],
                             f"{stamp} unchanged {url}")
            env.pop("FEED_304")
            expected = {f"0.0.0.0 {name}.example" for name in ("ad", "tracker", "a", "b")}
            self.assertEqual(set(run("append").stdout.splitlines()), expected)
            feed.write_text("news.example##.banner\n")
            self.assertNotEqual(run("refresh", check=False).returncode, 0)
            self.assertEqual(set(run("append").stdout.splitlines()), expected)
            self.assertEqual(run("status", "health-v1").stdout.splitlines()[-1],
                             f"{stamp} failed {url}")
            self.assertEqual(run("status", "health-v2").stdout.splitlines()[-1],
                             f"{stamp} failed invalid {url}")
            (root / "hosts-sources.txt").write_text(f"{url}\nhttps://other.example/list\n")
            last = (root / "hosts.attempt").stat().st_mtime_ns
            for code, reason in [(28, "timeout"), (6, "network"), (22, "http"), (23, "disk"), (63, "invalid")]:
                env["CURL_ERROR"] = str(code)
                self.assertNotEqual(run("retry", url, check=False).returncode, 0)
                self.assertEqual(run("status", "health-v2").stdout.splitlines()[-2:],
                                 [f"{stamp} failed {reason} {url}",
                                  "0 unknown unknown https://other.example/list"])
                self.assertEqual(set(run("append").stdout.splitlines()), expected)
            env.pop("CURL_ERROR")
            self.assertEqual((root / "hosts.attempt").stat().st_mtime_ns, last)
            self.assertEqual(run("retry", "https://not-configured.example/list", check=False).returncode, 2)
            feed.write_text("retry.example\n")
            run("retry", url)
            self.assertEqual(run("retry", url, check=False).returncode, 2)
            self.assertEqual(run("status", "health-v2").stdout.splitlines()[-1],
                             "0 unknown unknown https://other.example/list")
            feed.write_text("news.example##.banner\n")
            (root / "hosts-sources.txt").write_text("https://empty.example/list\n")
            self.assertNotEqual(run("refresh", check=False).returncode, 0)
            self.assertEqual(run("status", "health-v1").stdout.splitlines()[-1],
                             "0 failed https://empty.example/list")


    def test_atomic_generation_and_identical_200(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            helper = root / "hosts-feeds.sh"
            source = Path(__file__).resolve().parents[1] / "module" / helper.name
            helper.write_text(source.read_text().replace("/data/adb/kagami_mount_lab", directory))
            (root / "hosts-sources.txt").write_text("https://a.example/list\nhttps://b.example/list\n")
            curl = root / "curl"
            curl.write_text("""#!/bin/sh
while [ "$#" -gt 0 ]; do
    case "$1" in
        -D) headers=$2; shift ;;
        -o) body=$2; shift ;;
        https://*) url=$1 ;;
    esac
    shift
done
case "$url" in
    https://a.*) src=a ;;
    *) src=b
       if [ -f "$ROOT/pause" ]; then
           : > "$ROOT/paused"
           while [ -f "$ROOT/pause" ]; do sleep 0.01; done
       fi ;;
esac
printf '%s\n' "$src" >> "$ROOT/curl.log"
printf 'HTTP/1.1 200 OK\r\nETag: "%s"\r\n\r\n' "$(cat "$ROOT/etag")" > "$headers"
cp "$ROOT/$src" "$body" || exit 23
printf '200:0'
""")
            curl.chmod(0o700)
            env = dict(os.environ, PATH=f"{root}:{os.environ['PATH']}", ROOT=directory)

            def cmd(action, *args, check=True):
                return subprocess.run(["sh", helper, action, *args], env=env, text=True,
                                      capture_output=True, check=check, timeout=5)

            (root / "a").write_text("a.example\nc.example\n")
            (root / "b").write_text("b.example\n")
            (root / "etag").write_text("first")
            cmd("refresh")
            cache = root / "hosts-cache"
            generation = (cache / "current").read_text().strip()
            old_files = {f.name: f.stat().st_ino for f in (cache / generation).iterdir()
                         if len(f.name) == 64}
            # Same normalized data, reordered and duplicated, must keep inode.
            (cache / ".gen.Orphan").mkdir()
            (cache / ".gen.external_data").mkdir()
            (root / "a").write_text("c.example\na.example\na.example\n")
            (root / "etag").write_text("second")
            cmd("refresh")
            generation = (cache / "current").read_text().strip()
            new_files = {f.name: f.stat().st_ino for f in (cache / generation).iterdir()
                         if len(f.name) == 64}
            self.assertEqual(old_files, new_files)
            self.assertEqual(cmd("status", "health-v2").stdout.count("unchanged"), 2)
            for line in cmd("status", "health-v3").stdout.splitlines()[2:]:
                changed_at, checked_at, succeeded_at, outcome, reason, _ = line.split()
                self.assertGreater(int(changed_at), 0)
                self.assertGreaterEqual(int(checked_at), int(changed_at))
                self.assertEqual(checked_at, succeeded_at)
                self.assertEqual((outcome, reason), ("unchanged", "unknown"))
            self.assertEqual(set(cache.glob(".gen.*")), {
                cache / generation, cache / ".gen.external_data",
            })

            old_output = cmd("append").stdout
            (root / "a").write_text("changed-a.example\n")
            (root / "b").write_text("changed-b.example\n")
            (root / "pause").touch()
            with subprocess.Popen(["sh", helper, "refresh"], env=env, text=True,
                                  stderr=subprocess.PIPE) as refresh:
                try:
                    deadline = time.monotonic() + 3
                    while not (root / "paused").exists() and time.monotonic() < deadline:
                        time.sleep(0.01)
                    self.assertTrue((root / "paused").exists())
                    self.assertEqual(cmd("append").stdout, old_output)
                    calls = (root / "curl.log").read_text()
                    self.assertEqual(cmd("refresh", check=False).returncode, 75)
                    self.assertEqual((root / "curl.log").read_text(), calls)
                finally:
                    (root / "pause").unlink()
                _, error = refresh.communicate(timeout=5)
                self.assertEqual(refresh.returncode, 0, error)
            self.assertEqual(cmd("append").stdout,
                             "0.0.0.0 changed-a.example\n0.0.0.0 changed-b.example\n")


if __name__ == "__main__":
    unittest.main()
