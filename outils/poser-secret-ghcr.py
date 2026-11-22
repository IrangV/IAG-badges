"""Écrit le secret de téléchargement GHCR d'EventFlow, chiffré, dans le chart de production.

Produit `charts/evenementiel/templates/07-ghcr-pull-secret.sops.yaml` (SopsSecret ->
Secret `evenementiel-ghcr-pull`, type `kubernetes.io/dockerconfigjson`) dans le dépôt
infra-hebergement-apps-argocd. Le jeton est demandé sans être affiché, vérifié auprès de GHCR
sur les deux images, puis chiffré directement : il n'est jamais écrit en clair sur le disque ni
passé en argument de commande.

    Back\\.venv\\Scripts\\python.exe outils\\poser-secret-ghcr.py ..\\infra-hebergement-apps-argocd

Prérequis : `sops` dans le PATH. Aucune clé privée n'est nécessaire : chiffrer ne demande que
les clés publiques de `.sops.yaml`.

Jeton attendu : un PAT (classic) `read:packages` du compte de service FFvolleyTTN, qui doit
avoir accès en lecture au dépôt FFvolley/evenementiel (les paquets en héritent les droits).

⚠️ Les destinataires sont lus ici dans `.sops.yaml`, et non par `sops` lui-même : sous Windows,
`sops` compare la règle à un chemin en `\\` et ne reconnaît pas `charts/evenementiel/...` — il
retomberait sur la règle générale, sans la clé de Vincent.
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

TARGET = 'charts/evenementiel/templates/07-ghcr-pull-secret.sops.yaml'
SECRET_NAME = 'evenementiel-ghcr-pull'
IMAGES = ['ffvolley/ffvolley-evenementiel-api', 'ffvolley/ffvolley-evenementiel-web']
MANIFESTS = ', '.join([
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
    'application/vnd.docker.distribution.manifest.v2+json',
])

HEADER = """\
# Identifiants de lecture GHCR du compte de service FFvolleyTTN, dédiés au pull des images
# EventFlow (`ghcr.io/ffvolley/ffvolley-evenementiel-api` et `-web`, privées). Produit le
# Secret `evenementiel-ghcr-pull` (kubernetes.io/dockerconfigjson), référencé par
# `imagePullSecretName` de values.yaml.
#
# Écrit par `outils/poser-secret-ghcr.py` du projet applicatif, qui vérifie le jeton auprès de
# GHCR avant de chiffrer. Rotation : relancer le script avec le nouveau jeton, puis révoquer
# l'ancien sur GitHub (une valeur remplacée reste lisible dans l'historique Git).
#
# Les commentaires restent avant `apiVersion` car SOPS chiffre tout `secretTemplates`.
"""


def recipients(repo):
    """Clés age et suffixe de la PREMIÈRE règle de `.sops.yaml` qui correspond à TARGET."""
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
                sys.exit(f"Règle {rule['regex']} inattendue dans .sops.yaml : clés ou encrypted_suffix manquants.")
            return rule['keys']
    sys.exit('Aucune règle de .sops.yaml ne couvre ' + TARGET)


def check_access(username, token):
    """Le jeton doit pouvoir lire le manifeste de chaque image (étiquette `latest`)."""
    for image in IMAGES:
        response = httpx.get('https://ghcr.io/token', params={'scope': f'repository:{image}:pull', 'service': 'ghcr.io'}, auth=(username, token), timeout=20)
        if response.status_code != 200:
            sys.exit(f'GHCR refuse ce jeton pour {image} (HTTP {response.status_code}).')
        bearer = response.json()['token']
        manifest = httpx.head(f'https://ghcr.io/v2/{image}/manifests/latest', headers={'Authorization': f'Bearer {bearer}', 'Accept': MANIFESTS}, timeout=20)
        if manifest.status_code != 200:
            sys.exit(f"Le jeton ne lit pas {image} (HTTP {manifest.status_code}) : droits read:packages et accès au dépôt FFvolley/evenementiel ?")
        print(f'  accès vérifié : ghcr.io/{image}')


def main(repo):
    repo = Path(repo).resolve()
    sops = shutil.which('sops')
    if not sops:
        sys.exit('sops est introuvable dans le PATH.')
    keys = recipients(repo)
    target = repo / TARGET
    if target.exists() and input(f'{TARGET} existe déjà. Le remplacer ? [o/N] ').strip().lower() != 'o':
        sys.exit('Abandon.')
    username = input('Compte GitHub du jeton [FFvolleyTTN] : ').strip() or 'FFvolleyTTN'
    token = getpass.getpass('Jeton (PAT read:packages, non affiché) : ').strip()
    if not token:
        sys.exit('Jeton vide.')
    check_access(username, token)
    config = {'auths': {'ghcr.io': {'username': username, 'password': token, 'auth': base64.b64encode(f'{username}:{token}'.encode()).decode()}}}
    document = HEADER + '\n'.join([
        'apiVersion: isindir.github.com/v1alpha3',
        'kind: SopsSecret',
        'metadata:',
        f'    name: {SECRET_NAME}',
        '    namespace: evenementiel',
        'spec:',
        '    secretTemplates:',
        f'        - name: {SECRET_NAME}',
        '          type: kubernetes.io/dockerconfigjson',
        '          stringData:',
        '            .dockerconfigjson: ' + json.dumps(json.dumps(config, separators=(',', ':'))),
        '',
    ])
    result = subprocess.run(
        # Destinataires et suffixe explicites : ils priment sur la règle que sops déduirait du nom.
        [sops, 'encrypt', '--filename-override', TARGET, '--input-type', 'yaml', '--output-type', 'yaml',
         '--encrypted-suffix', 'Templates', '--age', ','.join(keys)],
        # UTF-8 explicite : sous Windows, `text=True` seul encoderait l'en-tête accentué en cp1252.
        input=document, capture_output=True, text=True, encoding='utf-8', cwd=repo,
    )
    if result.returncode != 0:
        sys.exit('Échec du chiffrement :\n' + result.stderr.strip())
    encrypted = result.stdout
    if token in encrypted or config['auths']['ghcr.io']['auth'] in encrypted:
        sys.exit('Refus : le jeton apparaîtrait en clair dans le fichier chiffré.')
    found = re.findall(r'recipient: (age1[0-9a-z]+)', encrypted)
    if sorted(found) != sorted(keys):
        sys.exit('Refus : destinataires inattendus dans le fichier chiffré.')
    target.write_text(encrypted, encoding='utf-8', newline='\n')
    print(f'Écrit : {target} ({len(keys)} destinataires). Committer ce fichier avec values.yaml.')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
