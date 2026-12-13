#include "core/update_preview.hpp"

#include <unistd.h>
#include <cassert>
#include <cstdlib>
#include <fstream>
#include <string>

int main() {
    namespace p = kagami::update_preview;
    namespace fs = std::filesystem;
    char temp[] = "/tmp/kagami-update-preview-XXXXXX";
    assert(mkdtemp(temp));
    const fs::path root(temp);
    const auto data = root / "data";
    const auto modules = root / "modules";
    const auto staged = root / "modules_update";
    auto report = p::snapshot(data, modules, staged);
    assert(p::config_action(report) == "generate_defaults");
    assert(p::installer_gate(report) == "legacy_module_not_seen");
    assert(!fs::exists(data));

    fs::create_directory(data);
    fs::create_directory(modules);
    fs::create_directory(staged);
    std::ofstream(data / "config.json") << "do not read this";
    std::ofstream(data / "config.json.checkpoint") << "do not read this either";
    report = p::snapshot(data, modules, staged);
    assert(p::config_action(report) == "preserve_existing");
    assert(report.checkpoint == p::Entry::regular);

    fs::create_symlink(staged / "missing", staged / "kagami");
    report = p::snapshot(data, modules, staged);
    assert(p::installer_gate(report) == "blocked_by_legacy_module");
    assert(report.legacy_staged == p::Entry::symlink);
    fs::remove(staged / "kagami");

    fs::rename(data, root / "real_data");
    fs::create_directory_symlink(root / "real_data", data);
    report = p::snapshot(data, modules, staged);
    assert(report.data == p::Entry::symlink && report.config == p::Entry::unavailable);
    assert(p::config_action(report) == "inspect_before_update");
    std::ifstream preserved(root / "real_data" / "config.json");
    std::string value;
    std::getline(preserved, value);
    assert(value == "do not read this");
    fs::remove_all(root);
}
