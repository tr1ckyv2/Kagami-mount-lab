# Kasumi Next Evasion Subsystems Integration

This document describes the integration of Kasumi Next commit `77d92f8`
(NoMount Suite / ZeroMount inspired hiding & evasion subsystems)
into Kagami Mount Lab.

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
| `KSM_IOC_SET_CAMO_RULE` | 0x26 | Add process camouflage rule |
| `KSM_IOC_DEL_CAMO_RULE` | 0x27 | Delete process camouflage rule |
| `KSM_IOC_SET_PROPERTY_RULE` | 0x39 | Add property spoof rule |
| `KSM_IOC_DEL_PROPERTY_RULE` | 0x3a | Delete property spoof rule |
| `KSM_IOC_SET_UNAME` | 0x37 | Set uname override |
| `KSM_IOC_SET_CMDLINE` | 0x38 | Set /proc/cmdline override |
| `KSM_IOC_ADD_WHITEOUT` | 0x3b | Add whiteout path |
| `KSM_IOC_DEL_WHITEOUT` | 0x3c | Delete whiteout path |
| `KSM_IOC_SET_STATX_POLICY` | 0x3d | statx bit clear mask |

## Sample Stealth Profile

Place at `/data/adb/kagami_mount_lab/stealth.profile`:

```json
{
    "_comment": "Kasumi Next 77d92f8 Stealth Profile for Kagami Mount Lab",
    "camo_rules": [
        {
            "uid": 0,
            "orig_comm": "kagamid",
            "masked_comm": "kworker/0:1"
        },
        {
            "uid": 0,
            "orig_comm": "kasumi_lkm",
            "masked_comm": "kworker/u8:2"
        }
    ],
    "property_rules": [
        {
            "name": "ro.debuggable",
            "value": "0",
            "flags": 0
        },
        {
            "name": "ro.secure",
            "value": "1",
            "flags": 0
        }
    ],
    "whiteouts": [
        "/data/adb/modules/kagami_mount_lab/module.prop",
        "/data/adb/modules/kagami_mount_lab/kagamid"
    ],
    "statx_policy": {
        "clear_mount_root": true,
        "clear_mount_point": false
    },
    "uname_override": {
        "sysname": "Linux",
        "release": "",
        "version": "",
        "machine": ""
    }
}
```

## Usage

1. Place `stealth.profile` at `/data/adb/kagami_mount_lab/stealth.profile`
2. Reboot the device
3. The profile is automatically applied by `service.sh` after `kagamid` starts

## CLI Commands

```bash
# Apply a profile manually
kagamid evasion apply /path/to/profile.json

# Clear all evasion rules
kagamid evasion clear
```