"""Regression checks for the offline source health report."""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts/source-health.py'


def run(root):
    result = subprocess.run([sys.executable, str(SCRIPT), '--root', str(root)], capture_output=True, text=True)
    return result.returncode, {c['name']: c['status'] for c in json.loads(result.stdout)['checks']}


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    assert run(root)[0] == 1
    for name in ('CMakeLists.txt', 'module.yaml', 'module/module.prop', 'tools/webui/package-lock.json', 'LICENSE'):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    (root / 'module.yaml').write_text('id: example\n')
    (root / 'module/module.prop').write_text('id=example\nversion=v1.2.3\n')
    code, checks = run(root)
    assert code == 0 and checks['lkmloader checkout'] == 'unmeasured'
    (root / 'module/module.prop').write_text('id=wrong\nversion=v1.2.3-2\n')
    code, checks = run(root)
    assert code == 1 and checks['module identity'] == checks['release version'] == 'fail'
print('Source health regression checks passed')
