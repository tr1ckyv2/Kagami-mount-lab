"""Check mixed feed formats through the download, cache and merge entry points."""
import os
from pathlib import Path
import subprocess
import tempfile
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
            (root / "hosts-sources.txt").write_text("https://empty.example/list\n")
            self.assertNotEqual(run("refresh", check=False).returncode, 0)
            self.assertEqual(run("status", "health-v1").stdout.splitlines()[-1],
                             "0 failed https://empty.example/list")


if __name__ == "__main__":
    unittest.main()
