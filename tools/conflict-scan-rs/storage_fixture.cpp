// SPDX-License-Identifier: Apache-2.0
#include "core/storage_summary.hpp"
#include "mount/storage_capacity.hpp"

#include <cassert>
#include <cstddef>
#include <initializer_list>
#include <sys/statvfs.h>

using kagami::storage_summary::Numbers;

static_assert(sizeof(Numbers) == 32);
static_assert(offsetof(Numbers, percent) == 24);
static_assert(offsetof(Numbers, measured) == 28);

int main() {
    // The host fixture only reads the already-mounted filesystem counters.
    for (const char* path : {"/proc", "/sys", "/dev/shm", "/proc/qa-no-such-storage-path"}) {
        struct statvfs stats {};
        const auto status = statvfs(path, &stats);
        const auto actual = kagami::storage_summary::read(path);
        assert(actual.measured == static_cast<std::uint32_t>(status == 0));
        if (status == 0) {
            const auto total = static_cast<std::uint64_t>(stats.f_blocks) * stats.f_frsize;
            const auto avail = static_cast<std::uint64_t>(stats.f_bavail) * stats.f_frsize;
            const auto used = total > avail ? total - avail : 0;
            assert(actual.total == total && actual.avail == avail && actual.used == used);
            assert(actual.percent == (total ? (used * 100ULL) / total : 0));
        }
    }
    using kagami::mount::storage::check_full_allocation_capacity;
    using kagami::mount::storage::full_allocation_capacity;
    // Pure integer inputs: no image is opened or allocated for this test.
    constexpr std::uint64_t values[] = {
        0, 1, 2, 4095, 4096, 4097, 8192, 8193, UINT64_MAX / 2, UINT64_MAX - 1, UINT64_MAX,
    };
    for (auto bytes : values) {
        for (auto block : values) {
            for (auto free : values) {
                assert(check_full_allocation_capacity(bytes, block, free) ==
                       full_allocation_capacity(bytes, block, free));
            }
        }
    }
}
