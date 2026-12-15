// SPDX-License-Identifier: Apache-2.0 OR GPL-2.0
/*
 * Kagami Mount Lab - CLI handler for Kasumi Next evasion subsystems
 *
 * Provides: kagamid evasion apply <profile.json>|show|clear
 *           kagamid evasion camo add|del ...
 *           kagamid evasion property add|del ...
 *           kagamid evasion whiteout add|del ...
 *
 * Author: tr1ckyv2 (Kagami integration)
 */
#include "core/json_value.hpp"
#include "core/path_rules.hpp"
#include "core/runtime.hpp"
#include "kagami/kasumi_client.hpp"
#include "mount/kasumi_evasion.hpp"
#include "mount/kasumi_evasion_profile.hpp"

#include <cerrno>
#include <cstring>
#include <filesystem>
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

std::int32_t s32_member(const JsonValue& object, const char* key, std::int32_t fallback) {
    const JsonValue* value = member(object, key);
    if (value == nullptr || !value->is_number())
        return fallback;
    if (value->number_value < -1.0 || value->number_value > 2147483647.0)
        return fallback;
    return static_cast<std::int32_t>(value->number_value);
}

// Kept out of apply_evasion_profile so no mutable stream local is needed there.
void report_ioctl_failure(const char* what, const std::string& detail = {}) {
    const int saved = errno;
    std::cerr << "evasion: " << what;
    if (!detail.empty()) {
        std::cerr << " '" << detail << "'";
    }
    std::cerr << " failed (errno=" << saved << ": " << std::strerror(saved) << ")\n";
}

std::string ioctl_failure_text(const char* what, const std::string& detail, int saved) {
    std::string text = std::string("evasion: ") + what;
    if (!detail.empty()) {
        text += " '" + detail + "'";
    }
    text += " failed (errno=" + std::to_string(saved) + ": " + std::strerror(saved) + ")";
    return text;
}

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

std::string profile_path() {
    return (kagami::runtime_data_dir() / "stealth.profile").string();
}

bool control_plane_ready(std::string& error) {
    const auto version = ::kagami::kasumi::version_info();
    if (version.status == ::kagami::kasumi::Status::Available)
        return true;
    error = "Kasumi Next control plane is unavailable";
    if (version.last_errno != 0) {
        error += " (errno=" + std::to_string(version.last_errno) + ": " +
                 std::strerror(version.last_errno) + ")";
    }
    return false;
}

bool load_profile(JsonValue& root, bool default_if_missing, std::string& error) {
    const std::string path = profile_path();
    std::error_code ec;
    const bool exists = std::filesystem::exists(path, ec);
    if (ec) {
        error = "cannot inspect profile " + path + ": " + ec.message();
        return false;
    }
    if (!exists) {
        if (!default_if_missing) {
            error = "profile does not exist: " + path;
            return false;
        }
        evasion_profile_default(root);
        return true;
    }
    std::string text;
    if (!read_text_file(path, text)) {
        error = "cannot open profile: " + path;
        return false;
    }
    if (!parse_json(text, root, error)) {
        error = "invalid JSON in profile " + path + ": " + error;
        return false;
    }
    if (!evasion_profile_validate(root, error)) {
        error = "invalid profile " + path + ": " + error;
        return false;
    }
    return true;
}

bool save_profile(const JsonValue& root, std::string& error) {
    const std::string path = profile_path();
    if (!kagami::write_file_atomic(path, evasion_profile_serialize(root), error)) {
        error = "cannot save profile " + path + ": " + error;
        return false;
    }
    return true;
}

std::string default_masked_comm(const std::string& masked) {
    // Keep in sync with KSM_CAMO_DEFAULT_COMM in kasumi-next.
    return masked.empty() ? std::string("kworker/0:2") : masked;
}

// Removes every kernel entry for one (uid, original_comm) key. The kernel list
// has no replace ioctl, so a repeated add must clear old copies first.
bool remove_kernel_camo(uid_t uid, const std::string& original_comm, std::string& error) {
    for (;;) {
        errno = 0;
        if (del_camo_rule(uid, original_comm))
            continue;
        const int saved = errno != 0 ? errno : EIO;
        if (saved == ENOENT)
            return true;
        error = ioctl_failure_text("del_camo_rule", original_comm, saved);
        return false;
    }
}

}  // namespace

bool apply_evasion_profile(const std::string& path) {
    std::string text;
    if (!read_text_file(path, text)) {
        std::cerr << "evasion: cannot open profile: " << path << "\n";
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
    if (!evasion_profile_validate(root, error)) {
        std::cerr << "evasion: invalid profile: " << error << "\n";
        return false;
    }

    // Process camouflage rules
    if (const JsonValue* camo_rules = array_member(root, "camo_rules")) {
        for (const JsonValue& rule : camo_rules->array_value) {
            const std::int32_t uid = s32_member(rule, "uid", 0);
            const std::string orig = string_member(rule, "orig_comm");
            const std::string mask = default_masked_comm(string_member(rule, "masked_comm"));
            while (del_camo_rule(static_cast<uid_t>(uid), orig)) {
            }
            if (!set_camo_rule(static_cast<uid_t>(uid), orig, mask)) {
                report_ioctl_failure("set_camo_rule", orig);
                return false;
            }
        }
    }

    // Property spoofing rules
    if (const JsonValue* prop_rules = array_member(root, "property_rules")) {
        for (const JsonValue& rule : prop_rules->array_value) {
            const std::string name = string_member(rule, "name");
            const std::string value = string_member(rule, "value");
            const std::uint32_t flags = u32_member(rule, "flags", 0);
            if (!set_property_rule(name, value, flags)) {
                report_ioctl_failure("set_property_rule", name);
                return false;
            }
        }
    }

    // Whiteout paths
    if (const JsonValue* whiteouts = array_member(root, "whiteouts")) {
        for (const JsonValue& path : whiteouts->array_value) {
            if (!add_whiteout(path.string_value)) {
                report_ioctl_failure("add_whiteout", path.string_value);
                return false;
            }
        }
    }

    // statx policy
    if (const JsonValue* statx = object_member(root, "statx_policy")) {
        if (!set_statx_policy(bool_member(*statx, "clear_mount_root", false),
                              bool_member(*statx, "clear_mount_point", false))) {
            report_ioctl_failure("set_statx_policy");
            return false;
        }
    }

    // uname override
    if (const JsonValue* uname = object_member(root, "uname_override")) {
        const std::string sysname = string_member(*uname, "sysname");
        const std::string release = string_member(*uname, "release");
        const std::string version = string_member(*uname, "version");
        const std::string machine = string_member(*uname, "machine");
        if (!set_uname_override(sysname, release, version, machine)) {
            report_ioctl_failure("set_uname_override", sysname);
            return false;
        }
    }

    // cmdline override (optional string)
    if (const JsonValue* cmdline = member(root, "cmdline_override")) {
        if (!set_cmdline_override(cmdline->string_value)) {
            report_ioctl_failure("set_cmdline_override");
            return false;
        }
    }

    return true;
}

bool evasion_profile_json(std::string& out, std::string& error) {
    JsonValue root;
    if (!load_profile(root, true, error))
        return false;
    out = evasion_profile_serialize(root);
    return true;
}

bool evasion_add_camo_rule(std::int32_t uid, const std::string& orig_comm,
                           const std::string& masked_comm, std::string& error) {
    EvasionCamoRule rule{uid, orig_comm, masked_comm};
    JsonValue root;
    if (!load_profile(root, true, error))
        return false;
    EvasionCamoRule previous;
    bool replaced = false;
    if (!evasion_profile_put_camo(root, rule, previous, replaced, error))
        return false;
    if (!control_plane_ready(error))
        return false;
    const uid_t target = static_cast<uid_t>(uid);
    if (!remove_kernel_camo(target, orig_comm, error))
        return false;
    errno = 0;
    if (!set_camo_rule(target, orig_comm, masked_comm)) {
        const int saved = errno != 0 ? errno : EIO;
        if (replaced)
            (void)set_camo_rule(target, orig_comm, default_masked_comm(previous.masked_comm));
        error = ioctl_failure_text("set_camo_rule", orig_comm, saved);
        return false;
    }
    if (!save_profile(root, error)) {
        (void)remove_kernel_camo(target, orig_comm, error);
        if (replaced)
            (void)set_camo_rule(target, orig_comm, default_masked_comm(previous.masked_comm));
        return false;
    }
    error.clear();
    return true;
}

bool evasion_remove_camo_rule(std::int32_t uid, const std::string& orig_comm,
                              std::string& error) {
    JsonValue root;
    if (!load_profile(root, true, error))
        return false;
    EvasionCamoRule removed;
    if (!evasion_profile_take_camo(root, uid, orig_comm, removed, error))
        return false;
    if (!control_plane_ready(error))
        return false;
    const uid_t target = static_cast<uid_t>(uid);
    if (!remove_kernel_camo(target, orig_comm, error))
        return false;
    if (!save_profile(root, error)) {
        (void)set_camo_rule(target, orig_comm, default_masked_comm(removed.masked_comm));
        return false;
    }
    error.clear();
    return true;
}

bool evasion_add_property_rule(const std::string& name, const std::string& value,
                               std::uint32_t flags, std::string& error) {
    EvasionPropertyRule rule{name, value, flags};
    JsonValue root;
    if (!load_profile(root, true, error))
        return false;
    EvasionPropertyRule previous;
    bool replaced = false;
    if (!evasion_profile_put_property(root, rule, previous, replaced, error))
        return false;
    if (!control_plane_ready(error))
        return false;
    errno = 0;
    if (!set_property_rule(name, value, flags)) {
        const int saved = errno != 0 ? errno : EIO;
        error = ioctl_failure_text("set_property_rule", name, saved);
        return false;
    }
    if (!save_profile(root, error)) {
        if (replaced)
            (void)set_property_rule(previous.name, previous.value, previous.flags);
        else
            (void)del_property_rule(name);
        return false;
    }
    error.clear();
    return true;
}

bool evasion_remove_property_rule(const std::string& name, std::string& error) {
    JsonValue root;
    if (!load_profile(root, true, error))
        return false;
    EvasionPropertyRule removed;
    if (!evasion_profile_take_property(root, name, removed, error))
        return false;
    if (!control_plane_ready(error))
        return false;
    errno = 0;
    if (!del_property_rule(name)) {
        const int saved = errno != 0 ? errno : EIO;
        if (saved != ENOENT) {
            error = ioctl_failure_text("del_property_rule", name, saved);
            return false;
        }
    }
    if (!save_profile(root, error)) {
        (void)set_property_rule(removed.name, removed.value, removed.flags);
        return false;
    }
    error.clear();
    return true;
}

bool evasion_apply_property_preset(std::string& error) {
    JsonValue root;
    if (!load_profile(root, true, error))
        return false;
    struct Applied {
        EvasionPropertyRule rule;
        EvasionPropertyRule previous;
        bool replaced = false;
    };
    std::vector<Applied> applied;
    const auto rollback = [&]() {
        for (auto it = applied.rbegin(); it != applied.rend(); ++it) {
            if (it->replaced)
                (void)set_property_rule(it->previous.name, it->previous.value,
                                        it->previous.flags);
            else
                (void)del_property_rule(it->rule.name);
        }
    };
    for (const auto& rule : evasion_general_property_preset()) {
        Applied change;
        change.rule = rule;
        if (!evasion_profile_put_property(root, rule, change.previous, change.replaced,
                                          error)) {
            rollback();
            return false;
        }
        applied.push_back(std::move(change));
    }
    if (!control_plane_ready(error)) {
        rollback();
        return false;
    }
    for (const auto& change : applied) {
        errno = 0;
        if (!set_property_rule(change.rule.name, change.rule.value, change.rule.flags)) {
            const int saved = errno != 0 ? errno : EIO;
            rollback();
            error = ioctl_failure_text("set_property_rule", change.rule.name, saved);
            return false;
        }
    }
    if (!save_profile(root, error)) {
        rollback();
        return false;
    }
    error.clear();
    return true;
}

bool evasion_add_whiteout_rule(const std::string& path, std::string& error) {
    std::string normalized;
    std::string path_error;
    if (!core::normalize_rule_path(path, kEvasionWhiteoutPathMax, normalized, path_error)) {
        error = "invalid whiteout path: " + path_error;
        return false;
    }
    JsonValue root;
    if (!load_profile(root, true, error))
        return false;
    bool replaced = false;
    if (!evasion_profile_put_whiteout(root, normalized, replaced, error))
        return false;
    const auto& clean_path = normalized;
    if (!control_plane_ready(error))
        return false;
    errno = 0;
    if (!add_whiteout(clean_path)) {
        const int saved = errno != 0 ? errno : EIO;
        error = ioctl_failure_text("add_whiteout", clean_path, saved);
        return false;
    }
    if (!save_profile(root, error)) {
        if (!replaced)
            (void)del_whiteout(clean_path);
        return false;
    }
    error.clear();
    return true;
}

bool evasion_remove_whiteout_rule(const std::string& path, std::string& error) {
    JsonValue root;
    if (!load_profile(root, true, error))
        return false;
    bool removed = false;
    if (!evasion_profile_take_whiteout(root, path, removed, error))
        return false;
    if (!control_plane_ready(error))
        return false;
    errno = 0;
    if (!del_whiteout(path)) {
        const int saved = errno != 0 ? errno : EIO;
        if (saved != ENOENT) {
            error = ioctl_failure_text("del_whiteout", path, saved);
            return false;
        }
    }
    if (!save_profile(root, error)) {
        (void)add_whiteout(path);
        return false;
    }
    error.clear();
    return true;
}

bool clear_evasion_rules() {
    // The kernel exposes per-rule delete ioctls but no bulk clear or rule
    // enumeration for evasion rules. Never report success without an action.
    std::cerr << "evasion: clear is not supported by the kernel; remove rules individually\n";
    return false;
}

}  // namespace kagami::mount::kasumi
