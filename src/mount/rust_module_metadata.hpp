#pragma once

#include "mount/rust_conflict_scan.hpp"

namespace kagami::mount {
struct RustModuleFields {
    RustConflictBytes name;
    RustConflictBytes version;
    RustConflictBytes author;
    RustConflictBytes description;
};
using RustIndexWriter = int (*)(void*, const char*, std::size_t, std::size_t);

extern "C" int kagami_read_module_index(RustConflictBytes installed, RustConflictBytes staged,
                                        std::size_t runtime_count, RustIndexWriter writer,
                                        void* context) noexcept;
extern "C" int kagami_parse_module_fields(const char* data, std::size_t len,
                                          RustModuleFields* fields) noexcept;
extern "C" int kagami_read_module_fields_at(int directory, char* scratch, std::size_t capacity,
                                            RustModuleFields* fields) noexcept;
}  // namespace kagami::mount
