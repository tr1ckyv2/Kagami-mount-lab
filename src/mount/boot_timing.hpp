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
struct BootTiming {
    std::uint32_t phases_valid = 0;
    std::uint32_t scan_valid = 0;
    std::uint32_t apks = 0;
    std::uint32_t hosts = 0;
    std::uint32_t mount = 0;
    std::uint32_t scan = 0;
};

inline BootTiming read_boot_timing_native(const std::filesystem::path& run, std::string_view boot) {
    std::ifstream phases(run / "mount-times");
    const auto times = read_timing<3>(phases, boot);
    if (!times) {
        return {};
    }
    std::ifstream scan_file(run / "module-scan-time");
    const auto scan = read_timing<1>(scan_file, boot);
    return {1, scan ? 1U : 0U, (*times)[0], (*times)[1], (*times)[2], scan ? (*scan)[0] : 0U};
}

#if defined(KAGAMI_RUST_BOOT_TIMING)
extern "C" BootTiming kagami_read_boot_timing(RustConflictBytes run,
                                              RustConflictBytes boot) noexcept;
#endif

inline BootTiming read_boot_timing(const std::filesystem::path& run, std::string_view boot) {
#if defined(KAGAMI_RUST_BOOT_TIMING)
    return kagami_read_boot_timing(conflict_bytes(run.native()), conflict_bytes(boot));
#else
    return read_boot_timing_native(run, boot);
#endif
}
}  // namespace kagami::mount::diagnostics
