"""Opens EventFlow's local emergency account in production.

Asks for a password (twice, without echoing it), computes its argon2 hash and writes it,
encrypted, into the `admin-password-hash` key of the chart's SopsSecret. The password is written
nowhere; the hash is passed to `sops` through standard input, never as an argument.

Requirements: `sops` in the PATH and an age key that is a recipient of the file (SOPS_AGE_KEY_FILE).

    Back\\.venv\\Scripts\\python.exe tools\\open-emergency-account.py ^
        ..\\infra-hosting-apps-argocd\\charts\\eventflow\\templates\\05-secret.sops.yaml

⚠️ The bootstrap Job only creates the account if it does not exist in the database yet: do this
BEFORE the first deployment. Afterwards, the hash is changed in the database (UPDATE users SET password = ...).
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
        sys.exit('sops cannot be found in the PATH.')
    # Read first: fails early if the age key is missing, before asking for the password.
    check = subprocess.run([sops, 'decrypt', '--extract', KEY, path], capture_output=True, text=True)
    if check.returncode != 0:
        sys.exit('Unable to decrypt the file:\n' + check.stderr.strip())
    password = getpass.getpass(f'Emergency account password ({MIN_LENGTH} characters minimum): ')
    if len(password) < MIN_LENGTH:
        sys.exit(f'Password too short: {MIN_LENGTH} characters minimum.')
    if getpass.getpass('Confirm: ') != password:
        sys.exit('The two entries differ.')
    hasher = PasswordHash.recommended()
    digest = hasher.hash(password)
    assert digest.startswith('$argon2') and hasher.verify(password, digest)
    result = subprocess.run([sops, 'set', '--value-stdin', path, KEY], input=json.dumps(digest), text=True, capture_output=True)
    if result.returncode != 0:
        sys.exit('sops could not write the hash:\n' + result.stderr.strip())
    written = subprocess.run([sops, 'decrypt', '--extract', KEY, path], capture_output=True, text=True, check=True).stdout
    if not hasher.verify(password, written):
        sys.exit('Verification failed: the hash read back does not match the password.')
    print('Hash written and verified. Store the password in the password manager, then commit the file.')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
