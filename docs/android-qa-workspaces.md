# Android QA workspaces (experimental)

Android creates and owns full secondary users, not managed work profiles. Kagami tracks
only users that it created, and reuses an existing non-system APK installed for the owner.
It does not copy an app's data from the owner or receive access to private app storage.
Use a test device that supports multiple users; unsupported OEM builds, user limits,
enterprise restrictions and setup/unlock prompts may prevent these commands.
The WebUI requires an Android host with asynchronous shell support for changes.

## CLI

From a root shell on the test device:

```sh
WS=/data/adb/modules/kagami_mount_lab/workspaces.sh
KD=/data/adb/modules/kagami_mount_lab/kagamid
sh "$WS" create qa-clean com.example.qa
sh "$WS" register qa-clean
sh "$WS" fixture qa-clean empty       # off, empty, sample; takes effect next boot
sh "$WS" list
sh "$WS" status qa-clean
# Reboot normally after staging a different fixture.
"$KD" api workspace-fixture
sh "$WS" launch qa-clean              # verifies preset, then switches and launches
# 'select qa-clean' stages its preset and switches users without opening the app.
# Return to Owner with Android's user switcher before removing a workspace.
sh "$WS" remove qa-clean --confirm-delete-user
```

**Settings → QA workspaces → Android workspaces** exposes these controls. Removal
deletes the entire Kagami-created Android user's data, including any other app data
inside that user. Check the user ID and type the workspace name to confirm. It does
not remove user 0, other profiles, or the owner's APK. Android users survive module
uninstallation; remove test users through Android Settings if Kagami is uninstalled.

## Fixture contract

Only the built-in synthetic `empty` and `sample` JSON presets can be published at
`/system/etc/kagami-workspace/fixture.json`. The workspace selection stages its own
preset for the next reboot. Switching to a different preset or removing its selected
workspace does not change the current boot's projection; reboot to replace or clear it.
No live bind/remount, private data path, fallback mount backend, or policy override is used.

One public fixture is published per boot. It is **not** isolated per Android user;
other users may be able to read it. Never put real account data or secrets there.
Kasumi uses a file projection, not a separate read-only mount namespace. The root-owned
backing file is mode `0444` and its directories are `0555`; ordinary app UIDs
cannot write to it, while root remains privileged. The Android user provides private
data isolation. If the Kasumi rule is unavailable or unverified, Kagami does not say
the fixture was published. The API reflects kernel rule readback, not the app's view.

## Verify on a physical Android test device

1. Install your QA APK in the owner profile and set a marker in its app data.
2. Create and register the APK in the workspace. Open it once and check that its
   owner marker is absent; create a second marker and verify the owner is unchanged.
3. Stage `sample`, reboot, and check `kagamid api workspace-fixture`. Launch your
   QA APK and have it read the fixed fixture path from that user's process. Verify
   expected JSON. To test access, try an open with write-only flags **without**
   create or truncate; it must be denied. Do not use root for this app-level check.
4. Return to Owner, stage `off` or remove the selected workspace, and reboot. Verify
   the fixture disappears and the owner APK and its data remain intact.
