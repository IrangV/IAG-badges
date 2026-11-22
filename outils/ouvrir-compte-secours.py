"""Ouvre le compte local de secours d'EventFlow en production.

Demande un mot de passe (deux fois, sans l'afficher), en calcule l'empreinte argon2 et l'écrit,
chiffrée, dans la clé `admin-password-hash` du SopsSecret du chart. Le mot de passe n'est écrit
nulle part ; l'empreinte passe à `sops` par l'entrée standard, jamais en argument.

Prérequis : `sops` dans le PATH et une clé age destinataire du fichier (SOPS_AGE_KEY_FILE).

    Back\\.venv\\Scripts\\python.exe outils\\ouvrir-compte-secours.py ^
        ..\\infra-hebergement-apps-argocd\\charts\\evenementiel\\templates\\05-secret.sops.yaml

⚠️ Le Job de bootstrap ne crée le compte que s'il n'existe pas encore en base : à faire AVANT le
premier déploiement. Ensuite, l'empreinte se change en base (UPDATE users SET password = ...).
"""
import getpass
import json
import shutil
import subprocess
import sys

from pwdlib import PasswordHash

KEY = '["spec"]["secretTemplates"][0]["stringData"]["admin-password-hash"]'
MIN_LENGTH = 16


def main(path):
    sops = shutil.which('sops')
    if not sops:
        sys.exit('sops est introuvable dans le PATH.')
    # Lecture préalable : échoue tôt si la clé age manque, avant de demander le mot de passe.
    check = subprocess.run([sops, 'decrypt', '--extract', KEY, path], capture_output=True, text=True)
    if check.returncode != 0:
        sys.exit('Impossible de déchiffrer le fichier :\n' + check.stderr.strip())
    password = getpass.getpass(f'Mot de passe du compte de secours ({MIN_LENGTH} caractères minimum) : ')
    if len(password) < MIN_LENGTH:
        sys.exit(f'Mot de passe trop court : {MIN_LENGTH} caractères minimum.')
    if getpass.getpass('Confirmation : ') != password:
        sys.exit('Les deux saisies diffèrent.')
    hasher = PasswordHash.recommended()
    digest = hasher.hash(password)
    assert digest.startswith('$argon2') and hasher.verify(password, digest)
    result = subprocess.run([sops, 'set', '--value-stdin', path, KEY], input=json.dumps(digest), text=True, capture_output=True)
    if result.returncode != 0:
        sys.exit("sops n'a pas pu écrire l'empreinte :\n" + result.stderr.strip())
    written = subprocess.run([sops, 'decrypt', '--extract', KEY, path], capture_output=True, text=True, check=True).stdout
    if not hasher.verify(password, written):
        sys.exit("Vérification échouée : l'empreinte relue ne correspond pas au mot de passe.")
    print('Empreinte écrite et vérifiée. Ranger le mot de passe dans le gestionnaire, puis committer le fichier.')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
