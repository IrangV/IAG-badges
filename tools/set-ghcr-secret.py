"""Writes EventFlow's GHCR pull secret, encrypted, into the production chart.

Produces `charts/eventflow/templates/07-ghcr-pull-secret.sops.yaml` (SopsSecret ->
Secret `eventflow-ghcr-pull`, type `kubernetes.io/dockerconfigjson`) in the
infra-hosting-apps-argocd repository. The token is asked for without being echoed, checked
against GHCR on both images, then encrypted directly: it is never written in clear text to disk nor
passed as a command argument.

    Back\\.venv\\Scripts\\python.exe tools\\set-ghcr-secret.py ..\\infra-hosting-apps-argocd

Requirements: `sops` in the PATH. No private key is needed: encrypting only requires
the public keys from `.sops.yaml`.

Expected token: a (classic) `read:packages` PAT of the ci-service-account service account, which must
have read access to the my-organisation/eventflow repository (the packages inherit its rights).

⚠️ Recipients are read from `.sops.yaml` here, not by `sops` itself: on Windows,
`sops` matches the rule against a `\\` path and does not recognise `charts/eventflow/...` — it
would fall back to the general rule, without Vincent's key.
"""
import base64
import getpass
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import httpx

TARGET = 'charts/eventflow/templates/07-ghcr-pull-secret.sops.yaml'
SECRET_NAME = 'eventflow-ghcr-pull'
IMAGES = ['my-organisation/eventflow-api', 'my-organisation/eventflow-web']
MANIFESTS = ', '.join([
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
    'application/vnd.docker.distribution.manifest.v2+json',
])

HEADER = """\
# GHCR read credentials of the ci-service-account service account, dedicated to pulling the
# EventFlow images (`ghcr.io/my-organisation/eventflow-api` and `-web`, private). Produces the
# `eventflow-ghcr-pull` Secret (kubernetes.io/dockerconfigjson), referenced by
# `imagePullSecretName` in values.yaml.
#
# Written by `tools/set-ghcr-secret.py` from the application project, which checks the token against
# GHCR before encrypting. Rotation: run the script again with the new token, then revoke
# the old one on GitHub (a replaced value stays readable in the Git history).
#
# Comments stay before `apiVersion` because SOPS encrypts the whole of `secretTemplates`.
"""


def recipients(repo):
    """age keys and suffix of the FIRST rule in `.sops.yaml` that matches TARGET."""
    rules, current = [], None
    for line in (repo / '.sops.yaml').read_text(encoding='utf-8').splitlines():
        line = line.split(' #', 1)[0].rstrip()
        if match := re.match(r'\s*- path_regex:\s*(\S+)', line):
            current = {'regex': match.group(1), 'keys': [], 'suffix': None}
            rules.append(current)
        elif current and (match := re.match(r'\s*encrypted_suffix:\s*(\S+)', line)):
            current['suffix'] = match.group(1)
        elif current and (match := re.match(r'\s*- (age1[0-9a-z]+)\s*$', line)):
            current['keys'].append(match.group(1))
    for rule in rules:
        if re.search(rule['regex'], TARGET):
            if not rule['keys'] or rule['suffix'] != 'Templates':
                sys.exit(f"Unexpected rule {rule['regex']} in .sops.yaml: missing keys or encrypted_suffix.")
            return rule['keys']
    sys.exit('No rule in .sops.yaml covers ' + TARGET)


def check_access(username, token):
    """The token must be able to read the manifest of each image (`latest` tag)."""
    for image in IMAGES:
        response = httpx.get('https://ghcr.io/token', params={'scope': f'repository:{image}:pull', 'service': 'ghcr.io'}, auth=(username, token), timeout=20)
        if response.status_code != 200:
            sys.exit(f'GHCR refuses this token for {image} (HTTP {response.status_code}).')
        bearer = response.json()['token']
        manifest = httpx.head(f'https://ghcr.io/v2/{image}/manifests/latest', headers={'Authorization': f'Bearer {bearer}', 'Accept': MANIFESTS}, timeout=20)
        if manifest.status_code != 200:
            sys.exit(f'The token cannot read {image} (HTTP {manifest.status_code}): read:packages rights and access to the my-organisation/eventflow repository?')
        print(f'  access checked: ghcr.io/{image}')


def main(repo):
    repo = Path(repo).resolve()
    sops = shutil.which('sops')
    if not sops:
        sys.exit('sops cannot be found in the PATH.')
    keys = recipients(repo)
    target = repo / TARGET
    if target.exists() and input(f'{TARGET} already exists. Replace it? [y/N] ').strip().lower() != 'y':
        sys.exit('Aborted.')
    username = input('GitHub account of the token [ci-service-account]: ').strip() or 'ci-service-account'
    token = getpass.getpass('Token (read:packages PAT, not echoed): ').strip()
    if not token:
        sys.exit('Empty token.')
    check_access(username, token)
    config = {'auths': {'ghcr.io': {'username': username, 'password': token, 'auth': base64.b64encode(f'{username}:{token}'.encode()).decode()}}}
    document = HEADER + '\n'.join([
        'apiVersion: isindir.github.com/v1alpha3',
        'kind: SopsSecret',
        'metadata:',
        f'    name: {SECRET_NAME}',
        '    namespace: eventflow',
        'spec:',
        '    secretTemplates:',
        f'        - name: {SECRET_NAME}',
        '          type: kubernetes.io/dockerconfigjson',
        '          stringData:',
        '            .dockerconfigjson: ' + json.dumps(json.dumps(config, separators=(',', ':'))),
        '',
    ])
    result = subprocess.run(
        # Explicit recipients and suffix: they take precedence over the rule sops would infer from the name.
        [sops, 'encrypt', '--filename-override', TARGET, '--input-type', 'yaml', '--output-type', 'yaml',
         '--encrypted-suffix', 'Templates', '--age', ','.join(keys)],
        # Explicit UTF-8: on Windows, `text=True` alone would encode the input in cp1252.
        input=document, capture_output=True, text=True, encoding='utf-8', cwd=repo,
    )
    if result.returncode != 0:
        sys.exit('Encryption failed:\n' + result.stderr.strip())
    encrypted = result.stdout
    if token in encrypted or config['auths']['ghcr.io']['auth'] in encrypted:
        sys.exit('Refused: the token would appear in clear text in the encrypted file.')
    found = re.findall(r'recipient: (age1[0-9a-z]+)', encrypted)
    if sorted(found) != sorted(keys):
        sys.exit('Refused: unexpected recipients in the encrypted file.')
    target.write_text(encrypted, encoding='utf-8', newline='\n')
    print(f'Written: {target} ({len(keys)} recipients). Commit this file together with values.yaml.')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
