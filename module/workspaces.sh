#!/system/bin/sh
# SPDX-License-Identifier: MIT
# Android owns the users, APK registrations and all application data.
set -u
PATH=/system/bin:/system/xbin
export PATH
umask 077
root=/data/adb/kagami_mount_lab/workspaces
uuid_file=/proc/sys/kernel/random/uuid
controller="${0%/*}/kagamid"
fixture_marker="${root%/*}/workspace-fixture"
selected_marker="$root/.selected"

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() { fail 'Usage: workspaces.sh {list|status ALIAS|create ALIAS PACKAGE|register ALIAS|select ALIAS|launch ALIAS|fixture ALIAS DATASET|remove ALIAS --confirm-delete-user}'; }
valid_alias() { [ "${#1}" -le 24 ] && printf '%s\n' "$1" | grep -Eq '^[a-z][a-z0-9-]*$'; }
valid_pkg() { [ "${#1}" -le 200 ] && printf '%s\n' "$1" | grep -Eq '^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$'; }
valid_token() { printf '%s\n' "$1" | grep -Eq '^[0-9a-f]{32}$'; }
valid_user() { printf '%s\n' "$1" | grep -Eq '^[1-9][0-9]{0,8}$'; }
valid_current() { [ "$1" = 0 ] || valid_user "$1"; }
# Reject multiline identifiers before grep checks individual lines.
single_line() { case "$1" in *'
'*) return 1;; esac; }
safe_alias() { single_line "$1" && valid_alias "$1"; }
safe_pkg() { single_line "$1" && valid_pkg "$1"; }
valid_fixture() { case "$1" in off|empty|sample) return 0;; *) return 1;; esac; }

verb=${1-}
[ "$#" -gt 0 ] || usage
shift
case "$verb" in
    list) [ "$#" -eq 0 ] || usage ;;
    status|register|select|launch) [ "$#" -eq 1 ] || usage ;;
    create) [ "$#" -eq 2 ] || usage; safe_pkg "$2" || fail 'Invalid Android package name.' ;;
    fixture) [ "$#" -eq 2 ] || usage; valid_fixture "$2" || fail 'Invalid fixture dataset.' ;;
    remove) [ "$#" -eq 2 ] && [ "$2" = --confirm-delete-user ] || usage ;;
    *) usage ;;
esac
[ "$verb" = list ] || safe_alias "$1" || fail 'Invalid workspace alias.'
[ "$(id -u)" = 0 ] || fail 'Root is required to manage Android workspaces.'
[ ! -L "${root%/*}" ] && [ ! -L "$root" ] || fail 'Unsafe workspace metadata location.'
if [ ! -d "$root" ]; then
    case "$verb" in
        list) printf '[]\n'; exit 0 ;;
        create) mkdir -p "$root" || fail 'Unable to initialize workspace metadata.' ;;
        *) fail 'No Kagami workspace found.' ;;
    esac
fi
chmod 0700 "$root" || fail 'Unable to secure workspace metadata.'
lock="$root/.lock"
mkdir "$lock" 2>/dev/null || fail 'Another workspace operation is running, or its lock needs recovery.'
cleanup() { rm -f "$lock/record" "$lock/value"; rmdir "$lock"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

refresh_users() {
    users=$(pm list users 2>/dev/null) || fail 'Android did not return its user list.'
    printf '%s\n' "$users" | grep -Eq '^[[:space:]]*UserInfo\{0:' ||
        fail 'Android returned an unrecognized user list.'
}
find_owned() {
    printf '%s\n' "$users" | awk -F: -v name="KagamiQA_$token" '
        /^[[:space:]]*UserInfo\{[1-9][0-9]*:/ && $2 == name {
            sub(/^[[:space:]]*UserInfo\{/, "", $1); value=$1; count++
        }
        END { if (count == 1) print value; else if (count > 1) exit 1 }
    '
}
owner_package() {
    packages=$(pm list packages -3 --user 0 "$package" 2>/dev/null) ||
        fail 'Android could not verify owner package registration.'
    printf '%s\n' "$packages" | grep -Fxq "package:$package" ||
        fail 'Only non-system applications installed for the owner are supported.'
}
is_registered() {
    packages=$(pm list packages --user "$user" "$package" 2>/dev/null) ||
        fail 'Android could not verify workspace package registration.'
    printf '%s\n' "$packages" | grep -Fxq "package:$package"
}
write_record() {
    printf '%s\n' "$package" "$token" "$user" >"$lock/record" &&
        mv -f "$lock/record" "$file" || fail 'Unable to save workspace metadata.'
}
load_record() {
    alias=$1
    file="$root/$alias.workspace"
    [ -f "$file" ] && [ ! -L "$file" ] || fail 'Workspace not found.'
    { IFS= read -r package && IFS= read -r token && IFS= read -r user &&
      ! IFS= read -r unexpected && [ -z "$unexpected" ]; } <"$file" || fail 'Workspace metadata is invalid.'
    valid_pkg "$package" && valid_token "$token" &&
        { [ "$user" = pending ] || valid_user "$user"; } || fail 'Workspace metadata is invalid.'
}
verify_owned() {
    owned=$(find_owned) || fail 'Android user identity is ambiguous.'
    valid_user "$owned" || fail 'The Android workspace user is missing or no longer matches Kagami metadata.'
    if [ "$user" = pending ]; then
        user=$owned
        write_record
    fi
    [ "$owned" = "$user" ] || fail 'The Android workspace user no longer matches Kagami metadata.'
}
current_user() {
    current=$(am get-current-user 2>/dev/null) || fail 'Android did not report the active user.'
    single_line "$current" && valid_current "$current" || fail 'Android returned an invalid active user.'
}
read_value() {
    [ ! -L "$1" ] || fail 'Unsafe workspace fixture metadata file.'
    if [ ! -e "$1" ]; then printf '%s\n' "$2"; return 0; fi
    [ -f "$1" ] || fail 'Invalid workspace fixture metadata file.'
    { IFS= read -r value && ! IFS= read -r unexpected && [ -z "$unexpected" ]; } <"$1" ||
        fail 'Invalid workspace fixture metadata.'
    printf '%s\n' "$value"
}
write_value() {
    [ ! -L "$1" ] && { [ ! -e "$1" ] || [ -f "$1" ]; } ||
        fail 'Unsafe workspace fixture metadata file.'
    printf '%s\n' "$2" >"$lock/value" &&
        mv -f "$lock/value" "$1" || fail 'Unable to save workspace fixture state.'
}
load_fixture() {
    dataset=$(read_value "$file.fixture" off) || exit 1
    valid_fixture "$dataset" || fail 'Invalid workspace fixture dataset.'
}
read_selected() {
    selected=$(read_value "$selected_marker" '-') || exit 1
    [ "$selected" = '-' ] || safe_alias "$selected" || fail 'Invalid workspace fixture selection.'
}
stage_fixture() {
    # Never leave a prior dataset staged under a new alias after a partial write.
    write_value "$fixture_marker" off
    write_value "$selected_marker" "$1"
    [ "$2" = off ] || write_value "$fixture_marker" "$2"
}
json_record() {
    owned=$(find_owned) || fail 'Android user identity is ambiguous.'
    line_state=missing
    value=null
    if [ "$user" = pending ] && [ -z "$owned" ]; then
        line_state=pending
    elif valid_user "$owned" && { [ "$user" = pending ] || [ "$user" = "$owned" ]; }; then
        user=$owned
        value=$user
        line_state=created
        if is_registered; then
            line_state=registered
            [ "$current" != "$user" ] || line_state=active
        fi
    fi
    load_fixture
    [ "$verb" = list ] || read_selected
    selected_flag=false
    [ "$selected" != "$alias" ] || selected_flag=true
    printf '{"alias":"%s","package":"%s","user_id":%s,"state":"%s","fixture":"%s","selected":%s}' \
        "$alias" "$package" "$value" "$line_state" "$dataset" "$selected_flag"
}
select_user() {
    current_user
    [ "$current" != "$user" ] || return 0
    refresh_users; verify_owned
    am switch-user "$user" >/dev/null 2>&1 || fail 'Android refused to switch users.'
    attempt=0
    while [ "$attempt" -lt 10 ]; do
        current_user
        [ "$current" != "$user" ] || return 0
        attempt=$((attempt + 1))
        sleep 1
    done
    fail 'Android did not finish switching users. Complete setup or unlock the workspace and retry.'
}

# An empty store is authoritative without a PackageManager/ActivityManager query.
if [ "$verb" = list ]; then
    set -- "$root"/*.workspace
    if [ "$#" -eq 1 ] && [ ! -e "$1" ]; then
        printf '[]\n'
        exit 0
    fi
fi
refresh_users
case "$verb" in
    list)
        current_user
        output='['
        sep=
        for file do
            [ -e "$file" ] || continue
            alias=${file##*/}; alias=${alias%.workspace}
            safe_alias "$alias" || continue
            load_record "$alias"
            # The lock protects this local marker throughout the list operation.
            [ -n "$sep" ] || read_selected
            object=$(json_record) || exit 1
            output="$output$sep$object"
            sep=,
        done
        printf '%s]\n' "$output"
        ;;
    create)
        alias=$1; package=$2; file="$root/$alias.workspace"
        [ ! -L "$file" ] || fail 'Unsafe workspace metadata file.'
        if [ -e "$file" ]; then
            load_record "$alias"
            [ "$package" = "$2" ] && [ "$user" = pending ] ||
                fail 'Workspace alias already exists.'
            # Reconcile interrupted creation, but do not create a duplicate.
            verify_owned
        else
            owner_package
            token=$(tr -d '\n-' < "$uuid_file") || fail 'Could not generate workspace identity.'
            valid_token "$token" || fail 'Could not generate workspace identity.'
            owned=$(find_owned) || fail 'Android user identity is ambiguous.'
            [ -z "$owned" ] || fail 'Workspace identity already exists.'
            user=pending
            write_record
            pm create-user "KagamiQA_$token" >/dev/null 2>&1 ||
                fail 'Android refused to create a secondary user. Workspace metadata is pending; check user limits or device policy.'
            refresh_users
            verify_owned
        fi
        current_user
        json_record; printf '\n'
        ;;
    status)
        load_record "$1"; current_user
        json_record; printf '\n'
        ;;
    fixture)
        load_record "$1"; verify_owned; current_user
        write_value "$file.fixture" "$2"
        stage_fixture "$alias" "$2"
        json_record; printf '\n'
        ;;
    register|select|launch)
        load_record "$1"; verify_owned; owner_package
        if [ "$verb" = register ]; then
            if ! is_registered; then
                refresh_users; verify_owned
                pm install-existing --user "$user" "$package" >/dev/null 2>&1 ||
                    fail 'Android refused to register the existing APK in this workspace.'
                is_registered || fail 'Android did not verify the package registration.'
            fi
            current_user
        else
            is_registered || fail 'Register the application before opening this workspace.'
            load_fixture
            stage_fixture "$alias" "$dataset"
            if [ "$verb" = launch ]; then
                published=$("$controller" api workspace-fixture 2>/dev/null) ||
                    fail 'Could not verify the fixture published for this boot.'
                [ "$published" = "{\"published\":\"$dataset\"}" ] ||
                    fail 'Workspace selected for next boot. Reboot and verify the fixture before launching.'
            fi
            select_user
            if [ "$verb" = launch ]; then
                refresh_users; verify_owned; current_user
                [ "$current" = "$user" ] || fail 'The active Android user changed before launch.'
                started=$(am start -W --user "$user" -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p "$package" 2>&1) ||
                    fail 'Android did not launch the app. Finish any workspace setup, then retry.'
                printf '%s\n' "$started" | grep -Eq '^Status:[[:space:]]+ok[[:space:]]*$' ||
                    fail 'Android could not verify the app launch. Finish setup or open it from the workspace launcher.'
            fi
        fi
        json_record; printf '\n'
        ;;
    remove)
        load_record "$1"
        owned=$(find_owned) || fail 'Android user identity is ambiguous.'
        if [ -n "$owned" ]; then
            verify_owned; current_user
            [ "$current" != "$user" ] || fail 'Switch to another Android user before removing this workspace.'
            refresh_users; verify_owned
            read_selected
            if [ "$selected" = "$alias" ]; then stage_fixture '-' off; fi
            pm remove-user "$user" >/dev/null 2>&1 ||
                fail 'Android refused to remove the workspace user.'
            refresh_users
            owned=$(find_owned) || fail 'Android user identity is ambiguous.'
            [ -z "$owned" ] || fail 'Android is still removing this user. Retry after it disappears; metadata is preserved.'
        elif [ "$user" != pending ]; then
            if printf '%s\n' "$users" | grep -Eq "^[[:space:]]*UserInfo\{$user:"; then
                fail 'The saved Android user ID now belongs to a different user; refusing removal.'
            fi
        fi
        read_selected
        if [ "$selected" = "$alias" ]; then stage_fixture '-' off; fi
        rm -f "$file" "$file.fixture" || fail 'Could not remove workspace metadata.'
        printf '{"removed":true}\n'
        ;;
esac
