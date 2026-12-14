// SPDX-License-Identifier: Apache-2.0 OR GPL-2.0
/*
 * Kagami Mount Lab - CLI handler for Kasumi Next evasion subsystems
 *
 * Provides: kagamid evasion apply <profile.json>
 *           kagamid evasion clear
 *
 * Author: tr1ckyv2 (Kagami integration)
 */
#include "mount/kasumi_evasion.hpp"
#include "core/json_value.hpp"
#include "core/runtime.hpp"

#include <fstream>
#include <iostream>
#include <string>

namespace kagami::mount::kasumi {

bool apply_evasion_profile(const std::string& profile_path) {
    std::ifstream in(profile_path);
    if (!in) {
        std::cerr << "evasion: cannot open profile: " << profile_path << "\n";
        return false;
    }

    auto root = core::json::parse(in);
    if (!root) {
        std::cerr << "evasion: invalid JSON in profile\n";
        return false;
    }

    // Process camouflage rules
    if (auto camo_rules = root->get_array("camo_rules")) {
        for (const auto& rule : *camo_rules) {
            auto uid = rule->get_int("uid", 0);
            auto orig = rule->get_string("orig_comm", "");
            auto mask = rule->get_string("masked_comm", "kworker/0:1");
            if (!orig.empty()) {
                set_camo_rule(static_cast<uid_t>(uid), orig, mask);
            }
        }
    }

    // Property spoofing rules
    if (auto prop_rules = root->get_array("property_rules")) {
        for (const auto& rule : *prop_rules) {
            auto name = rule->get_string("name", "");
            auto value = rule->get_string("value", "");
            auto flags = static_cast<std::uint32_t>(rule->get_int("flags", 0));
            if (!name.empty()) {
                set_property_rule(name, value, flags);
            }
        }
    }

    // Whiteout paths
    if (auto whiteouts = root->get_array("whiteouts")) {
        for (const auto& path : *whiteouts) {
            if (auto s = path->as_string()) {
                add_whiteout(*s);
            }
        }
    }

    // statx policy
    if (auto statx = root->get_object("statx_policy")) {
        bool clear_mount_root = statx->get_bool("clear_mount_root", false);
        bool clear_mount_point = statx->get_bool("clear_mount_point", false);
        set_statx_policy(clear_mount_root, clear_mount_point);
    }

    // uname override
    if (auto uname = root->get_object("uname_override")) {
        set_uname_override(
            uname->get_string("sysname", ""),
            uname->get_string("release", ""),
            uname->get_string("version", ""),
            uname->get_string("machine", ""));
    }

    return true;
}

bool clear_evasion_rules() {
    // Clear all evasion rules.
    // Individual deletions would need enumeration from the kernel side.
    // For now, this is a placeholder that returns success.
    return true;
}

} // namespace kagami::mount::kasumi