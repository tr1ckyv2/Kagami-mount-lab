#pragma once

#include "mount/rust_conflict_scan.hpp"

namespace kagami::mount {
struct RustPartitionMount {
    RustConflictBytes root;
    RustConflictBytes path;
    RustConflictBytes source;
};
using RustPartitionEmit = void (*)(void*, const char*, std::size_t, std::uint8_t);

extern "C" int kagami_discover_readonly_partitions(
    RustConflictBytes modules, RustConflictBytes system, const RustPartitionMount* records,
    std::size_t record_count, const RustConflictBytes* active, std::size_t active_count,
    const RustConflictBytes* configured, std::size_t configured_count, RustPartitionEmit emit,
    void* context) noexcept;
}  // namespace kagami::mount
