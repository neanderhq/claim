"""Check the public template's read-only CI and repository contract."""
import json
import re
import subprocess
from pathlib import Path
import yaml
ROOT = Path(__file__).resolve().parents[1]
def require(ok, message):
    if not ok:
        raise SystemExit(message)
for filename in ['README.md', 'LICENSE', 'SECURITY.md', '.neander/template.yaml', '.neander/compose.yaml', '.github/dependabot.yml', 'docs/limitations.md']:
    require((ROOT / filename).is_file(), f'Missing {filename}')
for filename in ['CODEOWNERS', '.github/CODEOWNERS', 'docs/CODEOWNERS']:
    require(not (ROOT / filename).exists(), 'No automatic reviewer routing in template repositories')
# Ignore developer-local tool output; exported snapshots may contain only committed source.
if (ROOT / '.git').exists():
    tracked = subprocess.check_output(['git', 'ls-files', '--', '.neander_tmp'], cwd=ROOT, text=True).strip()
    require(not tracked, 'Do not commit private tool output')
else:
    require(not (ROOT / '.neander_tmp').exists(), 'Exported source must not contain private tool output')
package = json.loads((ROOT / 'package.json').read_text())
require(package['name'] == 'claim' and package['license'] == 'MIT', 'Keep Claim identity and MIT license')
require(not set(package['scripts']).intersection(['preinstall', 'install', 'postinstall', 'prepare']), 'Review lifecycle hooks before execution')
recipe = yaml.safe_load((ROOT / '.neander/compose.yaml').read_text())
bindings = recipe['x-neander']['environment']
require(any(binding.get('name') == 'NEANDER_AUTH_FIRST_PUBLISHER_URL' and binding.get('service') == 'web'
            for binding in bindings), 'Keep the first-publisher endpoint binding on web')
for endpoint in bindings:
    if endpoint.get('name') in {'NEANDER_AUTH_FIRST_PUBLISHER_URL', 'NEANDER_AUTH_ACCOUNT_LINK_URL'}:
        require({
            'service': endpoint['service'],
            'name': 'NEANDER_AUTH_CREDENTIAL_MODE',
            'source': 'provisioned',
            'provider': 'IdentityPlatform',
            'required': False,
        } in bindings, f"{endpoint['service']}: declare the managed credential mode")
for filename in (ROOT / '.github/workflows').glob('*.yml'):
    raw = filename.read_text()
    data = yaml.load(raw, Loader=yaml.BaseLoader)
    require(data.get('permissions') == {'contents': 'read'}, f'{filename.name}: use read-only permissions')
    require('pull_request_target' not in data['on'], 'Do not run untrusted app code with elevated events')
    require('secrets.' not in raw, 'Public CI needs no repository/cloud secrets')
    for job in data['jobs'].values():
        require('permissions' not in job and 'environment' not in job, 'No elevated jobs or human gates')
        for step in job.get('steps', []):
            action = step.get('uses', '')
            if action:
                require(re.search(r'@[a-f0-9]{40}$', action), f'Pin action SHA: {action}')
            if action.startswith('actions/checkout@'):
                require(step.get('with', {}).get('persist-credentials') == 'false', 'Discard checkout credentials')
print('Public Claim repository contract passed.')
