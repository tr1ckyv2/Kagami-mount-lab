#pragma once

#include <sys/stat.h>

#include <cerrno>
#include <string>

namespace kagami::mount::overlay {

struct LayerError {
    const char* stage = nullptr;
    int number = 0;
};

// Validate only invariants common to both Linux mount APIs. The kernel still
// decides filesystem/features support and whether a persistent workdir is usable.
inline LayerError check_writable_layers(const std::string& upper, const std::string& work) {
    if (upper.empty() && work.empty())
        return {};
    if (upper.empty() || work.empty())
        return {"upperdir/workdir pair", EINVAL};
    struct stat upper_stat{};
    struct stat work_stat{};
    if (stat(upper.c_str(), &upper_stat) != 0)
        return {"upperdir", errno};
    if (!S_ISDIR(upper_stat.st_mode))
        return {"upperdir", ENOTDIR};
    if (stat(work.c_str(), &work_stat) != 0)
        return {"workdir", errno};
    if (!S_ISDIR(work_stat.st_mode))
        return {"workdir", ENOTDIR};
    if (upper_stat.st_dev != work_stat.st_dev)
        return {"upperdir/workdir filesystems", EXDEV};
    if (upper_stat.st_ino == work_stat.st_ino)
        return {"upperdir/workdir are the same directory", EINVAL};
    return {};
}

}  // namespace kagami::mount::overlay
