#!/usr/bin/env python3
"""Offline source checkout health report; never runs module or kernel code."""
import argparse
import json
import re
import time
from pathlib import Path


def inspect(root):
    start = time.perf_counter()
    checks = []

    def check(name, ok, detail):
        checks.append(dict(name=name, status='pass' if ok else 'fail', detail=detail))

    for name in ('CMakeLists.txt', 'module.yaml', 'module/module.prop',
                 'tools/webui/package-lock.json', 'LICENSE'):
        check(name, (root / name).is_file(), 'Required source file')
    prop = root / 'module/module.prop'
    manifest = root / 'module.yaml'
    if prop.is_file() and manifest.is_file():
        fields = dict(line.split('=', 1) for line in prop.read_text().splitlines() if '=' in line)
        match = re.search(r'^id:\s*([^\s#]+)', manifest.read_text(), re.M)
        check('module identity', bool(match and match[1] == fields.get('id')), 'Manifest and module.prop must agree')
        check('release version', bool(re.fullmatch(r'v\d+\.\d+\.\d+', fields.get('version', ''))), 'Expected vX.Y.Z')
    submodule = root / 'third_party/lkmloader'
    checks.append(dict(name='lkmloader checkout', status='pass' if (submodule.is_dir() and any(submodule.iterdir())) else 'unmeasured', detail='Submodule files required for full build'))
    return dict(schema_version=1, checks=checks, elapsed_ms=round((time.perf_counter()-start)*1000, 3))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    report = inspect(args.root)
    print(json.dumps(report, indent=2))
    return int(any(c['status'] == 'fail' for c in report['checks']))


if __name__ == '__main__':
    raise SystemExit(main())
