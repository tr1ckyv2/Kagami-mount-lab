// SPDX-License-Identifier: Apache-2.0 OR GPL-2.0
/*
 * Shared path validation for persisted userspace rules.
 *
 * Follows the NoMount-Suite whiteout path rules: absolute only, no parent
 * references, repeated slashes and "." segments collapsed, trailing slashes
 * removed. The root directory is rejected because hiding or whiteouting "/"
 * would remove the whole view.
 */
#pragma once

#include <cstddef>
#include <string>
#include <string_view>
#include <utility>

namespace kagami::core {

inline bool normalize_rule_path(std::string_view input, std::size_t max_bytes,
                                std::string& output, std::string& error) {
    output.clear();
    error.clear();
    if (input.empty()) {
        error = "path is required";
        return false;
    }
    if (input.find_first_of(std::string_view("\0\r\n", 3)) != std::string_view::npos) {
        error = "path contains a control character";
        return false;
    }
    if (input.front() != '/') {
        error = "path must be absolute";
        return false;
    }

    std::string normalized;
    bool has_component = false;
    std::size_t cursor = 0;
    while (cursor < input.size()) {
        while (cursor < input.size() && input[cursor] == '/')
            ++cursor;
        if (cursor >= input.size())
            break;
        const auto start = cursor;
        while (cursor < input.size() && input[cursor] != '/')
            ++cursor;
        const auto component = input.substr(start, cursor - start);
        if (component == "..") {
            error = "path cannot contain '..'";
            return false;
        }
        if (component == ".")
            continue;
        normalized.push_back('/');
        normalized.append(component.data(), component.size());
        has_component = true;
    }
    if (!has_component) {
        error = "path must not be the root directory";
        return false;
    }
    if (normalized.size() > max_bytes) {
        error = "path exceeds " + std::to_string(max_bytes) + " bytes";
        return false;
    }
    output = std::move(normalized);
    return true;
}

}  // namespace kagami::core
