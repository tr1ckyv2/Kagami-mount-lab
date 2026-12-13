"""Check module initialization and late-load mount requests with a fake controller."""

import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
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
    script = (source / "hosts-feeds.sh").read_text(encoding="utf-8")
    script = script.replace("base=/data/adb/kagami_mount_lab", "base=" + shlex.quote(str(root / "state")))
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
    curl.write_text(
        '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do\n'
        '  if [ "$1" = -o ]; then cp "$KAGAMI_TEST_FEED" "$2"; exit $?; fi\n'
        '  shift\ndone\nexit 1\n',
        encoding="utf-8",
    )
    curl.chmod(0o755)
    env = dict(os.environ, PATH=str(toolbin) + os.pathsep + os.environ["PATH"], KAGAMI_TEST_FEED=str(data))
    subprocess.run(["sh", script_path, "refresh"], env=env, check=True)
    actual = subprocess.check_output(["sh", script_path, "append"], env=env, text=True)
    expected = ["ads.example", "another.example", "ipv6.example", "plain.example", "rpz.example", "tracker.example"]
    assert actual == "".join("0.0.0.0 " + domain + "\n" for domain in expected), actual
    data.write_bytes(b"# Empty or invalid update\nbad..example\n")
    assert subprocess.run(["sh", script_path, "refresh"], env=env, capture_output=True).returncode == 1
    assert subprocess.check_output(["sh", script_path, "append"], env=env, text=True) == actual


def main():
    source = Path(__file__).resolve().parents[1] / "module"
    with tempfile.TemporaryDirectory(prefix="kagami-module-scripts-") as temporary:
        root = Path(temporary)
        check_hosts_normalization(source, root / "feeds")
        module = root / "module with spaces"
        state = root / "state"
        calls = root / "calls.jsonl"
        module.mkdir()
        for name in ("late-load.sh", "post-fs-data.sh", "metamount.sh"):
            script = (source / name).read_text(encoding="utf-8")
            script = script.replace('BASE_DIR="/data/adb/kagami_mount_lab"',
                                    "BASE_DIR=" + shlex.quote(str(state)))
            script = script.replace("/data/adb/ksud", str(root / "ksud"))
            (module / name).write_text(script, encoding="utf-8")
        controller = module / "kagamid"
        controller.write_text(CONTROLLER, encoding="utf-8")
        controller.chmod(0o755)
        shutil.copyfile(controller, root / "ksud")
        (root / "ksud").chmod(0o755)
        env = dict(os.environ, KAGAMI_TEST_CALLS=str(calls))
        env.pop("KAGAMI_ALLOW_DAEMON_START", None)
        env.pop("KAGAMI_TEST_PREPARE_EXIT", None)
        env.pop("KSU_LATE_LOAD", None)

        def run(name, **changes):
            calls.write_text("", encoding="utf-8")
            result = subprocess.run(["sh", str(module / name)], env=env | changes,
                                    capture_output=True, text=True)
            recorded = [json.loads(line) for line in calls.read_text().splitlines()]
            return result.returncode, recorded

        adb = root / "adb"
        installer = module / "installer.sh"
        installer.write_text('abort() { echo "$*"; exit 1; }\nui_print() { echo "$*"; }\n'
                             'getprop() { echo arm64-v8a; }\n' +
                             (source / "customize.sh").read_text().replace("/data/adb", str(adb)))
        (module / "lkmloader").touch()
        legacy_data = adb / "kagami"
        legacy_data.mkdir(parents=True)
        (legacy_data / "config.json").write_text("old settings")
        for directory in ("modules", "modules_update"):
            legacy_module = adb / directory / "kagami"
            legacy_module.mkdir(parents=True)
            (legacy_module / "remove").touch()
            status, recorded = run("installer.sh", MODPATH=str(module))
            assert status and not recorded and (legacy_data / "config.json").is_file()
            shutil.rmtree(legacy_module)
        status, recorded = run("installer.sh", MODPATH=str(module))
        fresh_config = adb / "kagami_mount_lab" / "config.json"
        assert status == 0 and fresh_config.read_text() == "default config\n"
        assert not (legacy_data / "config.json").exists()
        fresh_config.write_text("my settings")
        status, recorded = run("installer.sh", MODPATH=str(module))
        assert status == 0 and fresh_config.read_text() == "my settings"

        status, recorded = run("late-load.sh", KSU_LATE_LOAD="1")
        assert status == 0
        assert recorded == [
            [["prepare", str(module)], None],
            [["config", "gen", "-o", str(state / "config.json")], None],
        ]

        config = state / "config.json"
        config.write_text("saved config\n", encoding="utf-8")
        for name in ("post-fs-data.sh", "late-load.sh"):
            status, recorded = run(name)
            assert status == 0 and recorded == [[["prepare", str(module)], None]]
            assert config.read_text() == "saved config\n"
            status, recorded = run(name, KAGAMI_TEST_PREPARE_EXIT="1")
            assert status == 1 and recorded == [[["prepare", str(module)], None]]

        for value in (None, "0", "1", "true"):
            changes = {} if value is None else {"KSU_LATE_LOAD": value}
            status, recorded = run("metamount.sh", **changes)
            assert status == 0
            marker = (state / "run" / "mount-stage").read_text().split()
            assert marker == [Path("/proc/sys/kernel/random/boot_id").read_text().strip(), "0"]
            arguments = ["module", "mount-all"]
            if value == "1":
                arguments.append("--late-load")
            assert recorded == [
                [arguments, "1"],
                [["kernel", "notify-module-mounted"], None],
            ]
    print("PASS: initialization, saved config, preparation failure and late-load mount arguments")


if __name__ == "__main__":
    main()
