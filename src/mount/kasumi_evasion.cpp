// SPDX-License-Identifier: Apache-2.0 OR GPL-2.0
/*
 * Kagami Mount Lab - Kasumi Next Hiding & Evasion Wrappers
 *
 * Wraps the ioctl calls for the new evasion subsystems added in
 * kasumi-next commit 77d92f8 (NoMount Suite / ZeroMount inspired).
 *
 * Author: tr1ckyv2 (Kagami integration)
 */
#include "mount/kasumi_evasion.hpp"
#include "kagami/kasumi_client.hpp"
#include "kagami/kasumi_uapi.h"

#include <fcntl.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include <algorithm>
#include <cerrno>
#include <cstring>
#include <string>
#include <vector>

namespace kagami::mount::kasumi {

namespace {

int get_control_fd() {
    // The client owns the connection: it opens the anonymous control fd on
    // first use and keeps it for the persistent-connection case. Returns -1
    // with errno set when the running kernel exposes no control plane.
    return kagami::kasumi::control_fd();
}

bool invoke_ioctl(int request, void* arg = nullptr) {
    const int fd = get_control_fd();
    if (fd < 0) {
        return false;
    }
    return ioctl(fd, request, arg) == 0;
}

void strscpy_safe(char* dest, const std::string& src, size_t max_len) {
    const size_t len = std::min(src.size(), max_len - 1);
    std::memcpy(dest, src.c_str(), len);
    dest[len] = '\0';
}

}  // anonymous namespace

bool set_camo_rule(uid_t uid, const std::string& orig_comm, const std::string& mask_comm) {
    struct kasumi_camo_rule rule = {};
    rule.target_uid = static_cast<__s32>(uid);
    strscpy_safe(rule.original_comm, orig_comm, sizeof(rule.original_comm));
    strscpy_safe(rule.masked_comm, mask_comm, sizeof(rule.masked_comm));
    return invoke_ioctl(KSM_IOC_SET_CAMO_RULE, &rule);
}

bool del_camo_rule(uid_t uid, const std::string& orig_comm) {
    struct kasumi_camo_rule rule = {};
    rule.target_uid = static_cast<__s32>(uid);
    strscpy_safe(rule.original_comm, orig_comm, sizeof(rule.original_comm));
    return invoke_ioctl(KSM_IOC_DEL_CAMO_RULE, &rule);
}

bool set_property_rule(const std::string& name, const std::string& value, std::uint32_t flags) {
    struct kasumi_property_rule rule = {};
    rule.flags = flags;
    strscpy_safe(rule.name, name, KSM_PROP_NAME_MAX);
    strscpy_safe(rule.value, value, KSM_PROP_VALUE_MAX);
    return invoke_ioctl(KSM_IOC_SET_PROPERTY_RULE, &rule);
}

bool del_property_rule(const std::string& name) {
    struct kasumi_property_rule rule = {};
    strscpy_safe(rule.name, name, KSM_PROP_NAME_MAX);
    return invoke_ioctl(KSM_IOC_DEL_PROPERTY_RULE, &rule);
}

bool set_uname_override(const std::string& sysname, const std::string& release,
                        const std::string& version, const std::string& machine) {
    struct kasumi_uname_override ovr = {};
    ovr.flags = 0;
    if (!sysname.empty()) {
        ovr.flags |= KSM_UTS_SYSNAME;
        strscpy_safe(ovr.sysname, sysname, KSM_UTS_FIELD_MAX);
    }
    if (!release.empty()) {
        ovr.flags |= KSM_UTS_RELEASE;
        strscpy_safe(ovr.release, release, KSM_UTS_FIELD_MAX);
    }
    if (!version.empty()) {
        ovr.flags |= KSM_UTS_VERSION;
        strscpy_safe(ovr.version, version, KSM_UTS_FIELD_MAX);
    }
    if (!machine.empty()) {
        ovr.flags |= KSM_UTS_MACHINE;
        strscpy_safe(ovr.machine, machine, KSM_UTS_FIELD_MAX);
    }
    return invoke_ioctl(KSM_IOC_SET_UNAME, &ovr);
}

bool set_cmdline_override(const std::string& cmdline) {
    struct kasumi_cmdline_override ovr = {};
    ovr.length =
        static_cast<__u32>(std::min(cmdline.size(), static_cast<size_t>(KSM_CMDLINE_MAX - 1)));
    strscpy_safe(ovr.value, cmdline, KSM_CMDLINE_MAX);
    return invoke_ioctl(KSM_IOC_SET_CMDLINE, &ovr);
}

bool add_whiteout(const std::string& path) {
    struct kasumi_syscall_arg arg = {};
    arg.src = path.c_str();
    arg.type = KSM_RULE_TYPE_WHITEOUT;
    return invoke_ioctl(KSM_IOC_ADD_WHITEOUT, &arg);
}

bool del_whiteout(const std::string& path) {
    struct kasumi_syscall_arg arg = {};
    arg.src = path.c_str();
    return invoke_ioctl(KSM_IOC_DEL_WHITEOUT, &arg);
}

bool set_statx_policy(bool clear_mount_root, bool clear_mount_point) {
    __u32 policy = 0;
    if (clear_mount_root) {
        policy |= KSM_STATX_CLEAR_MOUNT_ROOT;
    }
    if (clear_mount_point) {
        policy |= KSM_STATX_CLEAR_MOUNT_POINT;
    }
    return invoke_ioctl(KSM_IOC_SET_STATX_POLICY, &policy);
}

bool has_evasion_features() {
    // Check if the kernel supports any of the evasion features
    const int features = kagami::kasumi::features();
    return (features & (KSM_FEATURE_PROCESS_CAMO | KSM_FEATURE_PROPERTY_SPOOF |
                        KSM_FEATURE_UNAME_SPOOF | KSM_FEATURE_CMDLINE_SPOOF | KSM_FEATURE_WHITEOUT |
                        KSM_FEATURE_STATX_OVERRIDE | KSM_FEATURE_DPATH_CLEAN)) != 0;
}

}  // namespace kagami::mount::kasumi