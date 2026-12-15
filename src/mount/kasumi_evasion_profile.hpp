// SPDX-License-Identifier: Apache-2.0 OR GPL-2.0
/*
 * Kagami Mount Lab - stealth.profile document helpers
 *
 * Pure JSON operations for the persisted evasion profile. The CLI layer
 * combines these helpers with ioctl calls; this module has no kernel or file
 * system side effects so it can be tested on a host build.
 */
#pragma once

#include "core/json_value.hpp"

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace kagami::mount::kasumi {

// Limits from include/kagami/kasumi_uapi.h, excluding the terminating NUL.
inline constexpr std::size_t kEvasionCommMax = 15;
inline constexpr std::size_t kEvasionPropertyNameMax = 127;
inline constexpr std::size_t kEvasionPropertyValueMax = 91;
inline constexpr std::size_t kEvasionUnameFieldMax = 64;
inline constexpr std::size_t kEvasionCmdlineMax = 2047;
inline constexpr std::size_t kEvasionWhiteoutPathMax = 255;
inline constexpr std::uint32_t kEvasionPropertyFlagPrefix = 0x02;

struct EvasionCamoRule {
    std::int32_t uid = 0;
    std::string original_comm;
    std::string masked_comm;
};

struct EvasionPropertyRule {
    std::string name;
    std::string value;
    std::uint32_t flags = 0;
};

// Creates and validates the three rule arrays used by the WebUI and CLI.
void evasion_profile_default(JsonValue& root);

// Accepts absent keys and unknown keys, but rejects malformed field types.
bool evasion_profile_validate(const JsonValue& root, std::string& error);

bool evasion_profile_valid_uid(std::int32_t uid, std::string& error);
bool evasion_profile_valid_comm(const std::string& value, std::string& error);
bool evasion_profile_valid_property_name(const std::string& value, std::string& error);
bool evasion_profile_valid_property_value(const std::string& value, std::string& error);
bool evasion_profile_valid_whiteout_path(const std::string& value, std::string& error);

// Default property spoof values from ZeroMount src/prop/table.rs (GENERAL).
std::vector<EvasionPropertyRule> evasion_general_property_preset();

// Kernel and persistence hooks for applying the property preset. Rollback
// only touches rules whose set_property call succeeded. If rollback itself
// fails, the original error is kept and the affected property names are added.
struct EvasionPropertyApplyOps {
    bool (*control_plane_ready)(std::string& error, void* context) = nullptr;
    bool (*set_property)(const EvasionPropertyRule& rule, std::string& error, void* context) = nullptr;
    bool (*delete_property)(const EvasionPropertyRule& rule, std::string& error, void* context) =
        nullptr;
    bool (*save_profile)(const JsonValue& root, std::string& error, void* context) = nullptr;
    void* context = nullptr;
};

bool evasion_profile_apply_property_preset(JsonValue& root, const EvasionPropertyApplyOps& ops,
                                           std::string& error);

// Adds or replaces one rule. previous is filled when an existing entry with
// the same kernel key was replaced.
bool evasion_profile_put_camo(JsonValue& root, const EvasionCamoRule& rule,
                              EvasionCamoRule& previous, bool& replaced,
                              std::string& error);
bool evasion_profile_take_camo(JsonValue& root, std::int32_t uid,
                               const std::string& original_comm, EvasionCamoRule& removed,
                               std::string& error);
bool evasion_profile_put_property(JsonValue& root, const EvasionPropertyRule& rule,
                                  EvasionPropertyRule& previous, bool& replaced,
                                  std::string& error);
bool evasion_profile_take_property(JsonValue& root, const std::string& name,
                                   EvasionPropertyRule& removed, std::string& error);
bool evasion_profile_put_whiteout(JsonValue& root, const std::string& path, bool& replaced,
                                  std::string& error);
bool evasion_profile_take_whiteout(JsonValue& root, const std::string& path, bool& removed,
                                   std::string& error);

std::string evasion_profile_serialize(const JsonValue& root);

}  // namespace kagami::mount::kasumi
