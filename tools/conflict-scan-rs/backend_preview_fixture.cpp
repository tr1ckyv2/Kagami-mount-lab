// SPDX-License-Identifier: Apache-2.0
#include "mount/backend_preview.hpp"

#include <cassert>

int main() {
    using namespace kagami::mount;
    constexpr std::string_view choices[] = {"none", "overlay", "magic"};
    constexpr std::string_view globals[] = {"", "auto", "overlay", "magic", "none"};
    for (const auto selected : choices) {
        for (const auto fallback : choices) {
            for (unsigned bits = 0; bits < 128; ++bits) {
                const BackendPlan plan{selected, fallback, (bits & 32U) != 0, (bits & 64U) != 0};
                ModuleFacts facts;
                facts.has_prop = (bits & 1U) != 0;
                facts.disabled = (bits & 2U) != 0;
                facts.backend_content = (bits & 4U) != 0;
                facts.native_payload = (bits & 8U) != 0;
                facts.needs_magic = (bits & 16U) != 0;
                for (const auto draft : preview_modes) {
                    for (const auto global : globals) {
                        const auto before = explain_backend(plan, facts, draft, global);
                        const auto after = explain_backend_selected(plan, facts, draft, global);
                        assert(after.backend == before.backend && after.reason == before.reason);
                    }
                }
            }
        }
    }
}
