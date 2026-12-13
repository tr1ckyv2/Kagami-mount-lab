#pragma once

#include <filesystem>
#include <string_view>
#include <system_error>

namespace kagami::update_preview {
namespace fs = std::filesystem;

enum class Entry { missing, regular, directory, symlink, other, unavailable };

inline Entry inspect(const fs::path& path) {
    std::error_code error;
    const auto type = fs::symlink_status(path, error).type();
    if (error && error != std::errc::no_such_file_or_directory) {
        return Entry::unavailable;
    }
    switch (type) {
    case fs::file_type::not_found:
        return Entry::missing;
    case fs::file_type::regular:
        return Entry::regular;
    case fs::file_type::directory:
        return Entry::directory;
    case fs::file_type::symlink:
        return Entry::symlink;
    case fs::file_type::none:
    case fs::file_type::unknown:
        return Entry::unavailable;
    default:
        return Entry::other;
    }
}

inline std::string_view name(Entry value) {
    switch (value) {
    case Entry::missing:
        return "missing";
    case Entry::regular:
        return "regular";
    case Entry::directory:
        return "directory";
    case Entry::symlink:
        return "symlink";
    case Entry::other:
        return "other";
    default:
        return "unavailable";
    }
}

struct Snapshot {
    Entry data;
    Entry config;
    Entry checkpoint;
    Entry legacy_active;
    Entry legacy_staged;
};

inline Entry inspect_child(const fs::path& base, const char* child, Entry base_type) {
    if (base_type == Entry::missing) {
        return Entry::missing;
    }
    return base_type == Entry::directory ? inspect(base / child) : Entry::unavailable;
}

inline Snapshot snapshot(const fs::path& data, const fs::path& modules, const fs::path& staged) {
    const auto data_type = inspect(data);
    return {data_type, inspect_child(data, "config.json", data_type),
            inspect_child(data, "config.json.checkpoint", data_type),
            inspect_child(modules, "kagami", inspect(modules)),
            inspect_child(staged, "kagami", inspect(staged))};
}

inline std::string_view installer_gate(const Snapshot& s) {
    const auto exists = [](Entry e) { return e != Entry::missing && e != Entry::unavailable; };
    if (exists(s.legacy_active) || exists(s.legacy_staged)) {
        return "blocked_by_legacy_module";
    }
    if (s.legacy_active == Entry::unavailable || s.legacy_staged == Entry::unavailable) {
        return "unmeasured";
    }
    // This is only the old-module-ID check, not an install verdict.
    return "legacy_module_not_seen";
}

inline std::string_view config_action(const Snapshot& s) {
    if (s.config == Entry::regular) {
        return "preserve_existing";
    }
    if (s.config == Entry::missing) {
        return "generate_defaults";
    }
    return "inspect_before_update";
}
}  // namespace kagami::update_preview
