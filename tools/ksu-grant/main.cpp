// Grant a KernelSU root profile to an app without waiting for a reboot.
//
// The KernelSU driver only lets the manager app change app profiles. This
// helper asks the driver for the manager app ID, switches its real UID to that
// ID while keeping effective UID 0, and writes the profile through the driver
// ioctl. The kernel then persists the allowlist itself.
//
// Usage: ksu-grant <uid> <package>
// Compatible with the uapi 4 app profile shared by KernelSU and its forks.

#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef SYS_reboot
#if defined(__NR_reboot)
#define SYS_reboot __NR_reboot
#else
#error "reboot syscall number is not defined"
#endif
#endif

#define KSU_INSTALL_MAGIC1 0xDEADBEEFUL
#define KSU_INSTALL_MAGIC2 0xCAFEBABEUL
#define KSU_IOCTL_GET_MANAGER_APPID 0x80004b0aUL
#define KSU_IOCTL_SET_APP_PROFILE 0x40004b0cUL

#define KSU_APP_PROFILE_VER 4
#define KSU_MAX_PACKAGE_NAME 256
#define KSU_MAX_GROUPS 32
#define KSU_SELINUX_DOMAIN 64

struct root_profile {
    int32_t uid;
    int32_t gid;
    uint32_t groups_count;
    int32_t groups[KSU_MAX_GROUPS];
    struct {
        uint64_t effective;
        uint64_t permitted;
        uint64_t inheritable;
    } capabilities;
    char selinux_domain[KSU_SELINUX_DOMAIN];
    int32_t namespaces;
    uint64_t flags;
};

struct non_root_profile {
    bool umount_modules;
};

struct rp_config_profile {
    bool use_default;
    char template_name[KSU_MAX_PACKAGE_NAME];
    struct root_profile profile;
};

struct nrp_config_profile {
    bool use_default;
    struct non_root_profile profile;
};

struct app_profile {
    uint32_t version;
    char key[KSU_MAX_PACKAGE_NAME];
    int32_t curr_uid;
    bool allow_su;
    union {
        struct rp_config_profile rp_config;
        struct nrp_config_profile nrp_config;
    };
};

struct ksu_get_manager_appid_cmd {
    uint32_t appid;
};

static_assert(sizeof(struct root_profile) == 248, "root_profile size changed");
static_assert(sizeof(struct rp_config_profile) == 512, "rp_config size changed");
static_assert(sizeof(struct app_profile) == 784, "app_profile layout changed");
static_assert(offsetof(struct app_profile, curr_uid) == 260, "curr_uid offset changed");
static_assert(offsetof(struct app_profile, allow_su) == 264, "allow_su offset changed");
static_assert(offsetof(struct app_profile, rp_config) == 272, "rp_config offset changed");
static_assert(offsetof(struct rp_config_profile, profile) == 264, "profile offset changed");
static_assert(offsetof(struct root_profile, selinux_domain) == 168, "domain offset changed");

int main(int argc, char** argv) {
    if (argc != 3 && argc != 4) {
        return 2;
    }
    char* end = nullptr;
    errno = 0;
    long uid_value = strtol(argv[1], &end, 10);
    if (errno != 0 || end == argv[1] || *end != '\0' || uid_value < 10000 || uid_value > 199999) {
        return 2;
    }
    long fallback_manager = -1;
    if (argc == 4) {
        errno = 0;
        fallback_manager = strtol(argv[3], &end, 10);
        if (errno != 0 || end == argv[3] || *end != '\0' || fallback_manager < 10000 ||
            fallback_manager > 199999) {
            fallback_manager = -1;
        }
    }
    const char* package = argv[2];
    size_t package_len = strlen(package);
    if (package_len == 0 || package_len >= KSU_MAX_PACKAGE_NAME) {
        return 2;
    }

    // The reboot kprobe installs the driver descriptor for the calling task.
    int driver_fd = -1;
    syscall(SYS_reboot, static_cast<long>(KSU_INSTALL_MAGIC1),
            static_cast<long>(KSU_INSTALL_MAGIC2), 0L, &driver_fd);
    if (driver_fd < 0) {
        fprintf(stderr, "ksu-grant: no driver fd\n");
        return 1;
    }

    struct ksu_get_manager_appid_cmd appid_cmd;
    memset(&appid_cmd, 0, sizeof(appid_cmd));
    if (ioctl(driver_fd, KSU_IOCTL_GET_MANAGER_APPID, &appid_cmd) != 0) {
        fprintf(stderr, "ksu-grant: manager appid ioctl failed: %s\n", strerror(errno));
        return 1;
    }
    uint32_t manager_appid = appid_cmd.appid;
    if (manager_appid == 0 || manager_appid >= 200000) {
        if (fallback_manager < 0) {
            fprintf(stderr, "ksu-grant: invalid manager appid %u\n", manager_appid);
            return 1;
        }
        manager_appid = static_cast<uint32_t>(fallback_manager);
    }

    // KernelSU checks real UID for manager rights. Keep effective UID 0 so the
    // process keeps its ordinary root capability for the rest of the call.
    if (setresuid(static_cast<uid_t>(manager_appid), 0, 0) != 0) {
        fprintf(stderr, "ksu-grant: setresuid(%u) failed: %s\n", manager_appid, strerror(errno));
        return 1;
    }

    struct app_profile profile;
    memset(&profile, 0, sizeof(profile));
    profile.version = KSU_APP_PROFILE_VER;
    memcpy(profile.key, package, package_len);
    profile.curr_uid = static_cast<int32_t>(uid_value);
    profile.allow_su = true;
    // Use the built-in default root profile (uid 0, root group, all
    // capabilities, inherited namespace, no flags). KernelSU also skips module
    // unmounting for any app with allow_su=true. The kernel still validates
    // selinux_domain when use_default is set.
    profile.rp_config.use_default = true;
    strcpy(profile.rp_config.profile.selinux_domain, "u:r:ksu:s0");

    if (ioctl(driver_fd, KSU_IOCTL_SET_APP_PROFILE, &profile) != 0) {
        fprintf(stderr, "ksu-grant: set profile ioctl failed: %s (manager appid %u)\n",
                strerror(errno), manager_appid);
        return 1;
    }
    close(driver_fd);
    return 0;
}
