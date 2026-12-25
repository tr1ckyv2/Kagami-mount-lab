"""Check module initialization and late-load mount requests with a fake controller."""

import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile


CONTROLLER = r"""#!/usr/bin/env python3
import json
import os
from pathlib import Path
import sys

args = sys.argv[1:]
with open(os.environ["KAGAMI_TEST_CALLS"], "a", encoding="utf-8") as output:
    output.write(json.dumps([args, os.environ.get("KAGAMI_ALLOW_DAEMON_START")]) + "\n")
if args[0] == "prepare":
    sys.exit(int(os.environ.get("KAGAMI_TEST_PREPARE_EXIT", "0")))
if args[:2] == ["config", "gen"]:
    Path(args[3]).write_text("default config\n", encoding="utf-8")
"""


def check_hosts_normalization(source, root):
    module = root / "module"
    toolbin = root / "bin"
    module.mkdir(parents=True)
    toolbin.mkdir()
    # Git for Windows has no flock; the fixture runs refreshes one at a time.
    if shutil.which("flock") is None:
        flock = toolbin / "flock"
        flock.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        flock.chmod(0o755)
    script = (source / "hosts-feeds.sh").read_text(encoding="utf-8")
    script = script.replace("base=/data/adb/kagami_mount_lab",
                            "base=" + shlex.quote((root / "state").as_posix()))
    if os.name == "nt":
        # The Windows shell rejects file-size limits.
        script = script.replace("ulimit -f 16384 || exit 1", "true")
        script = script.replace("ulimit -f 131072 && ", "")
        script = script.replace("ulimit -f 65536; ", "")
    script_path = module / "hosts-feeds.sh"
    script_path.write_text(script, encoding="utf-8")
    (module / "hosts-sources.txt").write_text("https://fixture.example/list\n", encoding="utf-8")
    data = root / "fixture"
    data.write_bytes(
        b"# Comment\r\n0.0.0.0 Ads.Example tracker.example # comment\r\n"
        b"plain.example\n  RPZ.Example. 600 in CnAmE . # comment\r\n"
        b"another.example. CNAME .\n::1 ipv6.example\n"
        b"bad..example\nselector.example##banner\nnotrpz.example CNAME broken\n"
    )
    curl = toolbin / "curl"
    curl_body = toolbin / "curl.py"
    curl_body.write_text(
        """import os
from pathlib import Path
import sys
args = sys.argv[1:]
out = Path(args[args.index("-o") + 1])
headers = Path(args[args.index("-D") + 1])
conditional = args[args.index("-H") + 1] if "-H" in args else ""
follow = "-L" in args
with open(os.environ["KAGAMI_TEST_REQUESTS"], "a", encoding="utf-8") as log:
    print(("follow" if follow else "direct") + "|" + conditional, file=log)
scenario = os.environ.get("KAGAMI_TEST_HTTP", "initial")
def response(status, hops=0, header="", send_body=False):
    headers.write_text(f"HTTP/1.1 {status} test\\n{header}\\n\\n", encoding="utf-8")
    if send_body:
        out.write_bytes(Path(os.environ["KAGAMI_TEST_FEED"]).read_bytes())
    print(f"{status}:{hops}", end="")
if scenario == "redirect" and not follow:
    response(302)
elif scenario == "redirect":
    response(200, 1, 'ETag: "other-host"', True)
elif scenario == "not-modified" and conditional:
    response(304)
elif scenario == "last-modified":
    response(200, 0, "Last-Modified: Tue, 10 Nov 2026 12:00:00 GMT", True)
else:
    response(200, 0, 'ETag: W/"demo"', True)
""",
        encoding="utf-8",
    )
    curl.write_text(
        "#!/bin/sh\nexec " + shlex.quote(Path(sys.executable).as_posix()) + " "
        + shlex.quote(curl_body.as_posix()) + ' "$@"\n',
        encoding="utf-8",
    )
    curl.chmod(0o755)
    requests = root / "requests"
    env = dict(os.environ, PATH=str(toolbin) + os.pathsep + os.environ["PATH"],
               KAGAMI_TEST_FEED=str(data), KAGAMI_TEST_REQUESTS=str(requests))

    def refresh(scenario="initial", check=True):
        return subprocess.run(["sh", script_path.as_posix(), "refresh"],
                              env=dict(env, KAGAMI_TEST_HTTP=scenario), check=check, capture_output=True)

    def append():
        return subprocess.check_output(["sh", script_path.as_posix(), "append"], env=env, text=True)

    refresh()
    expected = ["ads.example", "another.example", "ipv6.example", "plain.example", "rpz.example", "tracker.example"]
    actual = append()
    assert actual == "".join("0.0.0.0 " + domain + "\n" for domain in expected), actual
    cache = root / "state" / "hosts-cache"
    def cached_feed():
        generation = cache / (cache / "current").read_text().strip()
        return next(path for path in generation.iterdir() if len(path.name) == 64)
    initial_mtime = cached_feed().stat().st_mtime_ns
    refresh("not-modified")
    assert requests.read_text().splitlines()[-1] == 'direct|If-None-Match: W/"demo"'
    assert cached_feed().stat().st_mtime_ns == initial_mtime and append() == actual

    refresh("last-modified")
    refresh("not-modified")
    assert requests.read_text().splitlines()[-1] == "direct|If-Modified-Since: Tue, 10 Nov 2026 12:00:00 GMT"

    refresh("redirect")
    assert requests.read_text().splitlines()[-2:] == [
        "direct|If-Modified-Since: Tue, 10 Nov 2026 12:00:00 GMT",
        "follow|",
    ]
    refresh("not-modified")
    assert requests.read_text().splitlines()[-1] == "follow|", "Redirect validator must not be retained"

    data.write_bytes(b"# Empty or invalid update\nbad..example\n")
    assert refresh(check=False).returncode == 1
    assert append() == actual


def check_diagnostic_opt_in(source, root):
    root.mkdir()
    out = root / "Downloads"
    out.mkdir()
    state = root / "state"
    marker = state / "diagnostic-logging.enabled"
    script = (source / "diagnostics.sh").read_text(encoding="utf-8")
    script = script.replace('privacy_base=/data/adb/kagami_mount_lab',
                            "privacy_base=" + shlex.quote(state.as_posix()))
    script = script.replace('dest=/sdcard/Download', "dest=" + shlex.quote(out.as_posix()))
    script = script.replace('export PATH=/system/bin:/system/xbin', '')
    script = script.replace('$(id -u)', '0')
    module = root / "module"
    module.mkdir()
    controller = module / "kagamid"
    controller.write_text(
        "#!/bin/sh\n"
        'case "$2" in\n'
        "meta) echo '{\"boot_timing_ms\":{\"apks\":0,\"hosts\":12,\"mount\":100,\"scan\":5}}' ;;\n"
        "lkm) echo '{\"loaded\":true,\"detected_kmi\":\"android16-6.12\"}' ;;\n"
        "*) echo '{}' ;;\nesac\n", encoding="utf-8")
    (module / "kagami.revision").write_text("1" * 40 + "\n")
    (module / "kasumi").mkdir()
    kasumi_revision = module / "kasumi" / "android16-6.12.revision"
    kasumi_revision.write_text("2" * 40 + "\n")
    controller.chmod(0o755)
    script = script.replace("m=/data/adb/modules/kagami_mount_lab",
                            "m=" + shlex.quote(module.as_posix()))
    fixture = root / "diagnostics.sh"
    fixture.write_text(script, encoding="utf-8")

    def run(*args):
        # Windows command lines truncate arguments at a newline; pass them in the
        # environment and source the fixture inside the same shell instead.
        if os.name == "nt" and any("\n" in arg for arg in args):
            env = dict(os.environ)
            for index, value in enumerate(args):
                env[f"KAGAMI_TEST_ARG{index}"] = value
            command = ('set -- "$KAGAMI_TEST_ARG0" "$KAGAMI_TEST_ARG1" '
                       '"$KAGAMI_TEST_ARG2" "$KAGAMI_TEST_ARG3"; . "$0"')
            return subprocess.run(["sh", "-c", command, fixture.as_posix()],
                                  env=env, text=True, capture_output=True)
        return subprocess.run(["sh", fixture.as_posix(), *args], text=True, capture_output=True)

    assert run("--logging-state").stdout.strip() == "disabled"
    assert not run().returncode == 0
    assert not state.exists() and not list(out.iterdir())
    assert run("--set-logging", "enabled").stdout.strip() == "enabled"
    assert marker.is_file()
    assert run("--logging-state").stdout.strip() == "enabled"
    safe = "KDIAG1|connected|loaded|compatible|current|none|true|20|20|true|false|true|android16-6.12|unknown|2026-12-14T18:42:08.000Z|2026-12-14T18:42:08.000Z|38|0|0|0|0"
    report = run("", "", "", safe)
    assert report.returncode == 0, report.stderr
    content = Path(report.stdout.strip()).read_text()
    assert "[Android system: read-only snapshot]" in content
    assert "Uptime seconds=" in content and "MemTotal_kB=" in content
    assert "apks_ms=0" in content and "mount_ms=100" in content and "scan_ms=5" in content
    assert "Kagami source commit=" + "1" * 40 in content
    assert "Packaged Kasumi source commit for android16-6.12=" + "2" * 40 in content
    kasumi_revision.write_text("2" * 40 + "\nprivate-content\n")
    rejected_report = run("", "", "", safe)
    rejected_content = Path(rejected_report.stdout.strip()).read_text()
    assert "Packaged Kasumi source commit for android16-6.12=not recorded" in rejected_content
    assert "private-content" not in rejected_content
    assert "Kernel Compatibility: WebUI snapshot" in content
    assert "Response time (ms)=38" in content and "Protocol errors=0" in content
    for forbidden in (safe.replace("android16-6.12", "/private/token"), safe + "\ncom.private.app"):
        report = run("", "", "", forbidden)
        assert report.returncode == 0, report.stderr
        content = Path(report.stdout.strip()).read_text()
        assert "Kernel Compatibility: WebUI snapshot" not in content and "/private/token" not in content and "com.private.app" not in content
    assert run("--set-logging", "disabled").stdout.strip() == "disabled"
    assert not marker.exists()
    target = root / "do-not-change"
    target.write_text("untouched", encoding="utf-8")
    marker.symlink_to(target)
    assert run("--logging-state").stdout.strip() == "disabled"
    assert run("--set-logging", "enabled").returncode != 0
    assert target.read_text(encoding="utf-8") == "untouched"


def check_viewer_fallback_update(source, root):
    root.mkdir(parents=True)
    module = root / "module"
    module.mkdir()
    data = root / "data"
    packages = data / "system" / "packages.list"
    packages.parent.mkdir(parents=True)
    staged = data / "local" / "tmp" / "kagami-webui-viewer.apk"
    staged.parent.mkdir(parents=True)
    fallback = data / "app" / "com.kagami.webui.viewer-1" / "base.apk"
    log = root / "pm.log"
    tool = root / "fake-pm"
    bundled = module / "kagami-webui-viewer.apk"
    bundled.write_bytes(b"new viewer apk")
    packages.write_text("", encoding="utf-8")
    tool.write_text(
        "#!/bin/sh\n"
        'printf "%s\\n" "$*" >> "$FAKE_PM_LOG"\n'
        'if [ "$1" = "package" ] && [ -n "$FAKE_CODEPATH" ]; then\n'
        '    printf "  codePath=%s\\n" "$FAKE_CODEPATH"\n'
        "fi\n"
        "exit 0\n",
        encoding="utf-8",
    )
    tool.chmod(0o755)
    script = (source / "webui-viewer.sh").read_text(encoding="utf-8")
    script = script.replace("/data/", data.as_posix() + "/")
    script = script.replace("/system/bin/dumpsys", tool.as_posix())
    script = script.replace("/system/bin/pm", tool.as_posix())
    viewer_script = module / "webui-viewer.sh"
    viewer_script.write_text(script, encoding="utf-8")
    install_command = "install -r -g --user 0 " + staged.as_posix()

    def run_viewer(code_path):
        log.write_text("", encoding="utf-8")
        if staged.exists():
            staged.unlink()
        env = dict(os.environ, FAKE_PM_LOG=log.as_posix(), FAKE_CODEPATH=code_path)
        result = subprocess.run(["sh", viewer_script.as_posix(), "boot"],
                                env=env, capture_output=True, text=True)
        assert result.returncode == 0, result.stderr
        assert not staged.exists()
        return [line for line in log.read_text(encoding="utf-8").splitlines()
                if line.startswith("install ")]

    assert run_viewer("") == [install_command]
    packages.write_text("com.kagami.webui.viewer 10412 0 /data/user/0/com.kagami.webui.viewer\n",
                       encoding="utf-8")

    fallback.parent.mkdir(parents=True)
    fallback.write_bytes(bundled.read_bytes())
    assert run_viewer(fallback.as_posix()) == []

    fallback.write_bytes(b"old viewer apk")
    assert run_viewer(fallback.as_posix()) == [install_command]

    fallback.write_bytes(b"old viewer apk")
    assert run_viewer("/system/app/Kagami-abc/base.apk") == []
    assert fallback.read_bytes() == b"old viewer apk"
    print("PASS: viewer fallback installation and update")


def main():
    source = Path(__file__).resolve().parents[1] / "module"
    with tempfile.TemporaryDirectory(prefix="kagami-module-scripts-") as temporary:
        root = Path(temporary)
        check_hosts_normalization(source, root / "feeds")
        check_diagnostic_opt_in(source, root / "diagnostic")
        check_viewer_fallback_update(source, root / "fallback-viewer")
        module = root / "module with spaces"
        state = root / "state"
        calls = root / "calls.jsonl"
        boot_id_file = root / "boot_id"
        boot_id = "kagami-test-boot"
        boot_id_file.write_text(boot_id + "\n", encoding="utf-8")
        module.mkdir()
        for name in ("late-load.sh", "post-fs-data.sh", "metamount.sh"):
            script = (source / name).read_text(encoding="utf-8")
            script = script.replace('BASE_DIR="/data/adb/kagami_mount_lab"',
                                    "BASE_DIR=" + shlex.quote(state.as_posix()))
            script = script.replace("/data/adb/ksud", (root / "ksud").as_posix())
            script = script.replace("/proc/sys/kernel/random/boot_id", boot_id_file.as_posix())
            (module / name).write_text(script, encoding="utf-8")
        controller = module / "kagamid"
        controller_text = CONTROLLER
        if os.name == "nt":
            # Git Bash finds the Microsoft Store python3 stub before Python.
            controller_text = controller_text.replace(
                "#!/usr/bin/env python3", "#!" + Path(sys.executable).as_posix(), 1)
        controller.write_text(controller_text, encoding="utf-8")
        controller.chmod(0o755)
        shutil.copyfile(controller, root / "ksud")
        (root / "ksud").chmod(0o755)
        env = dict(os.environ, KAGAMI_TEST_CALLS=calls.as_posix())
        env.pop("KAGAMI_ALLOW_DAEMON_START", None)
        env.pop("KAGAMI_TEST_PREPARE_EXIT", None)
        env.pop("KSU_LATE_LOAD", None)

        def run(name, **changes):
            calls.write_text("", encoding="utf-8")
            result = subprocess.run(["sh", (module / name).as_posix()], env=env | changes,
                                    capture_output=True, text=True)
            recorded = [json.loads(line) for line in calls.read_text().splitlines()]
            return result.returncode, recorded

        adb = root / "adb"
        installer = module / "installer.sh"
        installer.write_text('abort() { echo "$*"; exit 1; }\nui_print() { echo "$*"; }\n'
                             'getprop() { echo arm64-v8a; }\n' +
                             (source / "customize.sh").read_text().replace("/data/adb", adb.as_posix()))
        (module / "lkmloader").touch()
        legacy_data = adb / "kagami"
        legacy_data.mkdir(parents=True)
        (legacy_data / "config.json").write_text("old settings")
        for directory in ("modules", "modules_update"):
            legacy_module = adb / directory / "kagami"
            legacy_module.mkdir(parents=True)
            (legacy_module / "remove").touch()
            status, recorded = run("installer.sh", MODPATH=module.as_posix())
            assert status and not recorded and (legacy_data / "config.json").is_file()
            shutil.rmtree(legacy_module)
        status, recorded = run("installer.sh", MODPATH=module.as_posix())
        fresh_config = adb / "kagami_mount_lab" / "config.json"
        assert status == 0 and fresh_config.read_text() == "default config\n"
        assert not (legacy_data / "config.json").exists()
        fresh_config.write_text("my settings")
        status, recorded = run("installer.sh", MODPATH=module.as_posix())
        assert status == 0 and fresh_config.read_text() == "my settings"

        status, recorded = run("late-load.sh", KSU_LATE_LOAD="1")
        assert status == 0
        assert recorded == [
            [["prepare", module.as_posix()], None],
            [["config", "gen", "-o", (state / "config.json").as_posix()], None],
        ]

        config = state / "config.json"
        config.write_text("saved config\n", encoding="utf-8")
        for name in ("post-fs-data.sh", "late-load.sh"):
            status, recorded = run(name)
            assert status == 0 and recorded == [[["prepare", module.as_posix()], None]]
            assert config.read_text() == "saved config\n"
            status, recorded = run(name, KAGAMI_TEST_PREPARE_EXIT="1")
            assert status == 1 and recorded == [[["prepare", module.as_posix()], None]]

        for value in (None, "0", "1", "true"):
            changes = {} if value is None else {"KSU_LATE_LOAD": value}
            status, recorded = run("metamount.sh", **changes)
            assert status == 0
            marker = (state / "run" / "mount-stage").read_text().split()
            assert marker == [boot_id, "0"]
            arguments = ["module", "mount-all"]
            if value == "1":
                arguments.append("--late-load")
            assert recorded == [
                [arguments, "1"],
                [["kernel", "notify-module-mounted"], None],
            ]
        times_file = state / "run" / "mount-times"
        assert not times_file.exists()
        (state / "diagnostic-logging.enabled").touch()
        status, _ = run("metamount.sh")
        assert status == 0
        boot, *durations = times_file.read_text().split()
        assert boot == boot_id
        assert len(durations) == 3 and all(int(value) >= 0 for value in durations)
        (state / "diagnostic-logging.enabled").unlink()
        status, _ = run("metamount.sh")
        assert status == 0 and not times_file.exists()
    print("PASS: initialization, saved config, preparation failure and late-load mount arguments")


if __name__ == "__main__":
    main()
