#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Run the actual workspace shell against disposable mocked Android commands."""

import json
import os
import pathlib
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]

ANDROID = """#!/usr/bin/env python3
import json, os, pathlib, sys
db = pathlib.Path(os.environ["ANDROID_FIXTURE"])
s = json.loads(db.read_text())
exe = pathlib.Path(sys.argv[0]).name
a = sys.argv[1:]
with db.with_suffix(".calls").open("a") as f:
    f.write(json.dumps([exe, *a]) + "\\n")
if exe == "id":
    print(0)
elif exe == "kagamid" and a == ["api", "workspace-fixture"]:
    print(json.dumps({"published": s.get("published", "off")}, separators=(",", ":")))
elif a == ["list", "users"] and exe == "pm":
    print("Users:")
    print("\\tUserInfo{0:Owner:13} running")
    for u, name in s["users"].items():
        print(f"\\tUserInfo{{{u}:{name}:10}}")
elif a[:2] == ["list", "packages"] and exe == "pm":
    user = a[a.index("--user")+1]
    if user == "0":
        print("package:com.example.qa")
        print("package:com.example.qaextra")
    for pkg in s["packages"].get(user, []):
        print(f"package:{pkg}")
elif a[:1] == ["create-user"] and exe == "pm":
    s["users"]["10"] = a[1]
    print("Success: created user id 10")
elif a[:1] == ["install-existing"] and exe == "pm":
    s["packages"][a[2]] = [a[3]]
elif a[:1] == ["remove-user"] and exe == "pm":
    del s["users"][a[1]]
    s["packages"].pop(a[1], None)
elif exe == "am" and a == ["get-current-user"]:
    print(s["current"])
elif exe == "am" and a[:1] == ["switch-user"]:
    s["current"] = a[1]
elif exe == "am" and a[:1] == ["start"]:
    assert a[a.index("--user")+1] == s["current"]
    print("Status: ok")
else:
    print(a, file=sys.stderr)
    sys.exit(1)
db.write_text(json.dumps(s))
"""


class AndroidWorkspacesTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        self.state = self.root / "state.json"
        self.state.write_text(json.dumps({"users": {"11": "Existing"}, "packages": {}, "current": "0"}))
        self.env = {**os.environ, "ANDROID_FIXTURE": str(self.state)}
        for command in ("pm", "am", "id", "kagamid"):
            p = self.root / command
            p.write_text(ANDROID)
            p.chmod(0o700)
        self.script = self.root / "workspaces.sh"
        source = (ROOT / "module/workspaces.sh").read_text()
        source = source.replace("PATH=/system/bin:/system/xbin", f"PATH={self.root}:/usr/bin:/bin")
        source = source.replace("root=/data/adb/kagami_mount_lab/workspaces", f"root={self.root}/workspaces")
        self.script.write_text(source)

    def command(self, *args, fail=False):
        result = subprocess.run(["sh", self.script, *args], env=self.env, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode != 0, fail, result.stderr)
        return result.stderr if fail else json.loads(result.stdout)

    def calls(self, prefix):
        return [c for c in map(json.loads, self.state.with_suffix(".calls").read_text().splitlines()) if c[:len(prefix)] == prefix]

    def test_lifecycle_keeps_owner_and_other_users(self):
        self.assertEqual(self.command("list"), [])
        self.assertEqual(self.command("create", "lab", "com.example.qa"),
                         {"alias": "lab", "package": "com.example.qa", "user_id": 10, "state": "created",
                          "fixture": "off", "selected": False})
        self.assertIn("Register", self.command("launch", "lab", fail=True))
        self.assertEqual(self.command("register", "lab")["state"], "registered")
        self.assertEqual(self.command("register", "lab")["state"], "registered")
        self.assertEqual(len(self.calls(["pm", "install-existing"])), 1)
        self.assertEqual(self.command("launch", "lab")["state"], "active")
        self.assertIn("Switch", self.command("remove", "lab", "--confirm-delete-user", fail=True))
        state = json.loads(self.state.read_text())
        state["current"] = "0"
        self.state.write_text(json.dumps(state))
        self.command("remove", "lab", fail=True)
        self.assertEqual(self.command("remove", "lab", "--confirm-delete-user"), {"removed": True})
        self.assertEqual(self.command("list"), [])
        self.assertEqual(json.loads(self.state.read_text())["users"], {"11": "Existing"})
        self.assertEqual(self.calls(["pm", "remove-user"]), [["pm", "remove-user", "10"]])

    def test_initialized_empty_store_needs_no_android_user_queries(self):
        (self.root / "workspaces").mkdir()
        self.assertEqual(self.command("list"), [])
        self.assertEqual(self.calls(["pm"]), [])
        self.assertEqual(self.calls(["am"]), [])
        self.assertFalse((self.root / "workspaces/.lock").exists())

    def test_fixture_is_bounded_and_turns_off_on_owned_removal(self):
        self.command("create", "lab", "com.example.qa")
        mark = self.root / "workspace-fixture"
        self.assertFalse(mark.exists())
        self.command("fixture", "lab", "/data/data/com.example.qa", fail=True)
        self.assertFalse(mark.exists())
        row = self.command("fixture", "lab", "sample")
        self.assertEqual(row["fixture"], "sample")
        self.assertTrue(row["selected"])
        self.assertEqual(mark.read_text(), "sample\n")
        self.command("register", "lab")
        self.assertIn("Reboot", self.command("launch", "lab", fail=True))
        self.assertEqual(json.loads(self.state.read_text())["current"], "0")
        s = json.loads(self.state.read_text())
        s["published"] = "sample"
        self.state.write_text(json.dumps(s))
        self.command("launch", "lab")
        self.assertEqual(mark.read_text(), "sample\n")
        self.command("remove", "lab", "--confirm-delete-user", fail=True)
        self.assertEqual(mark.read_text(), "sample\n")
        state = json.loads(self.state.read_text())
        state["current"] = "0"
        self.state.write_text(json.dumps(state))
        self.command("remove", "lab", "--confirm-delete-user")
        self.assertEqual(mark.read_text(), "off\n")
        self.assertEqual(self.command("list"), [])

    def test_recycled_user_id_and_input_are_rejected(self):
        self.command("create", "../outside", "com.example.qa", fail=True)
        self.command("create", "lab\nother", "com.example.qa", fail=True)
        self.command("create", "other", "com.example", fail=True)
        self.command("create", "lab", "com.example.qa")
        state = json.loads(self.state.read_text())
        state["users"]["10"] = "Different owner"
        self.state.write_text(json.dumps(state))
        self.assertEqual(self.command("status", "lab")["state"], "missing")
        self.command("register", "lab", fail=True)
        self.command("remove", "lab", "--confirm-delete-user", fail=True)
        self.assertEqual(self.calls(["pm", "remove-user"]), [])
        self.assertEqual(self.calls(["pm", "install-existing"]), [])


if __name__ == "__main__":
    unittest.main()
