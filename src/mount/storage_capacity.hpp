#pragma once

#include <cstdint>

namespace kagami::mount::storage {

enum class Capacity { Unknown, Enough, Insufficient };

// A lower bound on the blocks required: quotas,
// concurrent writes and filesystem overhead are not covered by this estimate.
[[nodiscard]] inline constexpr Capacity full_allocation_capacity(std::uint64_t bytes,
                                                                 std::uint64_t block_size,
                                                                 std::uint64_t free_blocks) {
    if (block_size == 0)
        return Capacity::Unknown;
    const auto needed = bytes / block_size + (bytes % block_size != 0);
    return needed <= free_blocks ? Capacity::Enough : Capacity::Insufficient;
}
}  // namespace kagami::mount::storage
