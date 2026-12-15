#include "mount/kasumi_evasion_profile.hpp"

#include <cassert>
#include <string>

using namespace kagami;
using namespace kagami::mount::kasumi;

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
}
