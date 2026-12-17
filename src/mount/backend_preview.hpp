#pragma once

#include <array>
#include <cstdint>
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

#if defined(KAGAMI_RUST_BACKEND_PREVIEW)
struct RustBackendPreview {
    std::uint32_t backend;
    std::uint32_t reason;
};
extern "C" RustBackendPreview kagami_explain_ordinary_backend(std::uint32_t selected,
                                                              std::uint32_t fallback,
                                                              std::uint32_t draft,
                                                              std::uint32_t global_override,
                                                              std::uint32_t flags) noexcept;
#endif

inline BackendPreview explain_backend_selected(const BackendPlan& plan, const ModuleFacts& facts,
                                               std::string_view draft,
                                               std::string_view global) noexcept {
#if defined(KAGAMI_RUST_BACKEND_PREVIEW)
    constexpr std::array<std::string_view, 4> inputs = {"none", "overlay", "magic", "auto"};
    constexpr std::array<std::string_view, 5> backends = {"none", "overlay", "magic", "native",
                                                          "unknown"};
    constexpr std::array<std::string_view, 9> reasons = {
        "metadata_unavailable", "module_inactive", "global_override", "disabled",
        "no_partition_content", "direct_files",    "automatic",       "explicit",
        "requested_unavailable"};
    const auto encode = [&](std::string_view name) -> std::uint32_t {
        for (std::uint32_t i = 0; i < inputs.size(); ++i) {
            if (inputs[i] == name)
                return i;
        }
        return inputs.size();
    };
    const auto selected = encode(plan.selected);
    const auto fallback = encode(plan.fallback);
    const auto requested = encode(draft);
    if (selected < 3 && fallback < 3 && requested < inputs.size() &&
        (global.empty() || supported_preview_mode(global))) {
        const std::uint32_t flags =
            (facts.has_prop ? 1U : 0U) | (facts.inactive() ? 2U : 0U) |
            (facts.backend_content ? 4U : 0U) | (facts.native_payload ? 8U : 0U) |
            (facts.needs_magic ? 16U : 0U) | (plan.inspect_root_files ? 32U : 0U) |
            (plan.native_allowed ? 64U : 0U);
        const auto result = kagami_explain_ordinary_backend(
            selected, fallback, requested, !global.empty() && global != "auto", flags);
        if (result.backend < backends.size() && result.reason < reasons.size())
            return {backends[result.backend], reasons[result.reason]};
    }
#endif
    return explain_backend(plan, facts, draft, global);
}

}  // namespace kagami::mount
