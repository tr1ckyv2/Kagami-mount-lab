#!/usr/bin/env bash
# Prepare host-mode DDK headers and toolchains for one KMI without Docker.
# The prebuilts come from the Ylarod/ddk-min OCI image on ghcr.io, which
# contains the minimal modules_prepare kdir, the matching kernel source tree,
# and the clang and optional rust toolchains under /opt/ddk. Layer blobs are
# cached under $DDK_CACHE and extracted once into $DDK_ROOT.
set -euo pipefail

DDK_ROOT="${DDK_ROOT:-${HOME}/.local/share/kagami-ddk}"
DDK_ROOT="${DDK_ROOT%/}"
DDK_REGISTRY="${DDK_REGISTRY:-ghcr.io}"
DDK_IMAGE="${DDK_IMAGE:-ylarod/ddk-min}"
# Release date of the DDK prebuilts matching Kasumi Next (ddk tag -20260828).
DDK_RELEASE="${DDK_RELEASE:-20260828}"
DDK_CACHE="${DDK_CACHE:-${HOME}/.cache/kagami-ddk}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KMI=""
CLANG=""
RUST=""

usage() {
    cat <<'EOF'
Usage: scripts/setup-ddk-host.sh --kmi <androidNN-x.y> --clang <clang-rXXXX> [--rust <rust-1.x>]

Installs the kdir, matching source, clang, and optional rust trees for one
KMI into $DDK_ROOT (default ~/.local/share/kagami-ddk) from the Ylarod/ddk-min
image on ghcr.io.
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
[[ "$DDK_REGISTRY" =~ ^[A-Za-z0-9._:-]+$ ]] || die "unsafe registry: $DDK_REGISTRY"
[[ "$DDK_IMAGE" =~ ^[A-Za-z0-9._/-]+$ ]] || die "unsafe image: $DDK_IMAGE"
[[ "$DDK_RELEASE" =~ ^[A-Za-z0-9._-]+$ ]] || die "unsafe release: $DDK_RELEASE"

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
    [[ -f "$DDK_ROOT/src/$KMI/Makefile" ]] || return 1
    grep -Fq "include $DDK_ROOT/src/$KMI/Makefile" "$DDK_ROOT/kdir/$KMI/Makefile" || return 1
    if grep -Fq "/opt/ddk/" "$DDK_ROOT/kdir/$KMI/Makefile"; then
        return 1
    fi
    [[ -x "$DDK_ROOT/clang/$CLANG/bin/clang" ]] || return 1
    if [[ -n "$RUST" ]]; then
        [[ -x "$DDK_ROOT/rust/$RUST/bin/rustc" ]] || return 1
    fi
    return 0
}

record_phases() {
    local phase
    for phase in download extract; do
        python3 "$SCRIPT_DIR/ci_timing.py" record --kmi "$KMI" --phase "$phase" --seconds 0 || true
    done
}

ensure_root
rm -f "${KAGAMI_TIMING_FILE:-build/ci-timing.jsonl}"

if already_installed; then
    echo "Host DDK already contains $KMI with $CLANG${RUST:+ and $RUST} in $DDK_ROOT"
    record_phases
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
    record_phases
    exit 0
fi

fetch_args=(
    --registry "$DDK_REGISTRY"
    --image "$DDK_IMAGE"
    --release "$DDK_RELEASE"
    --kmi "$KMI"
    --clang "$CLANG"
    --cache "$DDK_CACHE"
    --root "$DDK_ROOT"
)
if [[ -n "$RUST" ]]; then
    fetch_args+=(--rust "$RUST")
fi
echo "Fetching DDK $KMI ($CLANG${RUST:+, $RUST}) from ${DDK_REGISTRY}/${DDK_IMAGE}:${KMI}-${DDK_RELEASE}"
python3 "$SCRIPT_DIR/ddk-ghcr-fetch.py" "${fetch_args[@]}"

already_installed || die "host DDK installation incomplete under $DDK_ROOT"
echo "Host DDK ready: $DDK_ROOT/kdir/$KMI"
