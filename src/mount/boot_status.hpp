// SPDX-License-Identifier: Apache-2.0
#pragma once

#include <cstdint>
#include <filesystem>
#include <fstream>
#include <string_view>

#include "mount/diagnostics.hpp"
#if defined(KAGAMI_RUST_BOOT_TIMING)
#include "mount/rust_conflict_scan.hpp"
#endif

namespace kagami::mount::diagnostics {
#if defined(KAGAMI_RUST_BOOT_TIMING)
struct RustStage {
    std::uint32_t result;
    std::uint32_t phase;
};
struct RustBackend {
    std::size_t count;
    std::uint32_t state;
    std::uint32_t cleanup;
};
extern "C" RustStage kagami_read_mount_stage(RustConflictBytes path,
                                             RustConflictBytes boot) noexcept;
extern "C" RustBackend kagami_read_backend_result(RustConflictBytes path,
                                                  RustConflictBytes boot) noexcept;
#endif

inline MountStage read_mount_stage_selected(const std::filesystem::path& path,
                                            std::string_view boot) {
#if defined(KAGAMI_RUST_BOOT_TIMING)
    const auto record =
        kagami_read_mount_stage(conflict_bytes(path.native()), conflict_bytes(boot));
    static constexpr const char* phases[] = {
        "",          "start",          "prepare-apks",      "prepare-hosts",
        "mount-all", "mount-finished", "controller-missing"};
    if (record.result == 0 || record.result > 257 || record.phase >= std::size(phases))
        return {};
    return {record.result == 1 ? "running" : std::to_string(record.result - 2),
            phases[record.phase]};
#else
    std::ifstream input(path);
    return read_mount_stage(input, boot);
#endif
}

inline std::optional<BackendResult> read_ordinary_backend_selected(
    const std::filesystem::path& path, std::string_view boot) {
#if defined(KAGAMI_RUST_BOOT_TIMING)
    const auto record =
        kagami_read_backend_result(conflict_bytes(path.native()), conflict_bytes(boot));
    static constexpr const char* states[] = {"", "ok", "failed", "skipped"};
    if (record.state == 0 || record.state >= std::size(states))
        return std::nullopt;
    return BackendResult{states[record.state], record.count, record.cleanup != 0};
#else
    std::ifstream input(path);
    return read_result(input, boot);
#endif
}
}  // namespace kagami::mount::diagnostics
