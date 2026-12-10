#!/usr/bin/env python3
"""Exercise the production selector with native and partition payload facts."""

import os
from pathlib import Path
import shlex
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
SOURCE = r"""
#include "mount/backend.hpp"

#include <cassert>

int main() {
    using kagami::mount::BackendPlan;
    using kagami::mount::ModuleFacts;
    const BackendPlan no_available_backend{"none", "none"};
    const BackendPlan opted_out{"none", "none", false, false};

    ModuleFacts facts;
    assert(no_available_backend.select(facts) == "none");
    facts.native_payload = true;
    assert(no_available_backend.select(facts) == "native");
    assert(opted_out.select(facts) == "none");

    for (const std::string_view backend : {"overlay", "magic", "kasumi"}) {
        const BackendPlan plan{backend, backend};
        assert(plan.select(facts) == "native");
        facts.backend_content = true;
        assert(plan.select(facts) == backend);
        facts.native_payload = false;
        assert(plan.select(facts) == backend);
        facts = {};
        assert(plan.select(facts) == "none");
        facts.native_payload = true;
    }
    facts.backend_content = true;
    facts.needs_magic = true;
    const BackendPlan fallback{"overlay", "magic", true};
    assert(fallback.select(facts) == "magic");
    assert(opted_out.select(facts) == "none");
}
"""

with tempfile.TemporaryDirectory(prefix="kagami-native-payload-") as directory:
    binary = Path(directory) / "selector"
    compiler = shlex.split(os.environ.get("CXX", "c++"))
    subprocess.run(
        [*compiler, "-std=c++17", "-I", ROOT / "include", "-I", ROOT / "src",
         "-x", "c++", "-", "-o", binary],
        input=SOURCE, text=True, check=True,
    )
    subprocess.run([binary], check=True)

print("native payload selector fixtures passed")
