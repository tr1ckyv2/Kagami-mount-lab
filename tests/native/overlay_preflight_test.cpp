#include "mount/overlay_preflight.hpp"

#include <cassert>
#include <cstdlib>
#include <filesystem>
#include <fstream>

int main() {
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
