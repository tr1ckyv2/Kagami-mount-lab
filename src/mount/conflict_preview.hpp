#pragma once

#include <algorithm>
#include <chrono>
#include <functional>
#include <map>
#include <string>
#include <string_view>
#include <vector>

namespace kagami::mount {
inline constexpr auto conflict_preview_timeout = std::chrono::seconds{10};
using ConflictOwners = std::map<std::string, std::vector<std::string>, std::less<>>;
using ConflictDescendants = std::map<std::string, std::vector<std::string>, std::less<>>;

inline void normalize_conflict_owners(ConflictOwners& owners) {
    for (auto& [path, ids] : owners) {
        std::sort(ids.begin(), ids.end());
        ids.erase(std::unique(ids.begin(), ids.end()), ids.end());
    }
}

// Report only the nearest declared ancestor, and group its children to keep the
// preview bounded by the number of declarations rather than the number of pairs.
inline ConflictDescendants file_ancestor_conflicts(const ConflictOwners& owners) {
    ConflictDescendants groups;
    for (const auto& entry : owners) {
        const std::string_view path(entry.first);
        for (auto slash = path.rfind('/'); slash != std::string_view::npos && slash != 0;
             slash = path.rfind('/', slash - 1)) {
            const auto parent = owners.find(path.substr(0, slash));
            if (parent != owners.end()) {
                groups[parent->first].push_back(entry.first);
                break;
            }
        }
    }
    return groups;
}
}  // namespace kagami::mount
