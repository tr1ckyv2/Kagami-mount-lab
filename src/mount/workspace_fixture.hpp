// SPDX-License-Identifier: MIT
#pragma once
#include <string_view>

namespace kagami::mount::workspace_fixture {
inline constexpr std::string_view id = "kagami_workspace_fixture";
inline constexpr std::string_view subtree = "system/etc/kagami-workspace";

inline constexpr bool valid_boot(std::string_view boot) {
    if (boot.size() != 36)
        return false;
    for (std::size_t i = 0; i < boot.size(); ++i) {
        const char c = boot[i];
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (c != '-')
                return false;
        } else if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) {
            return false;
        }
    }
    return true;
}

inline constexpr std::string_view fixture_bytes(std::string_view preset) {
    if (preset == "empty")
        return "{\"preset\":\"empty\",\"items\":[]}\n";
    if (preset == "sample")
        return "{\"preset\":\"sample\",\"items\":[\"example\"]}\n";
    return {};
}
}  // namespace kagami::mount::workspace_fixture
