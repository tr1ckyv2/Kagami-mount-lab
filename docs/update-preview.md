# Read-only update preview

`kagamid api update-preview` shows what a normal, same-ID Kagami Mount Lab
update is expected to do with the existing configuration. The report only
checks file types and presence. It does not read or validate settings, install
a ZIP, create a backup, or change the bootloop counter.

- A regular `config.json` is preserved in a normal same-ID update; if missing,
  the installer generates defaults. Unavailable or unusual paths should be
  checked first.
- A manual checkpoint is listed separately; its presence is not proof that it
  is valid or that it includes module rules, app data, or runtime mounts.
- The old `kagami` ID in either the installed or staged module directory blocks
  this installer. The preview separates absent paths, symlinks, and unavailable
  paths. Broken symlinks still count, matching the installer's legacy check.
- The module payload is replaced on installation. Live mount state is verified
  separately after reboot. This is not the uninstall path and does not
  authorize removing the old module or clearing data.

From Termux, with Downloads already accessible:

```sh
su -c '/data/adb/modules/kagami_mount_lab/kagamid api update-preview' \
  > /sdcard/Download/kagami-update-preview.json
```

## Inspect a candidate ZIP before opening a Manager

On a computer with Python 3.9 or newer, run:

```sh
python3 scripts/install-preview.py ./candidate.zip
```

The JSON report lists the declared ID and version, scripts present (not executed),
and payload partitions. This is not an installation receipt, signature check,
full-archive CRC check, or compatibility verdict. The command never extracts
files, contacts a Manager, loads kernel modules or reads live mount state.

You can also point `--state-root` at a **trusted offline copy** of Manager state
containing `modules/` and/or `modules_update/`. The preview distinguishes
installed and staged copies and notes a saved disable marker without predicting
whether the chosen installer will preserve it. `--current-provider ID` adds an
explicitly caller-supplied provider for comparison with a candidate metamodule.
Neither option detects current device behavior or removes another provider.

Add `--removal-snapshot PATH` to inspect a trusted offline copy of
`/data/adb` for Kagami's private settings and manual checkpoint. This shows
the uninstall script's intended treatment: private settings are removed on
successful uninstall; a regular manual checkpoint is retained. The real
uninstaller can stop before cleanup (for example if DNS restoration fails).
The preview neither evaluates live mount ownership nor inspects a shared
mirror; it does not read custom filesystem paths out of config.
