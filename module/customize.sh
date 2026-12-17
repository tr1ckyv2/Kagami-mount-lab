#!/system/bin/sh

ui_print "- Installing Kagami Mount Lab"

if [ -e "$MODPATH/kasumi" ] || [ -n "$(find "$MODPATH" -type f \( -name 'lkmloader' -o -name '*.ko' \) 2>/dev/null)" ]; then
    abort "! This built-in Kasumi package must not contain lkmloader or .ko files."
fi

for legacy in /data/adb/modules/kagami /data/adb/modules_update/kagami; do
    if [ -e "$legacy" ] || [ -L "$legacy" ]; then
        abort "! Kagami (id=kagami) is installed or pending. Uninstall it, reboot, then install Kagami Mount Lab."
    fi
done

ABI="$(getprop ro.product.cpu.abi 2>/dev/null)"
case "$ABI" in
    arm64-v8a|armeabi-v7a|x86|x86_64) BINARY_NAME="kagamid-$ABI" ;;
    *) abort "! Unsupported ABI: $ABI" ;;
esac

if [ -f "$MODPATH/$BINARY_NAME" ]; then
    cp "$MODPATH/$BINARY_NAME" "$MODPATH/kagamid"
elif [ -f "$MODPATH/kagamid" ]; then
    ui_print "- Using generic kagamid binary"
else
    abort "! Binary not found: $BINARY_NAME"
fi
chmod 0755 "$MODPATH/kagamid"
if [ -f "$MODPATH/lkmloader" ]; then
    chmod 0755 "$MODPATH/lkmloader"
fi

rm -f "$MODPATH"/kagamid-arm64-v8a \
      "$MODPATH"/kagamid-armeabi-v7a \
      "$MODPATH"/kagamid-x86 \
      "$MODPATH"/kagamid-x86_64

BASE_DIR="/data/adb/kagami_mount_lab"
mkdir -p "$BASE_DIR"
"$MODPATH/kagamid" prepare "$MODPATH" || abort "! Failed to prepare Kagami metadata"

if [ ! -f "$BASE_DIR/config.json" ]; then
    "$MODPATH/kagamid" config gen -o "$BASE_DIR/config.json" || abort "! Failed to generate config"
fi

# This package has no LKM support. Clear state left by an LKM-based install.
for stale in lkm_autoload lkm_kmi_override run/kasumi_next_lkm.owner; do
    rm -f "$BASE_DIR/$stale" || abort "! Failed to remove old LKM state: $stale"
done
if [ -e "$BASE_DIR/kasumi" ] || [ -L "$BASE_DIR/kasumi" ]; then
    rm -rf "$BASE_DIR/kasumi" || abort "! Failed to remove old Kasumi LKM assets"
fi
"$MODPATH/kagamid" lkm set-autoload off >/dev/null 2>&1 || true

# Remove only aliases left by the old standalone module.
for link in /data/adb/ksu/bin/kagamid /data/adb/ap/bin/kagamid; do
    if [ "$(readlink "$link" 2>/dev/null)" = "/data/adb/modules/kagami/kagamid" ]; then
        rm -f "$link" || abort "! Failed to remove stale Kagami link"
    fi
done

legacy=/data/adb/kagami
if [ -d "$legacy" ] && [ ! -L "$legacy" ]; then
    awk -v dir="$legacy" '$5 == dir || index($5, dir "/") == 1 { mounted=1 } END { if (mounted || !NR) exit 1 }' \
        /proc/self/mountinfo || abort "! Cannot safely clean old Kagami data. Reboot and retry."
    for file in config.json config.json.checkpoint config.json.lock module_mode.json module_rules.json \
                module_bypass.json user_hide_rules.json hide_bypass.json daemon.log daemon.log.old mirror.img lkm_autoload lkm_kmi_override \
                kagamid.pid kagamid.sock kagamid.lock; do
        rm -f "$legacy/$file" || abort "! Failed to remove old Kagami file: $file"
    done
    rmdir "$legacy" 2>/dev/null || ui_print "- Kept additional files in $legacy"
fi

if [ -d /data/adb/ap ]; then
    mkdir -p /data/adb/ap/bin
    ln -sf /data/adb/modules/kagami_mount_lab/kagamid /data/adb/ap/bin/kagami_mount_lab
fi

ui_print "- Kagami Mount Lab installed"
