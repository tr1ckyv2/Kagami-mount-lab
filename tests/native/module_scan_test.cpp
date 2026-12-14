#include "mount/module_scan.hpp"

#include <cassert>
#include <filesystem>
#include <fstream>

namespace fs = std::filesystem;
using namespace kagami::mount;

int main() {
    char pattern[] = "/tmp/kagami-scan-XXXXXX";
    const char* created = mkdtemp(pattern);
    assert(created);
    const fs::path root(created);
    fs::create_directories(root / "custom/leaf");
    std::ofstream(root / "custom/leaf/example") << "fixture";
    std::ofstream(root / "metadata") << "name=Test module\nversion=1\n";
    fs::create_symlink("metadata", root / "module.prop");

    kagami::Config config;
    const kagami::Argument partitions[] = {"custom/leaf"};
    config.partitions = kagami::Arguments(partitions);
    {
        ModuleScanner scanner;
        assert(scanner.prepare_scan(config));
        ModuleFacts facts;
        ModuleProperties props;
        int error = 0;
        assert(scanner.observe(root.c_str(), facts, props, error, false));
        assert(facts.has_prop && facts.backend_content && facts.visible_content &&
               !facts.needs_magic && props.name == "Test module");
        assert(scanner.observe(root.c_str(), facts, props, error));
        assert(facts.needs_magic && props.version == "1");

        fs::remove(root / "module.prop");
        assert(mkfifo((root / "module.prop").c_str(), 0600) == 0);
        assert(scanner.observe(root.c_str(), facts, props, error));
        assert(facts.has_prop && !props.has_name && !error);
    }
    fs::remove_all(root);
}
