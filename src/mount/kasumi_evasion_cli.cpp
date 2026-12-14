// SPDX-License-Identifier: Apache-2.0 OR GPL-2.0
/*
 * Kagami Mount Lab - CLI handler for Kasumi Next evasion subsystems
 *
 * Provides: kagamid evasion apply <profile.json>
 *           kagamid evasion clear
 *
 * Author: tr1ckyv2 (Kagami integration)
 */
#include "core/json_value.hpp"
#include "mount/kasumi_evasion.hpp"

#include <fstream>
#include <iostream>
#include <sstream>
#include <string>

namespace kagami::mount::kasumi {

namespace {

// A profile is a flat object of rule arrays. Absent keys are not an error.
const JsonValue* member(const JsonValue& object, const char* key) {
    return object.is_object() ? object.find(key) : nullptr;
}

const JsonValue* array_member(const JsonValue& object, const char* key) {
    const JsonValue* value = member(object, key);
    return (value != nullptr && value->is_array()) ? value : nullptr;
}

const JsonValue* object_member(const JsonValue& object, const char* key) {
    const JsonValue* value = member(object, key);
    return (value != nullptr && value->is_object()) ? value : nullptr;
}

std::string string_member(const JsonValue& object, const char* key) {
    const JsonValue* value = member(object, key);
    return (value != nullptr && value->is_string()) ? value->string_value : std::string{};
}

bool bool_member(const JsonValue& object, const char* key, bool fallback) {
    const JsonValue* value = member(object, key);
    return (value != nullptr && value->is_bool()) ? value->bool_value : fallback;
}

std::uint32_t u32_member(const JsonValue& object, const char* key, std::uint32_t fallback) {
    const JsonValue* value = member(object, key);
    return (value != nullptr && value->is_number()) ? value->u32_or(fallback) : fallback;
}

}  // namespace

namespace {

// Kept out of apply_evasion_profile so no mutable stream local is needed there.
bool read_text_file(const std::string& path, std::string& out) {
    const std::ifstream input(path, std::ios::binary);
    if (!input) {
        return false;
    }
    std::ostringstream buffer;
    buffer << input.rdbuf();
    out = buffer.str();
    return true;
}

}  // namespace

bool apply_evasion_profile(const std::string& profile_path) {
    std::string text;
    if (!read_text_file(profile_path, text)) {
        std::cerr << "evasion: cannot open profile: " << profile_path << "\n";
        return false;
    }

    JsonValue root;
    std::string error;
    if (!parse_json(text, root, error)) {
        std::cerr << "evasion: invalid JSON in profile";
        if (!error.empty()) {
            std::cerr << ": " << error;
        }
        std::cerr << "\n";
        return false;
    }
    if (!root.is_object()) {
        std::cerr << "evasion: profile must be a JSON object\n";
        return false;
    }

    // Process camouflage rules
    if (const JsonValue* camo_rules = array_member(root, "camo_rules")) {
        for (const JsonValue& rule : camo_rules->array_value) {
            const std::uint32_t uid = u32_member(rule, "uid", 0);
            const std::string orig = string_member(rule, "orig_comm");
            const std::string mask = string_member(rule, "masked_comm");
            if (!orig.empty()) {
                set_camo_rule(static_cast<uid_t>(uid), orig, mask.empty() ? "kworker/0:1" : mask);
            }
        }
    }

    // Property spoofing rules
    if (const JsonValue* prop_rules = array_member(root, "property_rules")) {
        for (const JsonValue& rule : prop_rules->array_value) {
            const std::string name = string_member(rule, "name");
            const std::string value = string_member(rule, "value");
            const std::uint32_t flags = u32_member(rule, "flags", 0);
            if (!name.empty()) {
                set_property_rule(name, value, flags);
            }
        }
    }

    // Whiteout paths
    if (const JsonValue* whiteouts = array_member(root, "whiteouts")) {
        for (const JsonValue& path : whiteouts->array_value) {
            if (path.is_string() && !path.string_value.empty()) {
                add_whiteout(path.string_value);
            }
        }
    }

    // statx policy
    if (const JsonValue* statx = object_member(root, "statx_policy")) {
        set_statx_policy(bool_member(*statx, "clear_mount_root", false),
                         bool_member(*statx, "clear_mount_point", false));
    }

    // uname override
    if (const JsonValue* uname = object_member(root, "uname_override")) {
        set_uname_override(string_member(*uname, "sysname"), string_member(*uname, "release"),
                           string_member(*uname, "version"), string_member(*uname, "machine"));
    }

    return true;
}

bool clear_evasion_rules() {
    // Clear all evasion rules.
    // Individual deletions would need enumeration from the kernel side.
    // For now, this is a placeholder that returns success.
    return true;
}

}  // namespace kagami::mount::kasumi
