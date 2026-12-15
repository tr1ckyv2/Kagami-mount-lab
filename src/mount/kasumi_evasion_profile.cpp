// SPDX-License-Identifier: Apache-2.0 OR GPL-2.0
#include "mount/kasumi_evasion_profile.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <utility>

namespace kagami::mount::kasumi {

namespace {

JsonValue string_value(const std::string& value) {
    JsonValue result;
    result.type = JsonValue::Type::String;
    result.string_value = value;
    return result;
}

JsonValue number_value(double value) {
    JsonValue result;
    result.type = JsonValue::Type::Number;
    result.number_value = value;
    return result;
}

bool json_s32(const JsonValue& value, std::int32_t& out) {
    if (!value.is_number() || !std::isfinite(value.number_value) ||
        value.number_value != std::floor(value.number_value) ||
        value.number_value < -1.0 || value.number_value > 2147483647.0) {
        return false;
    }
    out = static_cast<std::int32_t>(value.number_value);
    return true;
}

bool json_u32(const JsonValue& value, std::uint32_t& out) {
    if (!value.is_number() || !std::isfinite(value.number_value) ||
        value.number_value != std::floor(value.number_value) ||
        value.number_value < 0.0 ||
        value.number_value > std::numeric_limits<std::uint32_t>::max()) {
        return false;
    }
    out = static_cast<std::uint32_t>(value.number_value);
    return true;
}

bool has_control(const std::string& value) {
    return value.find_first_of(std::string("\0\r\n", 3)) != std::string::npos;
}

bool has_parent_reference(const std::string& value) {
    std::size_t start = 0;
    while (start <= value.size()) {
        const auto end = value.find('/', start);
        const auto stop = end == std::string::npos ? value.size() : end;
        if (stop - start == 2 && value.compare(start, 2, "..") == 0)
            return true;
        if (end == std::string::npos)
            break;
        start = end + 1;
    }
    return false;
}

const JsonValue* array_member(const JsonValue& root, const char* key) {
    if (!root.is_object())
        return nullptr;
    const auto* value = root.find(key);
    return value != nullptr && value->is_array() ? value : nullptr;
}

JsonValue* mutable_array(JsonValue& root, const char* key, std::string& error) {
    if (!root.is_object()) {
        error = "profile must be a JSON object";
        return nullptr;
    }
    auto it = root.object_value.find(key);
    if (it == root.object_value.end()) {
        JsonValue array;
        array.type = JsonValue::Type::Array;
        return &root.object_value.emplace(key, std::move(array)).first->second;
    }
    if (!it->second.is_array()) {
        error = std::string(key) + " must be an array";
        return nullptr;
    }
    return &it->second;
}

std::string rule_label(const char* list, std::size_t index) {
    return std::string(list) + "[" + std::to_string(index) + "]";
}

bool validate_camo_rule(const JsonValue& rule, const std::string& label, std::string& error) {
    if (!rule.is_object()) {
        error = label + " must be an object";
        return false;
    }
    if (const auto* uid = rule.find("uid")) {
        std::int32_t parsed = 0;
        if (!json_s32(*uid, parsed) || !evasion_profile_valid_uid(parsed, error)) {
            error = label + ".uid " + (error.empty() ? "must be an integer" : error);
            return false;
        }
    }
    const auto* orig = rule.find("orig_comm");
    if (orig == nullptr || !orig->is_string()) {
        error = label + ".orig_comm must be a string";
        return false;
    }
    if (!evasion_profile_valid_comm(orig->string_value, error)) {
        error = label + ".orig_comm " + error;
        return false;
    }
    if (const auto* masked = rule.find("masked_comm")) {
        if (!masked->is_string()) {
            error = label + ".masked_comm must be a string";
            return false;
        }
        if (!masked->string_value.empty() &&
            !evasion_profile_valid_comm(masked->string_value, error)) {
            error = label + ".masked_comm " + error;
            return false;
        }
    }
    return true;
}

bool validate_property_rule(const JsonValue& rule, const std::string& label,
                            std::string& error) {
    if (!rule.is_object()) {
        error = label + " must be an object";
        return false;
    }
    const auto* name = rule.find("name");
    if (name == nullptr || !name->is_string()) {
        error = label + ".name must be a string";
        return false;
    }
    if (!evasion_profile_valid_property_name(name->string_value, error)) {
        error = label + ".name " + error;
        return false;
    }
    if (const auto* value = rule.find("value")) {
        if (!value->is_string()) {
            error = label + ".value must be a string";
            return false;
        }
        if (!evasion_profile_valid_property_value(value->string_value, error)) {
            error = label + ".value " + error;
            return false;
        }
    }
    if (const auto* flags = rule.find("flags")) {
        std::uint32_t parsed = 0;
        if (!json_u32(*flags, parsed) || (parsed != 0 && parsed != kEvasionPropertyFlagPrefix)) {
            error = label + ".flags must be 0 or 2";
            return false;
        }
    }
    return true;
}

bool validate_whiteout(const JsonValue& value, const std::string& label, std::string& error) {
    if (!value.is_string()) {
        error = label + " must be a string";
        return false;
    }
    if (!evasion_profile_valid_whiteout_path(value.string_value, error)) {
        error = label + " " + error;
        return false;
    }
    return true;
}

bool validate_uname(const JsonValue& uname, std::string& error) {
    if (!uname.is_object()) {
        error = "uname_override must be an object";
        return false;
    }
    for (const char* key : {"sysname", "release", "version", "machine"}) {
        const auto* field = uname.find(key);
        if (field == nullptr)
            continue;
        if (!field->is_string()) {
            error = std::string("uname_override.") + key + " must be a string";
            return false;
        }
        if (field->string_value.size() > kEvasionUnameFieldMax) {
            error = std::string("uname_override.") + key + " exceeds 64 bytes";
            return false;
        }
        if (has_control(field->string_value)) {
            error = std::string("uname_override.") + key + " contains a control character";
            return false;
        }
    }
    return true;
}

bool validate_statx(const JsonValue& statx, std::string& error) {
    if (!statx.is_object()) {
        error = "statx_policy must be an object";
        return false;
    }
    for (const char* key : {"clear_mount_root", "clear_mount_point"}) {
        const auto* field = statx.find(key);
        if (field != nullptr && !field->is_bool()) {
            error = std::string("statx_policy.") + key + " must be a boolean";
            return false;
        }
    }
    return true;
}

std::int32_t member_uid(const JsonValue& rule) {
    std::int32_t uid = 0;
    if (const auto* value = rule.find("uid"))
        (void)json_s32(*value, uid);
    return uid;
}

std::string member_string(const JsonValue& rule, const char* key) {
    const auto* value = rule.find(key);
    return value != nullptr && value->is_string() ? value->string_value : std::string{};
}

std::uint32_t member_u32(const JsonValue& rule, const char* key) {
    std::uint32_t value = 0;
    if (const auto* field = rule.find(key))
        (void)json_u32(*field, value);
    return value;
}

JsonValue camo_object(const EvasionCamoRule& rule) {
    JsonValue object;
    object.type = JsonValue::Type::Object;
    object.object_value.emplace("uid", number_value(static_cast<double>(rule.uid)));
    object.object_value.emplace("orig_comm", string_value(rule.original_comm));
    object.object_value.emplace("masked_comm", string_value(rule.masked_comm));
    return object;
}

JsonValue property_object(const EvasionPropertyRule& rule) {
    JsonValue object;
    object.type = JsonValue::Type::Object;
    object.object_value.emplace("name", string_value(rule.name));
    object.object_value.emplace("value", string_value(rule.value));
    object.object_value.emplace("flags", number_value(static_cast<double>(rule.flags)));
    return object;
}

}  // namespace

void evasion_profile_default(JsonValue& root) {
    root = JsonValue{};
    root.type = JsonValue::Type::Object;
    for (const char* key : {"camo_rules", "property_rules", "whiteouts"}) {
        JsonValue array;
        array.type = JsonValue::Type::Array;
        root.object_value.emplace(key, std::move(array));
    }
}

std::vector<EvasionPropertyRule> evasion_general_property_preset() {
    return {
        {"ro.debuggable", "0", 0},
        {"ro.secure", "1", 0},
        {"ro.build.type", "user", 0},
        {"ro.build.tags", "release-keys", 0},
        {"ro.boot.vbmeta.device_state", "locked", 0},
        {"ro.boot.verifiedbootstate", "green", 0},
        {"ro.boot.flash.locked", "1", 0},
        {"ro.boot.veritymode", "enforcing", 0},
        {"ro.adb.secure", "1", 0},
        {"ro.crypto.state", "encrypted", 0},
        {"ro.force.debuggable", "0", 0},
        {"ro.kernel.qemu", "", 0},
        {"ro.secureboot.lockstate", "locked", 0},
        {"ro.is_ever_orange", "0", 0},
        {"ro.bootmode", "normal", 0},
        {"ro.bootimage.build.tags", "release-keys", 0},
        {"vendor.boot.vbmeta.device_state", "locked", 0},
        {"vendor.boot.verifiedbootstate", "green", 0},
        {"ro.boot.realme.lockstate", "1", 0},
        {"ro.boot.realmebootstate", "green", 0},
        {"ro.boot.verifiedbooterror", "", 0},
        {"ro.boot.veritymode.managed", "yes", 0},
        {"ro.boot.vbmeta.hash_alg", "sha256", 0},
        {"ro.boot.vbmeta.avb_version", "1.3", 0},
        {"ro.boot.vbmeta.invalidate_on_error", "yes", 0},
        {"sys.oem_unlock_allowed", "0", 0},
        {"ro.vendor.boot.warranty_bit", "0", 0},
        {"ro.vendor.warranty_bit", "0", 0},
        {"ro.boot.warranty_bit", "0", 0},
        {"ro.warranty_bit", "0", 0},
    };
}

bool evasion_profile_valid_uid(std::int32_t uid, std::string& error) {
    if (uid < -1) {
        error = "must be -1 or a non-negative UID";
        return false;
    }
    return true;
}

bool evasion_profile_valid_comm(const std::string& value, std::string& error) {
    if (value.empty()) {
        error = "is required";
        return false;
    }
    if (value.size() > kEvasionCommMax) {
        error = "exceeds 15 bytes";
        return false;
    }
    if (has_control(value)) {
        error = "contains a control character";
        return false;
    }
    return true;
}

bool evasion_profile_valid_property_name(const std::string& value, std::string& error) {
    if (value.empty()) {
        error = "is required";
        return false;
    }
    if (value.size() > kEvasionPropertyNameMax) {
        error = "exceeds 127 bytes";
        return false;
    }
    if (has_control(value)) {
        error = "contains a control character";
        return false;
    }
    return true;
}

bool evasion_profile_valid_property_value(const std::string& value, std::string& error) {
    if (value.size() > kEvasionPropertyValueMax) {
        error = "exceeds 91 bytes";
        return false;
    }
    if (has_control(value)) {
        error = "contains a control character";
        return false;
    }
    return true;
}

bool evasion_profile_valid_whiteout_path(const std::string& value, std::string& error) {
    if (value.empty()) {
        error = "is required";
        return false;
    }
    if (value.size() > kEvasionWhiteoutPathMax) {
        error = "exceeds 255 bytes";
        return false;
    }
    if (value.front() != '/') {
        error = "must be an absolute path";
        return false;
    }
    if (has_control(value)) {
        error = "contains a control character";
        return false;
    }
    if (has_parent_reference(value)) {
        error = "must not contain '..'";
        return false;
    }
    if (value == "/") {
        error = "must not be the root directory";
        return false;
    }
    return true;
}

bool evasion_profile_validate(const JsonValue& root, std::string& error) {
    if (!root.is_object()) {
        error = "profile must be a JSON object";
        return false;
    }
    if (const auto* camo = array_member(root, "camo_rules")) {
        for (std::size_t i = 0; i < camo->array_value.size(); ++i) {
            if (!validate_camo_rule(camo->array_value[i], rule_label("camo_rules", i), error))
                return false;
        }
    } else if (root.find("camo_rules") != nullptr) {
        error = "camo_rules must be an array";
        return false;
    }
    if (const auto* props = array_member(root, "property_rules")) {
        for (std::size_t i = 0; i < props->array_value.size(); ++i) {
            if (!validate_property_rule(props->array_value[i], rule_label("property_rules", i),
                                        error))
                return false;
        }
    } else if (root.find("property_rules") != nullptr) {
        error = "property_rules must be an array";
        return false;
    }
    if (const auto* whiteouts = array_member(root, "whiteouts")) {
        for (std::size_t i = 0; i < whiteouts->array_value.size(); ++i) {
            if (!validate_whiteout(whiteouts->array_value[i], rule_label("whiteouts", i), error))
                return false;
        }
    } else if (root.find("whiteouts") != nullptr) {
        error = "whiteouts must be an array";
        return false;
    }
    if (const auto* uname = root.find("uname_override")) {
        if (!validate_uname(*uname, error))
            return false;
    }
    if (const auto* statx = root.find("statx_policy")) {
        if (!validate_statx(*statx, error))
            return false;
    }
    if (const auto* cmdline = root.find("cmdline_override")) {
        if (!cmdline->is_string()) {
            error = "cmdline_override must be a string";
            return false;
        }
        if (cmdline->string_value.size() > kEvasionCmdlineMax) {
            error = "cmdline_override exceeds 2047 bytes";
            return false;
        }
        if (cmdline->string_value.find('\0') != std::string::npos) {
            error = "cmdline_override contains a NUL character";
            return false;
        }
    }
    return true;
}

bool evasion_profile_put_camo(JsonValue& root, const EvasionCamoRule& rule,
                              EvasionCamoRule& previous, bool& replaced, std::string& error) {
    replaced = false;
    previous = {};
    if (!evasion_profile_valid_uid(rule.uid, error))
        return false;
    if (!evasion_profile_valid_comm(rule.original_comm, error))
        return false;
    if (!evasion_profile_valid_comm(rule.masked_comm, error))
        return false;
    auto* rules = mutable_array(root, "camo_rules", error);
    if (rules == nullptr)
        return false;
    for (auto& entry : rules->array_value) {
        if (!entry.is_object() || member_uid(entry) != rule.uid ||
            member_string(entry, "orig_comm") != rule.original_comm) {
            continue;
        }
        previous.uid = rule.uid;
        previous.original_comm = rule.original_comm;
        previous.masked_comm = member_string(entry, "masked_comm");
        entry = camo_object(rule);
        replaced = true;
        return true;
    }
    rules->array_value.push_back(camo_object(rule));
    return true;
}

bool evasion_profile_take_camo(JsonValue& root, std::int32_t uid,
                               const std::string& original_comm, EvasionCamoRule& removed,
                               std::string& error) {
    if (!evasion_profile_valid_uid(uid, error))
        return false;
    if (!evasion_profile_valid_comm(original_comm, error))
        return false;
    auto* rules = mutable_array(root, "camo_rules", error);
    if (rules == nullptr)
        return false;
    for (auto it = rules->array_value.begin(); it != rules->array_value.end(); ++it) {
        if (!it->is_object() || member_uid(*it) != uid ||
            member_string(*it, "orig_comm") != original_comm) {
            continue;
        }
        removed.uid = uid;
        removed.original_comm = original_comm;
        removed.masked_comm = member_string(*it, "masked_comm");
        rules->array_value.erase(it);
        return true;
    }
    error = "camouflage rule was not found in the profile";
    return false;
}

bool evasion_profile_put_property(JsonValue& root, const EvasionPropertyRule& rule,
                                  EvasionPropertyRule& previous, bool& replaced,
                                  std::string& error) {
    replaced = false;
    previous = {};
    if (!evasion_profile_valid_property_name(rule.name, error))
        return false;
    if (!evasion_profile_valid_property_value(rule.value, error))
        return false;
    if (rule.flags != 0 && rule.flags != kEvasionPropertyFlagPrefix) {
        error = "property flags must be 0 or 2";
        return false;
    }
    auto* rules = mutable_array(root, "property_rules", error);
    if (rules == nullptr)
        return false;
    for (auto& entry : rules->array_value) {
        if (!entry.is_object() || member_string(entry, "name") != rule.name)
            continue;
        previous.name = rule.name;
        previous.value = member_string(entry, "value");
        previous.flags = member_u32(entry, "flags");
        entry = property_object(rule);
        replaced = true;
        return true;
    }
    rules->array_value.push_back(property_object(rule));
    return true;
}

bool evasion_profile_take_property(JsonValue& root, const std::string& name,
                                   EvasionPropertyRule& removed, std::string& error) {
    if (!evasion_profile_valid_property_name(name, error))
        return false;
    auto* rules = mutable_array(root, "property_rules", error);
    if (rules == nullptr)
        return false;
    for (auto it = rules->array_value.begin(); it != rules->array_value.end(); ++it) {
        if (!it->is_object() || member_string(*it, "name") != name)
            continue;
        removed.name = name;
        removed.value = member_string(*it, "value");
        removed.flags = member_u32(*it, "flags");
        rules->array_value.erase(it);
        return true;
    }
    error = "property rule was not found in the profile";
    return false;
}

bool evasion_profile_put_whiteout(JsonValue& root, const std::string& path, bool& replaced,
                                  std::string& error) {
    replaced = false;
    if (!evasion_profile_valid_whiteout_path(path, error))
        return false;
    auto* rules = mutable_array(root, "whiteouts", error);
    if (rules == nullptr)
        return false;
    for (const auto& entry : rules->array_value) {
        if (entry.is_string() && entry.string_value == path) {
            replaced = true;
            return true;
        }
    }
    rules->array_value.push_back(string_value(path));
    return true;
}

bool evasion_profile_take_whiteout(JsonValue& root, const std::string& path, bool& removed,
                                   std::string& error) {
    removed = false;
    if (!evasion_profile_valid_whiteout_path(path, error))
        return false;
    auto* rules = mutable_array(root, "whiteouts", error);
    if (rules == nullptr)
        return false;
    const auto it = std::find_if(rules->array_value.begin(), rules->array_value.end(),
                                 [&](const JsonValue& entry) {
                                     return entry.is_string() && entry.string_value == path;
                                 });
    if (it == rules->array_value.end()) {
        error = "whiteout rule was not found in the profile";
        return false;
    }
    rules->array_value.erase(it);
    removed = true;
    return true;
}

bool evasion_profile_apply_property_preset(JsonValue& root, const EvasionPropertyApplyOps& ops,
                                           std::string& error) {
    if (ops.control_plane_ready == nullptr || ops.set_property == nullptr ||
        ops.delete_property == nullptr || ops.save_profile == nullptr) {
        error = "property preset callbacks are incomplete";
        return false;
    }
    if (!ops.control_plane_ready(error, ops.context))
        return false;

    struct Change {
        EvasionPropertyRule rule;
        EvasionPropertyRule previous;
        bool replaced = false;
    };
    const auto preset = evasion_general_property_preset();
    std::vector<Change> pending;
    pending.reserve(preset.size());
    for (const auto& rule : preset) {
        Change change;
        change.rule = rule;
        if (!evasion_profile_put_property(root, rule, change.previous, change.replaced,
                                          error))
            return false;
        pending.push_back(std::move(change));
    }

    std::size_t applied_count = 0;
    const auto rollback = [&]() {
        std::string failed;
        for (std::size_t i = applied_count; i > 0; --i) {
            const auto& change = pending[i - 1];
            std::string rollback_error;
            bool restored = false;
            if (change.replaced) {
                restored = ops.set_property(change.previous, rollback_error, ops.context);
            } else {
                restored = ops.delete_property(change.rule, rollback_error, ops.context);
            }
            if (!restored) {
                if (!failed.empty())
                    failed += ", ";
                failed += change.rule.name;
            }
        }
        if (!failed.empty())
            error += "; rollback incomplete for: " + failed;
    };
    for (const auto& change : pending) {
        std::string set_error;
        if (!ops.set_property(change.rule, set_error, ops.context)) {
            error = set_error.empty() ? "set_property_rule failed" : set_error;
            rollback();
            return false;
        }
        ++applied_count;
    }
    if (!ops.save_profile(root, error, ops.context)) {
        if (error.empty())
            error = "cannot save profile";
        rollback();
        return false;
    }
    error.clear();
    return true;
}

std::string evasion_profile_serialize(const JsonValue& root) {
    return stringify_json(root, 2) + "\n";
}

}  // namespace kagami::mount::kasumi
