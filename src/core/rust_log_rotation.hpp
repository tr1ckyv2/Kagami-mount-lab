#pragma once

#include "mount/rust_conflict_scan.hpp"

namespace kagami::logging {
extern "C" int kagami_prepare_diagnostic_log(mount::RustConflictBytes path,
                                             mount::RustConflictBytes boot,
                                             int* output_fd) noexcept;
}  // namespace kagami::logging
