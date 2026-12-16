# Kasumi Next Evasion Subsystems and `stealth.profile`

This document describes the hiding and evasion subsystems from Kasumi Next
commit `77d92f8` that Kagami Mount Lab integrates, and the schema of the
persisted `stealth.profile` file used to configure them.

The feature switches in **Features** (`config.json`) only decide whether a
subsystem is active. They do not contain rules. Rules live in:

| Data | File / source | Managed by |
|------|---------------|------------|
| Process camouflage, property spoof, whiteout, statx, uname, cmdline | `/data/adb/kagami_mount_lab/stealth.profile` | WebUI **Features → Evasion rules**, `kagamid evasion ...` |
| Mount hide / merge / module path rules | `/data/adb/kagami_mount_lab/module_rules.json` and `user_hide_rules.json` | WebUI module rules and **Hidden paths** |
| Kstat spoof rules | `kasumi_kstat_rules` array in `/data/adb/kagami_mount_lab/config.json` | `config.json` / `kagamid config merge-json` |

## New Subsystems

| Subsystem | Purpose | IOCTL |
|-----------|---------|-------|
| Process Camouflage | Mask process comm as kernel worker | KSM_IOC_SET_CAMO_RULE |
| statx Override | Clear STATX_ATTR_MOUNT_ROOT | KSM_IOC_SET_STATX_POLICY |
| Property Spoofing | Spoof ro.debuggable, uname, cmdline | KSM_IOC_SET_PROPERTY_RULE |
| d_path Cleanup | Clean /proc/PID/maps, fd symlinks | KSM_FEATURE_DPATH_CLEAN |
| Whiteout | Ignore module files at selected paths | KSM_IOC_ADD_WHITEOUT |
| Conflict Resolver | Detect overlapping rules | kasumi.conflict_resolver |

## Feature Flags (UAPI)

```c
KSM_FEATURE_PROCESS_CAMO   (1U << 17)
KSM_FEATURE_PROPERTY_SPOOF (1U << 18)
KSM_FEATURE_UNAME_SPOOF    (1U << 19)
KSM_FEATURE_CMDLINE_SPOOF  (1U << 20)
KSM_FEATURE_WHITEOUT       (1U << 21)
KSM_FEATURE_STATX_OVERRIDE (1U << 22)
KSM_FEATURE_DPATH_CLEAN    (1U << 23)
```

## New IOCTLs

| IOCTL | Nr | Description |
|-------|----|-------------|
| `KSM_IOC_SET_CAMO_RULE` | 38 | Add process camouflage rule |
| `KSM_IOC_DEL_CAMO_RULE` | 39 | Delete process camouflage rule |
| `KSM_IOC_SET_UNAME` | 55 | Set uname override fields |
| `KSM_IOC_SET_UNAME_ENABLED` | 63 | Independent uname spoof enable switch (VFS-independent) |
| `KSM_IOC_SET_CMDLINE` | 56 | Set /proc/cmdline override |
| `KSM_IOC_SET_PROPERTY_RULE` | 57 | Add property spoof rule |
| `KSM_IOC_DEL_PROPERTY_RULE` | 58 | Delete property spoof rule |
| `KSM_IOC_ADD_WHITEOUT` | 59 | Add whiteout path |
| `KSM_IOC_DEL_WHITEOUT` | 60 | Delete whiteout path |
| `KSM_IOC_SET_STATX_POLICY` | 61 | statx bit clear mask |

## `stealth.profile` schema

The file is a single JSON object. It is optional; a missing file means no
evasion rules. Every top-level key is optional. Unknown keys (including
`_comment` and `_usage`) are ignored. When a key is present, its type must be
correct or the profile is rejected with an error.

```json
{
  "camo_rules": [
    { "uid": 0, "orig_comm": "kagamid", "masked_comm": "kworker/0:1" }
  ],
  "property_rules": [
    { "name": "ro.debuggable", "value": "0", "flags": 0 }
  ],
  "whiteouts": [
    "/data/adb/modules/kagami_mount_lab/module.prop"
  ],
  "statx_policy": { "clear_mount_root": true, "clear_mount_point": false },
  "uname_override": { "sysname": "Linux", "release": "", "version": "", "machine": "" },
  "cmdline_override": ""
}
```

### `camo_rules`

Array of objects. Each object defines one process camouflage rule. Limit:
64 active rules in the kernel. Maximum 64 entries; a later rule with the same
`uid` and `orig_comm` replaces the earlier entry.

| Field | Required | Type | Limits | Meaning |
|-------|----------|------|--------|---------|
| `uid` | No | integer | `-1` or `0..2147483647`; default `0` | Target process UID. `-1` disables the UID check in `kasumi_camo_find_match`. |
| `orig_comm` | Yes | string | 1–15 bytes, no CR/LF/NUL | Exact match against `/proc/<pid>/comm` (the 15-byte task comm). |
| `masked_comm` | No | string | 0–15 bytes, no CR/LF/NUL | Text returned instead of the real comm. Empty uses the kernel default `kworker/0:2`. |

The UI fills `uid` and `orig_comm` from a running process or an installed
package, and sends `masked_comm` as entered. Example:

```json
{ "uid": 10123, "orig_comm": "com.example.bro", "masked_comm": "kworker/0:7" }
```

A rule only takes effect when the **Process camouflage** switch is on and the
kernel reports `KSM_FEATURE_PROCESS_CAMO`. Adding a rule in the WebUI turns the
switch on automatically.

### `property_rules`

Array of objects. Limit: 128 rules in the kernel. A later rule with the same
`name` replaces the earlier entry.

| Field | Required | Type | Limits | Meaning |
|-------|----------|------|--------|---------|
| `name` | Yes | string | 1–127 bytes, no CR/LF/NUL | Android property name. |
| `value` | No | string | 0–91 bytes, no CR/LF/NUL; default `""` | Value returned for the property. |
| `flags` | No | integer | `0` or `2`; default `0` | `0` = exact name match. `2` (`KSM_PROP_FLAG_PREFIX`) = `name` is a prefix and matches property names that start with it. |

### `whiteouts`

Array of strings. Each string is an absolute path. Limit: 1024 rules in the
kernel. Duplicate paths are stored once. A whiteout makes the selected path
ignore module files.

| Field | Required | Type | Limits |
|-------|----------|------|--------|
| array item | Yes | string | Absolute path, 1–255 bytes, no CR/LF/NUL |

### `statx_policy`

Optional object. When present, the policy is sent to `KSM_IOC_SET_STATX_POLICY`.
Both fields default to `false`.

| Field | Required | Type | Default | Meaning |
|-------|----------|------|---------|---------|
| `clear_mount_root` | No | boolean | `false` | Clear `STATX_ATTR_MOUNT_ROOT` (`0x8000`). |
| `clear_mount_point` | No | boolean | `false` | Clear `STATX_ATTR_MOUNT_POINT` (`0x10000`). |

### `uname_override`

Optional object. Each field is optional. A non-empty field sets the matching
override flag; an empty string is ignored. Applying the profile stores these
fields only. The independent `enable_uname_spoof` config switch and
`KSM_IOC_SET_UNAME_ENABLED` (63) decide whether uname spoof is active; it does
not depend on the VFS feature mask or global Kasumi enable gate.

| Field | Required | Type | Limits |
|-------|----------|------|--------|
| `sysname` | No | string | 0–64 bytes |
| `release` | No | string | 0–64 bytes |
| `version` | No | string | 0–64 bytes |
| `machine` | No | string | 0–64 bytes |

The UAPI struct also has `nodename`, but this CLI and profile version do not
send it. Set only fields you want to override.

### `cmdline_override`

Optional string, 0–2047 bytes, no NUL. When present, it replaces the content of
`/proc/cmdline`. An empty string sets an empty override. Delete the key to keep
the stock `/proc/cmdline`.

## Applying a profile

1. Copy the sample and edit it:

   ```sh
   cp /data/adb/modules/kagami_mount_lab/stealth.profile.sample /data/adb/kagami_mount_lab/stealth.profile
   ```

   The repository sample is at [`module/stealth.profile.sample`](../module/stealth.profile.sample).

2. Apply it now (this does not require a reboot):

   ```sh
   kagamid evasion apply /data/adb/kagami_mount_lab/stealth.profile
   ```

3. At boot, `module/service.sh` automatically runs
   `kagamid evasion apply /data/adb/kagami_mount_lab/stealth.profile` when
   the file exists.

Applying a profile rejects invalid JSON and schema errors before touching the
kernel. Rules are applied in file order; if an ioctl fails, the command stops
and reports the failing rule and errno.

## CLI reference

```sh
kagamid evasion show
kagamid evasion apply <profile.json>
kagamid evasion camo add <uid> <orig_comm> <masked_comm>
kagamid evasion camo del <uid> <orig_comm>
kagamid evasion property add <name> <value> [0|2]
kagamid evasion property del <name>
kagamid evasion property preset general
kagamid evasion whiteout add <path>
kagamid evasion whiteout del <path>
kagamid hide list [--details]
kagamid hide add <path> [--bypass]
kagamid hide remove <path>
kagamid hide suggest
```

`show` prints the persisted profile as JSON and adds empty rule arrays when
the file does not exist. The `add` and `del` commands update the profile file
atomically and apply only the changed rule through its ioctl; they do not
re-run every rule. `camo add` deletes old kernel entries for the same
`(uid, orig_comm)` before adding the new masked comm so repeated edits do not
stack duplicate rules. If a command fails, the profile file is not changed.
On a kernel without the Kasumi Next control plane, these commands return an
error and leave the profile untouched.

`kagamid evasion clear` is still not supported because the kernel exposes
per-rule deletes but no enumeration or bulk clear for these rule tables.

`kagamid evasion property preset general` merges the Kagami Mount Lab general
build property preset (`ro.debuggable`, `ro.secure`, build tags, verified boot state
and related properties) into `stealth.profile` with one profile write. Existing
rules with the same name are replaced, and a failed ioctl rolls back earlier
parts of the preset. `kagamid hide suggest` scans the NoMount-Suite root trace
locations and prints the existing regular files as a JSON array.

Path rules are normalized before storage: repeated slashes and `.` segments
collapse, trailing slashes are removed, and `..`, the root directory, and
overlong paths are rejected. `evasion whiteout add` uses the same rule with
the 255-byte whiteout limit; `hide add` uses the 4095-byte user hide limit.

## WebUI rule management

Open **Features → Evasion rules**. The section lists the rules in
`stealth.profile` and provides:

- **Add camouflage rule** — choose a running process or an installed package
  (the dialog fills UID and original comm; you can type or correct them), enter
  the masked comm, and save. The rule is written to `stealth.profile` and sent
  to the camo ioctl immediately.
- **Add property rule** — enter the property name and value, optionally enable
  prefix matching (`flags: 2`).
- **Add standard build properties** — merge the Kagami Mount Lab general
  property preset into `stealth.profile` (30 properties, existing names replaced).
- **Add whiteout rule** — enter an absolute path; it is normalized before it
  is stored.
- Remove buttons delete the rule from the profile and from the kernel.

Adding a rule turns on the matching feature switch (`enable_process_camo`,
`enable_property_spoof`, or `enable_whiteout`) and applies the configuration
before the rule is saved. This keeps the "feature on" switch and the rule list
in sync without extra steps.

### Userspace rules and policy

**Hidden paths** lists the saved hide rules and a **Root trace suggestions**
card. The card runs the same scan as `kagamid hide suggest` (the NoMount-Suite
root trace list) and only offers files that exist on the device. Hide paths are
normalized before they reach the native command.

**Features → App concealment policy** edits the Kasumi Next policy stored in
`config.json` (`policy` object) and applies it with the rest of the config:

- **Policy owner** — `auto`, `kernelsu` (KernelSU unmount policy), `apatch`
  (APatch module-exclude policy), `manual`, or `disabled`. KernelSU and APatch
  are queried live for each UID; their lists are not copied into these fields.
- **Concealed apps (allow list)** — app UIDs that receive the concealed view.
  The allow list applies with every owner, including KernelSU and APatch: when
  it is non-empty, only its UIDs can be concealed. In `manual` mode only these
  UIDs are concealed. **Add root detector apps** matches installed packages
  against the NoMount-Suite detector preset and adds their UIDs here.
- **Excluded apps (deny list)** — app UIDs excluded from concealment. The deny
  list applies with every owner. Deny entries win over allow entries; isolated
  UIDs always receive concealment.

Apps can be chosen from the installed package picker or entered as a numeric
UID. The dialog list is refreshed from the running policy after each save.

### End-to-end check

With a kernel that supports `KSM_FEATURE_PROCESS_CAMO`:

1. Run a target process (for example an app) and find its PID, UID and comm:
   `cat /proc/<pid>/comm`.
2. In the WebUI add a camouflage rule for that process with a different
   `masked_comm` (for example `kworker/0:7`).
3. Read `/proc/<pid>/comm` again. It returns the masked comm.
4. Delete the rule in the WebUI or with `kagamid evasion camo del` and check
   that `/proc/<pid>/comm` returns the original comm.

### Rule counter evidence

The **Feature diagnostics** cards show runtime evidence for rule consumers.
`Managed hide`, `Merge directory`, `Rule bypass policy`, and `OverlayFS xattr
hide` read counts from the kernel `LIST_RULES` reply. The evidence text now
states whether that reply was readable:

- `active; kernel rule list readable; hide_rules=0 applied` — the kernel list
  was read and contains no hide rules.
- `runtime rule state unavailable; kernel rule list unreadable` — the count
  is unknown; a zero would not mean "no rules".

`Kstat spoof` counts come from `kasumi_kstat_rules` in `config.json`; the kernel
`LIST_RULES` reply does not contain kstat rules, so its evidence says
`configured kstat_rules=N; kernel list has no runtime kstat count` instead of
presenting the configured count as a runtime count.
