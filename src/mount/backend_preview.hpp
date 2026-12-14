#pragma once

#include <array>
#include <string_view>

#include "mount/backend.hpp"

namespace kagami::mount {

inline constexpr std::array<std::string_view, 4> preview_modes = {"auto", "overlay", "magic",
                                                                  "none"};

inline bool supported_preview_mode(std::string_view mode) noexcept {
    for (const auto candidate : preview_modes) {
        if (mode == candidate) {
            return true;
        }
    }
    return false;
}

struct BackendPreview {
    std::string_view backend;
    std::string_view reason;
};

inline BackendPreview explain_backend(const BackendPlan& plan, const ModuleFacts& facts,
                                      std::string_view draft, std::string_view global) noexcept {
    if (!facts.has_prop) {
        return {"unknown", "metadata_unavailable"};
    }
    if (facts.inactive()) {
        return {"none", "module_inactive"};
    }
    const auto backend = plan.select(facts);
    if (!global.empty() && global != "auto") {
        return {backend, "global_override"};
    }
    if (draft == "none") {
        return {backend, "disabled"};
    }
    if (!facts.backend_content) {
        return {backend, "no_partition_content"};
    }
    if (plan.inspect_root_files && facts.needs_magic) {
        return {backend, "direct_files"};
    }
    if (draft == "auto") {
        return {backend, "automatic"};
    }
    return {backend, backend == draft ? "explicit" : "requested_unavailable"};
}

}  // namespace kagami::mount
