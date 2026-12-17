#pragma once

#include <limits.h>
#include <sys/stat.h>
#include <array>
#include <charconv>
#include <cstddef>
#include <cstring>
#include <istream>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#if defined(KAGAMI_RUST_CONFLICT_SCAN)
#include "mount/rust_conflict_scan.hpp"
#endif

namespace kagami::mount::diagnostics {
#if defined(KAGAMI_RUST_CONFLICT_SCAN)
struct LiveCounts;
extern "C" void kagami_observe_mount_count(LiveCounts*, RustConflictBytes target,
                                           RustConflictBytes kind) noexcept;
#endif

// Counts entries in the current mount table, not files delivered by a directory
// mount and not Kasumi mappings. A failed stat is visible as an unknown type.
struct LiveCounts {
    std::size_t total = 0;
    std::size_t files = 0;
    std::size_t directories = 0;
    std::size_t unclassified = 0;
    std::size_t overlay = 0;
    std::size_t tmpfs = 0;

    void observe(std::string_view target, std::string_view type) noexcept {
#if defined(KAGAMI_RUST_CONFLICT_SCAN)
        kagami_observe_mount_count(this, conflict_bytes(target), conflict_bytes(type));
#else
        ++total;
        if (type == "overlay")
            ++overlay;
        if (type == "tmpfs")
            ++tmpfs;
        char path[PATH_MAX];
        if (target.empty() || target.size() >= sizeof(path)) {
            ++unclassified;
            return;
        }
        std::memcpy(path, target.data(), target.size());
        path[target.size()] = '\0';
        struct stat info{};
        if (lstat(path, &info) != 0) {
            ++unclassified;
        } else if (S_ISREG(info.st_mode)) {
            ++files;
        } else if (S_ISDIR(info.st_mode)) {
            ++directories;
        } else {
            ++unclassified;
        }
#endif
    }
};

static_assert(sizeof(LiveCounts) == 6 * sizeof(std::size_t), "LiveCounts FFI layout");

struct MountStage {
    std::string result;
    std::string phase;
};

inline MountStage read_mount_stage(std::istream& input, std::string_view current_boot) {
    std::string boot;
    MountStage stage;
    if (current_boot.empty() || !(input >> boot >> stage.result) || boot != current_boot) {
        return {};
    }
    const bool running = stage.result == "running";
    if (!running) {
        unsigned code = 0;
        const auto* end = stage.result.data() + stage.result.size();
        const auto parsed = std::from_chars(stage.result.data(), end, code);
        if (parsed.ec != std::errc{} || parsed.ptr != end || code > 255 ||
            (stage.result.size() > 1 && stage.result.front() == '0')) {
            return {};
        }
    }
    std::string phase;
    std::string trailing;
    if ((input >> phase) && !(input >> trailing)) {
        if ((running && (phase == "start" || phase == "prepare-apks" || phase == "prepare-hosts" ||
                         phase == "mount-all")) ||
            (!running && (phase == "mount-finished" ||
                          (phase == "controller-missing" && stage.result == "127")))) {
            stage.phase = std::move(phase);
        }
    }
    return stage;
}

template <std::size_t Size>
std::optional<std::array<unsigned, Size>> read_timing(std::istream& input,
                                                      std::string_view current_boot) {
    std::string token;
    if (current_boot.empty() || !(input >> token) || token != current_boot) {
        return std::nullopt;
    }
    std::array<unsigned, Size> result{};
    for (auto& value : result) {
        if (!(input >> token) || token.size() > 6) {
            return std::nullopt;
        }
        const auto* end = token.data() + token.size();
        const auto parsed = std::from_chars(token.data(), end, value);
        if (parsed.ec != std::errc{} || parsed.ptr != end || value > 600000) {
            return std::nullopt;
        }
    }
    if (input >> token) {
        return std::nullopt;
    }
    return result;
}

struct BackendResult {
    std::string state;
    std::size_t symlinks_created = 0;
    bool cleanup_incomplete = false;
};

inline std::optional<BackendResult> read_result(std::istream& input,
                                                std::string_view current_boot) {
    std::string boot;
    BackendResult result;
    std::string number;
    std::string trailing;
    if (current_boot.empty() || !(input >> boot >> result.state >> number) ||
        boot != current_boot) {
        return std::nullopt;
    }
    if (result.state != "ok" && result.state != "failed" && result.state != "skipped")
        return std::nullopt;
    if (input >> trailing) {
        if (result.state != "failed" || trailing != "cleanup_incomplete" || (input >> trailing)) {
            return std::nullopt;
        }
        result.cleanup_incomplete = true;
    }
    const auto parsed =
        std::from_chars(number.data(), number.data() + number.size(), result.symlinks_created);
    if (parsed.ec != std::errc{} || parsed.ptr != number.data() + number.size())
        return std::nullopt;
    return result;
}

}  // namespace kagami::mount::diagnostics
