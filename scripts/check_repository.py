"""Small, dependency-free checks for the public application repository."""
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

def require(ok, message):
    if not ok:
        raise SystemExit(message)

for filename in ['README.md', 'LICENSE', 'SECURITY.md', '.neander/template.yaml', '.neander/compose.yaml', '.github/dependabot.yml', 'docs/limitations.md']:
    require((ROOT / filename).is_file(), f'Missing {filename}')
for filename in ['CODEOWNERS', '.github/CODEOWNERS', 'docs/CODEOWNERS']:
    require(not (ROOT / filename).exists(), 'No automatic reviewer routing in template repositories')
# Git ignores local tool output; only committed output must block publication.
if (ROOT / '.git').exists():
    tracked = subprocess.check_output(['git', 'ls-files', '--', '.neander_tmp'], cwd=ROOT, text=True).strip()
    require(not tracked, 'Do not commit private tool output')
else:
    require(not (ROOT / '.neander_tmp').exists(), 'An exported source snapshot must not contain private tool output')
package = json.loads((ROOT / 'package.json').read_text())
require(package['name'] == 'claim' and package['license'] == 'MIT', 'Keep Claim identity and MIT license')
require(not set(package['scripts']).intersection(['preinstall', 'install', 'postinstall', 'prepare']), 'Review lifecycle hooks before execution')
for filename in (ROOT / '.github/workflows').glob('*.yml'):
    raw = filename.read_text()
    require(re.search(r'^permissions:\n  contents: read\s*$', raw, re.M), f'{filename.name}: use read-only permissions')
    require(len(re.findall(r'^\s*permissions:', raw, re.M)) == 1, 'Do not override read-only job permissions')
    require('pull_request_target' not in raw and 'secrets.' not in raw, 'Public CI needs no elevated events or secrets')
    require(not re.search(r'^\s+environment:', raw, re.M), 'No human environment gates in app CI')
    for action in re.findall(r'^\s*- uses: (\S+)', raw, re.M):
        require(re.search(r'@[a-f0-9]{40}$', action), f'Pin action SHA: {action}')
    require(raw.count('persist-credentials: false') == len(re.findall(r'uses: actions/checkout@', raw)), 'Discard checkout credentials')
print('Public Claim repository contract passed.')
