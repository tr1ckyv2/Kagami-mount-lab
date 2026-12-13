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
