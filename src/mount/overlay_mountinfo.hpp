#pragma once

#include "core/mount_table.hpp"

#include <algorithm>
#include <istream>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace kagami::mount::overlay {

inline bool child_mount_path(std::string_view path, std::string_view prefix) noexcept {
    return path.size() >= prefix.size() && path.compare(0, prefix.size(), prefix) == 0;
}

// A per-root observation: never reuse after attaching an overlay or across namespaces.
// Most mountinfo rows are unrelated and unescaped. Borrow those fields directly
// and materialize strings only for descendants (or when decoding an escape).
inline bool collect_child_mounts(std::istream& input, std::string_view root,
                                 std::vector<std::string>& children) {
    if (!input)
        return false;
    std::string prefix(root);
    prefix += '/';
    std::vector<std::string> found;
    std::string line;
    std::string decoded;
    while (std::getline(input, line)) {
        std::string_view fields(line);
        for (int i = 0; i < 4; ++i)
            (void)mount_table::next_token(fields);
        auto path = mount_table::next_token(fields);
        if (path.find('\\') != std::string_view::npos) {
            decoded.assign(path);
            decoded.push_back('\0');
            path = mount_table::decode_token(decoded.data(), path.size());
        }
        if (child_mount_path(path, prefix))
            found.emplace_back(path);
    }
    if (input.bad() || !input.eof())
        return false;
    std::sort(found.begin(), found.end());
    found.erase(std::unique(found.begin(), found.end()), found.end());
    children = std::move(found);
    return true;
}
}  // namespace kagami::mount::overlay
