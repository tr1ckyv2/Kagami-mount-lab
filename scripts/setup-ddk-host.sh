#!/usr/bin/env bash
# Prepare host-mode DDK headers and toolchains for one KMI without Docker.
# The pinned prebuilts commit matches the DDK release 20260828 used by
# Kasumi Next. Only the minimal modules_prepare kdir, clang, and optional
# rust archives are downloaded, cached under $DDK_CACHE, and extracted once
# into $DDK_ROOT.
set -euo pipefail

DDK_ROOT="${DDK_ROOT:-${HOME}/.local/share/kagami-ddk}"
DDK_PREBUILTS_URL="${DDK_PREBUILTS_URL:-https://cnb.cool/Ylarod/ddk-prebuilts}"
DDK_PREBUILTS_COMMIT="${DDK_PREBUILTS_COMMIT:-8b6e66bd195c779fb8665315249f146206dae496}"
DDK_CACHE="${DDK_CACHE:-${HOME}/.cache/kagami-ddk-prebuilts}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KMI=""
CLANG=""
RUST=""

usage() {
    cat <<'EOF'
Usage: scripts/setup-ddk-host.sh --kmi <androidNN-x.y> --clang <clang-rXXXX> [--rust <rust-1.x>]

Installs only the kdir, clang, and optional rust archives for one KMI into
$DDK_ROOT (default ~/.local/share/kagami-ddk) from the pinned Ylarod/ddk
prebuilts commit.
EOF
}

die() {
    echo "error: $*" >&2
    exit 1
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --kmi)
            [[ $# -ge 2 ]] || die "--kmi requires a value"
            KMI="$2"
            shift 2
            ;;
        --clang)
            [[ $# -ge 2 ]] || die "--clang requires a value"
            CLANG="$2"
            shift 2
            ;;
        --rust)
            [[ $# -ge 2 ]] || die "--rust requires a value"
            RUST="$2"
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            die "unknown option: $1"
            ;;
    esac
done

[[ -n "$KMI" ]] || die "--kmi is required"
[[ -n "$CLANG" ]] || die "--clang is required"
[[ "$KMI" =~ ^[A-Za-z0-9._-]+$ ]] || die "unsafe KMI name: $KMI"
[[ "$CLANG" =~ ^[A-Za-z0-9._-]+$ ]] || die "unsafe clang name: $CLANG"
[[ -z "$RUST" || "$RUST" =~ ^[A-Za-z0-9._-]+$ ]] || die "unsafe rust name: $RUST"

ensure_root() {
    if [[ ! -d "$DDK_ROOT" ]]; then
        mkdir -p "$DDK_ROOT" ||
            die "cannot create $DDK_ROOT; create it or set DDK_ROOT"
    fi
    [[ -w "$DDK_ROOT" ]] ||
        die "$DDK_ROOT is not writable; set DDK_ROOT to a writable directory"
}

packages_missing() {
    local tool
    for tool in make python3 zstd tar; do
        if ! command -v "$tool" >/dev/null 2>&1; then
            echo "missing tool: $tool" >&2
            return 0
        fi
    done
    return 1
}

ensure_prerequisites() {
    if packages_missing; then
        echo "Installing host DDK build prerequisites"
        sudo -n apt-get update ||
            die "host DDK build prerequisites are missing and passwordless apt is unavailable"
        sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
            build-essential bc bison flex zstd cpio libssl-dev libelf-dev \
            lz4 libncurses-dev binutils-aarch64-linux-gnu ||
            die "failed to install host DDK build prerequisites"
        if packages_missing; then
            die "host DDK build prerequisites are still missing"
        fi
    fi
}

already_installed() {
    [[ -f "$DDK_ROOT/kdir/$KMI/Makefile" ]] || return 1
    [[ -x "$DDK_ROOT/clang/$CLANG/bin/clang" ]] || return 1
    if [[ -n "$RUST" ]]; then
        [[ -x "$DDK_ROOT/rust/$RUST/bin/rustc" ]] || return 1
    fi
    return 0
}

ensure_cache_repo() {
    if [[ ! -d "$DDK_CACHE/.git" ]]; then
        mkdir -p "$DDK_CACHE"
        git -C "$DDK_CACHE" init -q
        git -C "$DDK_CACHE" remote add origin "$DDK_PREBUILTS_URL"
    fi
    if ! git -C "$DDK_CACHE" cat-file -e "${DDK_PREBUILTS_COMMIT}^{commit}" 2>/dev/null; then
        GIT_LFS_SKIP_SMUDGE=1 git -C "$DDK_CACHE" fetch --depth 1 origin "$DDK_PREBUILTS_COMMIT"
    fi
}

lfs_object_path() {
    local relative="$1"
    local pointer oid object
    pointer="$(git -C "$DDK_CACHE" show "${DDK_PREBUILTS_COMMIT}:${relative}" 2>/dev/null)" ||
        die "missing prebuilt entry: $relative"
    oid="$(printf '%s\n' "$pointer" | sed -n 's/^oid sha256://p')"
    [[ "$oid" =~ ^[0-9a-f]{64}$ ]] || die "$relative is not a Git LFS pointer"
    object="$DDK_CACHE/lfs-objects/$oid"
    [[ -s "$object" ]] || die "missing cached LFS object for $relative"
    printf '%s\n' "$object"
}

extract_archive() {
    local object="$1"
    local destination="$2"
    local expected="$3"
    if [[ -d "$DDK_ROOT/$destination/$expected" ]]; then
        return 0
    fi
    mkdir -p "$DDK_ROOT/$destination"
    tar -I zstd -xf "$object" -C "$DDK_ROOT/$destination"
}

ensure_root

if already_installed; then
    echo "Host DDK already contains $KMI with $CLANG${RUST:+ and $RUST} in $DDK_ROOT"
    exit 0
fi

ensure_prerequisites

mkdir -p "$(dirname "$DDK_CACHE")"
if command -v flock >/dev/null 2>&1; then
    exec 9>"${DDK_CACHE}.lock"
    flock 9
fi

if already_installed; then
    echo "Host DDK already contains $KMI with $CLANG${RUST:+ and $RUST} in $DDK_ROOT"
    exit 0
fi

ensure_cache_repo

archives=("kdir-min/kdir.${KMI}.tar.zst" "clang/${CLANG}.tar.zst")
if [[ -n "$RUST" ]]; then
    archives+=("rust/${RUST}.tar.zst")
fi
echo "Fetching DDK $KMI ($CLANG${RUST:+, $RUST}) from prebuilts ${DDK_PREBUILTS_COMMIT:0:7}"
python3 "$SCRIPT_DIR/ddk-lfs-fetch.py" \
    --git-dir "$DDK_CACHE" \
    --commit "$DDK_PREBUILTS_COMMIT" \
    --remote-url "$DDK_PREBUILTS_URL" \
    --cache "$DDK_CACHE" \
    "${archives[@]}"

extract_archive "$(lfs_object_path "kdir-min/kdir.${KMI}.tar.zst")" kdir "$KMI"
extract_archive "$(lfs_object_path "clang/${CLANG}.tar.zst")" clang "$CLANG"
if [[ -n "$RUST" ]]; then
    extract_archive "$(lfs_object_path "rust/${RUST}.tar.zst")" rust "$RUST"
fi

already_installed || die "host DDK installation incomplete under $DDK_ROOT"
echo "Host DDK ready: $DDK_ROOT/kdir/$KMI"
