#include "mount/kasumi_evasion_profile.hpp"

#include <algorithm>
#include <cassert>
#include <string>
#include <vector>

using namespace kagami;
using namespace kagami::mount::kasumi;

struct PresetHarness {
    bool ready = true;
    bool save_ok = true;
    std::size_t fail_set_at = static_cast<std::size_t>(-1);
    std::string fail_delete;
    std::size_t set_attempts = 0;
    std::vector<std::string> sets;
    std::vector<std::string> deletes;
    bool save_called = false;
};

bool harness_ready(std::string& error, void* context) {
    auto* harness = static_cast<PresetHarness*>(context);
    if (harness->ready)
        return true;
    error = "control plane unavailable";
    return false;
}

bool harness_set(const EvasionPropertyRule& rule, std::string& error, void* context) {
    auto* harness = static_cast<PresetHarness*>(context);
    const std::size_t attempt = harness->set_attempts++;
    if (attempt == harness->fail_set_at) {
        error = "injected set failure";
        return false;
    }
    harness->sets.push_back(rule.name + "=" + rule.value);
    return true;
}

bool harness_delete(const EvasionPropertyRule& rule, std::string& error, void* context) {
    auto* harness = static_cast<PresetHarness*>(context);
    harness->deletes.push_back(rule.name);
    if (rule.name == harness->fail_delete) {
        error = "injected delete failure";
        return false;
    }
    return true;
}

bool harness_save(const JsonValue&, std::string& error, void* context) {
    auto* harness = static_cast<PresetHarness*>(context);
    harness->save_called = true;
    if (harness->save_ok)
        return true;
    error = "injected save failure";
    return false;
}

int main() {
    JsonValue profile;
    evasion_profile_default(profile);
    std::string error;

    assert(evasion_profile_validate(profile, error));
    EvasionCamoRule camo{10123, "com.example.bro", "kworker/0:2"};
    EvasionCamoRule previous;
    bool replaced = false;
    assert(evasion_profile_put_camo(profile, camo, previous, replaced, error) && !replaced);
    camo.masked_comm = "kworker/0:7";
    assert(evasion_profile_put_camo(profile, camo, previous, replaced, error) && replaced);
    assert(previous.masked_comm == "kworker/0:2");
    assert(profile.object_value.at("camo_rules").array_value.size() == 1);

    // The schema limits mirror the kernel structures.
    EvasionCamoRule too_long{0, "1234567890123456", "kworker/0:2"};
    assert(!evasion_profile_put_camo(profile, too_long, previous, replaced, error));
    assert(!error.empty());
    assert(!evasion_profile_valid_uid(-2, error));
    error.clear();
    assert(evasion_profile_valid_uid(-1, error));

    EvasionPropertyRule property{"ro.debuggable", "0", 0};
    EvasionPropertyRule previous_property;
    assert(evasion_profile_put_property(profile, property, previous_property, replaced, error));
    property.value = "1";
    assert(evasion_profile_put_property(profile, property, previous_property, replaced, error) &&
           replaced && previous_property.value == "0");
    EvasionPropertyRule invalid_property{"", "0", 0};
    assert(!evasion_profile_put_property(profile, invalid_property, previous_property, replaced,
                                         error));
    invalid_property = {"ro.test", "0", 1};
    assert(!evasion_profile_put_property(profile, invalid_property, previous_property, replaced,
                                         error));
    invalid_property = {"ro.test", std::string(92, 'v'), 0};
    assert(!evasion_profile_put_property(profile, invalid_property, previous_property, replaced,
                                         error));

    bool put_replaced = false;
    assert(evasion_profile_put_whiteout(profile, "/system/etc/hosts", put_replaced, error) &&
           !put_replaced);
    assert(evasion_profile_put_whiteout(profile, "/system/etc/hosts", put_replaced, error) &&
           put_replaced);
    assert(profile.object_value.at("whiteouts").array_value.size() == 1);
    assert(!evasion_profile_put_whiteout(profile, "relative/path", put_replaced, error));
    assert(!evasion_profile_put_whiteout(profile, "/system/../etc", put_replaced, error));
    assert(!evasion_profile_put_whiteout(profile, "/", put_replaced, error));
    assert(!evasion_profile_put_whiteout(profile, "/" + std::string(255, 'a'), put_replaced,
                                         error));

    // ZeroMount general property preset values are valid and replace existing
    // rules without duplicating names in the profile.
    EvasionPropertyRule preset_previous;
    bool preset_replaced = false;
    std::size_t previous_count = profile.object_value.at("property_rules").array_value.size();
    for (const auto& preset_rule : evasion_general_property_preset()) {
        assert(evasion_profile_put_property(profile, preset_rule, preset_previous,
                                            preset_replaced, error));
        if (preset_rule.name != "ro.debuggable")
            ++previous_count;
    }
    assert(profile.object_value.at("property_rules").array_value.size() == previous_count);
    assert(evasion_profile_put_property(profile, {"ro.debuggable", "0", 0}, preset_previous,
                                        preset_replaced, error));
    assert(profile.object_value.at("property_rules").array_value.size() == previous_count);

    // Serialized output parses back and remains valid.
    const std::string text = evasion_profile_serialize(profile);
    JsonValue parsed;
    assert(parse_json(text, parsed, error));
    assert(evasion_profile_validate(parsed, error));
    EvasionPropertyRule removed_property;
    bool removed_whiteout = false;
    EvasionCamoRule removed_camo;
    assert(evasion_profile_take_property(parsed, "ro.debuggable", removed_property, error));
    assert(removed_property.value == "0");
    assert(evasion_profile_take_whiteout(parsed, "/system/etc/hosts", removed_whiteout, error) &&
           removed_whiteout);
    assert(evasion_profile_take_camo(parsed, 10123, "com.example.bro", removed_camo, error));
    assert(!evasion_profile_take_camo(parsed, 10123, "com.example.bro", removed_camo, error));
    assert(parsed.object_value.at("camo_rules").array_value.empty());

    // Malformed fields and containers are rejected with a reason.
    JsonValue bad;
    assert(parse_json(R"({"camo_rules":[{"orig_comm":""}]})", bad, error));
    assert(!evasion_profile_validate(bad, error) && error.find("orig_comm") != std::string::npos);
    assert(parse_json(R"({"property_rules":{}})", bad, error));
    assert(!evasion_profile_validate(bad, error));
    assert(parse_json(R"({"whiteouts":["rel"]})", bad, error));
    assert(!evasion_profile_validate(bad, error));
    assert(parse_json(R"({"cmdline_override":5})", bad, error));
    assert(!evasion_profile_validate(bad, error));
    assert(parse_json(R"({"statx_policy":{"clear_mount_root":"yes"}})", bad, error));
    assert(!evasion_profile_validate(bad, error));
    assert(parse_json(std::string("{\"uname_override\":{\"release\":\"") +
                          std::string(65, 'x') + "\"}}",
                      bad, error));
    assert(!evasion_profile_validate(bad, error));
    assert(parse_json(R"({"camo_rules":[{"uid":-1,"orig_comm":"x"}],"extra":true})", bad, error));
    assert(evasion_profile_validate(bad, error));

    // Property preset rollback only touches rules actually applied.
    const auto preset = evasion_general_property_preset();
    const auto profile_with_existing = [&]() {
        JsonValue preset_profile;
        evasion_profile_default(preset_profile);
        EvasionPropertyRule old_rule{"ro.debuggable", "1", 0};
        EvasionPropertyRule old_previous;
        bool old_replaced = false;
        assert(evasion_profile_put_property(preset_profile, old_rule, old_previous,
                                            old_replaced, error));
        return preset_profile;
    };

    // Incomplete callbacks are rejected before touching the profile or kernel.
    EvasionPropertyApplyOps incomplete_ops{};
    JsonValue incomplete_profile = profile_with_existing();
    error.clear();
    assert(!evasion_profile_apply_property_preset(incomplete_profile, incomplete_ops, error));
    assert(error == "property preset callbacks are incomplete");

    // Control plane failure: no ioctl or delete is sent for unapplied rules.
    PresetHarness not_ready;
    not_ready.ready = false;
    EvasionPropertyApplyOps not_ready_ops{harness_ready, harness_set, harness_delete,
                                          harness_save, &not_ready};
    JsonValue not_ready_profile = profile_with_existing();
    assert(!evasion_profile_apply_property_preset(not_ready_profile, not_ready_ops, error));
    assert(error == "control plane unavailable");
    assert(not_ready.sets.empty() && not_ready.deletes.empty() && !not_ready.save_called);
    assert(not_ready_profile.object_value.at("property_rules").array_value.size() == 1);

    // Set failure on the third rule: delete only the second rule, restore the
    // first rule, and leave all later preset rules untouched.
    PresetHarness set_failure;
    set_failure.fail_set_at = 2;
    EvasionPropertyApplyOps set_ops{harness_ready, harness_set, harness_delete,
                                    harness_save, &set_failure};
    JsonValue set_profile = profile_with_existing();
    assert(!evasion_profile_apply_property_preset(set_profile, set_ops, error));
    assert(error == "injected set failure");
    assert(!set_failure.save_called);
    assert(set_failure.deletes == std::vector<std::string>{"ro.secure"});
    assert(set_failure.sets.size() == 3);
    assert(set_failure.sets[0] == "ro.debuggable=0");
    assert(set_failure.sets[1] == "ro.secure=1");
    assert(set_failure.sets[2] == "ro.debuggable=1");

    // Save failure: roll back every applied rule once.
    PresetHarness save_failure;
    save_failure.save_ok = false;
    EvasionPropertyApplyOps save_ops{harness_ready, harness_set, harness_delete,
                                     harness_save, &save_failure};
    JsonValue save_profile = profile_with_existing();
    assert(!evasion_profile_apply_property_preset(save_profile, save_ops, error));
    assert(error == "injected save failure");
    assert(save_failure.save_called);
    assert(save_failure.sets.size() == preset.size() + 1);
    assert(save_failure.sets.back() == "ro.debuggable=1");
    assert(save_failure.deletes.size() == preset.size() - 1);
    for (const auto& rule : preset) {
        if (rule.name == "ro.debuggable")
            continue;
        assert(count(save_failure.deletes.begin(), save_failure.deletes.end(), rule.name) == 1);
    }

    // Rollback failures are reported with the original error; remaining rules
    // still roll back.
    PresetHarness rollback_failure;
    rollback_failure.save_ok = false;
    rollback_failure.fail_delete = "ro.secure";
    rollback_failure.fail_set_at = preset.size();
    EvasionPropertyApplyOps rollback_failure_ops{harness_ready, harness_set, harness_delete,
                                                 harness_save, &rollback_failure};
    JsonValue rollback_failure_profile = profile_with_existing();
    assert(!evasion_profile_apply_property_preset(rollback_failure_profile,
                                                  rollback_failure_ops, error));
    assert(error == "injected save failure; rollback incomplete for: ro.secure, ro.debuggable");
    assert(rollback_failure.save_called);
    assert(rollback_failure.sets.size() == preset.size());
    assert(rollback_failure.deletes.size() == preset.size() - 1);

    // Success applies all preset rules and saves once.
    PresetHarness success;
    EvasionPropertyApplyOps success_ops{harness_ready, harness_set, harness_delete,
                                        harness_save, &success};
    JsonValue success_profile = profile_with_existing();
    assert(evasion_profile_apply_property_preset(success_profile, success_ops, error));
    assert(error.empty());
    assert(success.save_called && success.sets.size() == preset.size());
    assert(success.deletes.empty());
}
