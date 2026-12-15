#pragma once

#include <sys/types.h>
#include <cstdint>
#include <string>

namespace kagami::mount::kasumi {

// Process Camouflage - mask kasumi process comm as kernel worker
bool set_camo_rule(uid_t uid, const std::string& orig_comm, const std::string& mask_comm);
bool del_camo_rule(uid_t uid, const std::string& orig_comm);

// Property Spoofing - spoof ro.debuggable, build properties
bool set_property_rule(const std::string& name, const std::string& value, std::uint32_t flags = 0);
bool del_property_rule(const std::string& name);

// uname/cmdline spoofing
bool set_uname_override(const std::string& sysname, const std::string& release,
                        const std::string& version = "", const std::string& machine = "");
bool set_cmdline_override(const std::string& cmdline);

// Whiteout - make selected paths ignore module files
bool add_whiteout(const std::string& path);
bool del_whiteout(const std::string& path);

// statx Override - clear STATX_ATTR_MOUNT_ROOT to defeat reconciliation detection
bool set_statx_policy(bool clear_mount_root, bool clear_mount_point = false);

// Feature detection
bool has_evasion_features();

// CLI profile application
bool apply_evasion_profile(const std::string& profile_path);
bool clear_evasion_rules();

// Persisted stealth.profile operations. Each mutation updates the profile file
// and applies the changed rule to the kernel immediately.
bool evasion_profile_json(std::string& out, std::string& error);
bool evasion_add_camo_rule(std::int32_t uid, const std::string& orig_comm,
                           const std::string& masked_comm, std::string& error);
bool evasion_remove_camo_rule(std::int32_t uid, const std::string& orig_comm, std::string& error);
bool evasion_add_property_rule(const std::string& name, const std::string& value,
                               std::uint32_t flags, std::string& error);
bool evasion_remove_property_rule(const std::string& name, std::string& error);
bool evasion_apply_property_preset(std::string& error);
bool evasion_add_whiteout_rule(const std::string& path, std::string& error);
bool evasion_remove_whiteout_rule(const std::string& path, std::string& error);

}  // namespace kagami::mount::kasumi
