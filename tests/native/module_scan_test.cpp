#include "mount/module_scan.hpp"
#include "mount/backend_preview.hpp"

#include <cassert>
#include <filesystem>
#include <fstream>

namespace fs = std::filesystem;
using namespace kagami::mount;

int main() {
    assert(!supported_preview_mode("kasumi"));
    const BackendPlan automatic{"overlay", "magic", true};
    const BackendPlan magic{"magic", "magic", false};
    ModuleFacts preview_facts;
    assert(explain_backend(automatic, preview_facts, "auto", "auto").backend == "unknown");
    preview_facts.has_prop = true;
    preview_facts.backend_content = true;
    assert(explain_backend(automatic, preview_facts, "auto", "auto").backend == "overlay");
    preview_facts.needs_magic = true;
    const auto direct = explain_backend(automatic, preview_facts, "auto", "auto");
    assert(direct.backend == "magic" && direct.reason == "direct_files");
    const auto forced = explain_backend(magic, preview_facts, "none", "magic");
    assert(forced.backend == "magic" && forced.reason == "global_override");
    preview_facts.disabled = true;
    assert(explain_backend(magic, preview_facts, "magic", "").reason == "module_inactive");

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
