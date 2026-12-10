#!/usr/bin/env python3
"""Source-level regression guard for native-only module classification."""
from pathlib import Path
root = Path(__file__).resolve().parents[2]
scanner = (root / "src/mount/module_scan.cpp").read_text()
selector = (root / "src/mount/backend.hpp").read_text()
runtime = (root / "src/mount/module_runtime.cpp").read_text()
assert 'entry.name == "zygisk"' in scanner
assert 'entry.name == "service.sh"' in scanner
assert 'facts.native_payload && selected != "none" ? "native" : "none"' in selector
assert 'value == "native"' in runtime
assert 'managed_by_root_provider' in runtime
print("native payload classification source checks passed")
