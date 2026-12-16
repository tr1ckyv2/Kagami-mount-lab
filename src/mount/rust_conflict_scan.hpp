#pragma once

#include <cstddef>
#include <cstdint>
#include <string_view>

namespace kagami::mount {
struct RustConflictBytes {
    const char* data;
    std::size_t len;
};
struct RustConflictRoot {
    RustConflictBytes id;
    RustConflictBytes path;
};
using RustConflictWriter = void (*)(void*, const char*, std::size_t);

extern "C" int kagami_report_file_conflicts(const RustConflictRoot* roots, std::size_t root_count,
                                            const RustConflictBytes* partitions,
                                            std::size_t partition_count, std::uint64_t budget_ms,
                                            RustConflictWriter writer, void* context) noexcept;

[[nodiscard]] inline RustConflictBytes conflict_bytes(std::string_view raw) noexcept {
    return {raw.data(), raw.size()};
}
}  // namespace kagami::mount
