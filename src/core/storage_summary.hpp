// SPDX-License-Identifier: Apache-2.0
#pragma once

#include <cstdint>
#if !defined(KAGAMI_RUST_STORAGE_SUMMARY)
#include <sys/statvfs.h>
#endif

namespace kagami::storage_summary {
struct Numbers {
    std::uint64_t total;
    std::uint64_t used;
    std::uint64_t avail;
    std::uint32_t percent;
    std::uint32_t measured;
};

#if defined(KAGAMI_RUST_STORAGE_SUMMARY)
extern "C" Numbers kagami_read_storage_numbers(const char* target) noexcept;
#endif

inline Numbers read(const char* target) noexcept {
#if defined(KAGAMI_RUST_STORAGE_SUMMARY)
    return kagami_read_storage_numbers(target);
#else
    struct statvfs stats {};
    if (statvfs(target, &stats) != 0) {
        return {};
    }
    const auto total = static_cast<std::uint64_t>(stats.f_blocks) * stats.f_frsize;
    const auto avail = static_cast<std::uint64_t>(stats.f_bavail) * stats.f_frsize;
    const auto used = total > avail ? total - avail : 0;
    const auto percent = total > 0 ? static_cast<std::uint32_t>((used * 100ULL) / total) : 0;
    return {total, used, avail, percent, 1};
#endif
}
}  // namespace kagami::storage_summary
