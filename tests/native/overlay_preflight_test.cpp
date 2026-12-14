#include "mount/overlay_preflight.hpp"
#include "mount/overlay_mountinfo.hpp"
#include "mount/storage_capacity.hpp"

#include <cassert>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <sstream>

namespace {
using kagami::mount::storage::Capacity;
using kagami::mount::storage::full_allocation_capacity;
static_assert(full_allocation_capacity(8192, 4096, 2) == Capacity::Enough);
static_assert(full_allocation_capacity(8193, 4096, 2) == Capacity::Insufficient);
static_assert(full_allocation_capacity(8192, 0, 2) == Capacity::Unknown);
static_assert(full_allocation_capacity(UINT64_MAX, 2, UINT64_MAX / 2) == Capacity::Insufficient);

void mountinfo_children() {
    using kagami::mount::overlay::collect_child_mounts;
    const std::string mountinfo = "1 0 0:1 / /system rw - ext4 /dev/a rw\n"
                                  "2 1 0:2 / /system_backup/not-a-child rw - tmpfs none rw\n"
                                  "3 1 0:3 / /system/x/z rw - tmpfs none rw\n"
                                  "4 1 0:4 / /system/x rw - tmpfs none rw\n"
                                  "5 1 0:5 / /system/x rw - tmpfs none rw\n"
                                  "6 1 0:6 / /system/space\\040name rw - tmpfs none rw\n"
                                  "7 1 0:7 / /system/slash\\134name rw - tmpfs none rw\n"
                                  "8 1 0:8 / /system/space\\040name/child rw - tmpfs none rw\n"
                                  "malformed";
    std::istringstream input(mountinfo);
    std::vector<std::string> paths{"old data"};
    assert(collect_child_mounts(input, "/system", paths));
    assert((paths == std::vector<std::string>{"/system/slash\\name", "/system/space name",
                                              "/system/space name/child", "/system/x",
                                              "/system/x/z"}));
    std::istringstream nested(mountinfo);
    assert(collect_child_mounts(nested, "/system/space name", paths));
    assert((paths == std::vector<std::string>{"/system/space name/child"}));
    std::istringstream damaged(mountinfo);
    damaged.setstate(std::ios_base::badbit);
    assert(!collect_child_mounts(damaged, "/system", paths));
    assert((paths == std::vector<std::string>{"/system/space name/child"}));
}
}  // namespace

int main() {
    mountinfo_children();
    namespace fs = std::filesystem;
    using kagami::mount::overlay::check_writable_layers;
    auto pattern = (fs::temp_directory_path() / "kagami-overlay-XXXXXX").string();
    assert(mkdtemp(pattern.data()) != nullptr);
    const fs::path root(pattern);
    const auto upper = root / "upper";
    const auto work = root / "work";
    const auto file = root / "file";
    const auto alias = root / "alias";
    fs::create_directory(upper);
    fs::create_directory(work);
    std::ofstream(file).put('x');
    fs::create_directory_symlink(upper, alias);
    assert(check_writable_layers("", "").number == 0);
    assert(check_writable_layers(upper, work).number == 0);
    assert(check_writable_layers(upper, "").number == EINVAL);
    assert(check_writable_layers("", work).number == EINVAL);
    assert(check_writable_layers(root / "absent", work).number == ENOENT);
    assert(check_writable_layers(upper, root / "absent").number == ENOENT);
    assert(check_writable_layers(file, work).number == ENOTDIR);
    assert(check_writable_layers(upper, file).number == ENOTDIR);
    assert(check_writable_layers(upper, upper).number == EINVAL);
    assert(check_writable_layers(upper, alias).number == EINVAL);
    struct stat proc{};
    struct stat temp{};
    if (stat("/proc", &proc) == 0 && stat(root.c_str(), &temp) == 0 && proc.st_dev != temp.st_dev)
        assert(check_writable_layers(upper, "/proc").number == EXDEV);
    fs::remove_all(root);
}
