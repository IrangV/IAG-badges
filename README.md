# EventFlow — gestion événementielle

Première tranche : atelier d’accréditations Angular 22.2, API FastAPI et schéma MySQL.

## Frontend

```powershell
cd Front
npm ci
npm start
```

Ouvrir http://localhost:4200. Le proxy `/api` cible `127.0.0.1:8000`.
L’éditeur fonctionne aussi sans serveur : son brouillon est sauvegardé dans le stockage local du navigateur. Les valeurs et le QR visibles sont des exemples, sans identité réelle. Éviter les photos personnelles sur un poste partagé.

Formats A5/A6/A7/personnalisé, recto-verso indépendant, images de fond, champs photo/nom/prénom/titre/texte/zones/QR/pastilles, déplacement au pointeur et aux flèches, redimensionnement par poignée ou valeurs numériques, suppression annulable, aperçu, duplication, réouverture des modèles serveur, export JSON et impression de la face active. L’impression utilise les dimensions physiques ; désactiver les en-têtes et choisir une échelle de 100 % dans le navigateur. L’imposition et le PDF recto-verso de production ne font pas partie de cette tranche.

## Backend et MySQL

Depuis la racine, copier `.env.example` vers `.env` et remplacer toutes les valeurs (`ADMIN_PASSWORD_HASH` : empreinte argon2 du mot de passe du compte local, commande de génération dans `.env.example`). Charger les variables dans le terminal ou utiliser `--env-file` avec uvicorn. Docker Compose lit automatiquement `.env` pour MySQL.

```powershell
docker compose up -d
python -m venv Back/.venv
Back/.venv/Scripts/python.exe -m pip install -r Back/requirements.txt
cd Back
# Charger .env, créer les tables, les rôles admin/invite et le compte local ADMIN_USERNAME :
.venv/Scripts/python.exe -c "from dotenv import load_dotenv; load_dotenv('../.env'); from main import bootstrap; bootstrap()"
.venv/Scripts/python.exe -m uvicorn main:app --reload --env-file ../.env
```

Se connecter via le bouton en bas de la barre latérale avec le compte FFvolley, ou « Compte local » avec `ADMIN_USERNAME` (seul compte local, accès de secours ; l’ancien compte `admin` est supprimé par bootstrap). Swagger : http://127.0.0.1:8000/docs.

### Connexion Authentik (FFvolley)

Le bouton « Se connecter avec le compte FFvolley » passe par `GET /api/auth/login` : l’API redirige vers Authentik (client public : code d’autorisation + PKCE S256, `state` et vérificateur dans un cookie signé de 10 minutes), échange le code sur `/api/auth/callback`, lit l’identité et les groupes sur l’endpoint `userinfo` d’Authentik avec le jeton d’accès obtenu, puis renvoie le JWT EventFlow au front dans le fragment d’URL. Variables `OIDC_*` dans `.env.example`.

- Dans Authentik, déclarer l’URI de redirection `OIDC_REDIRECT_URI` (en local : `http://localhost:4200/api/auth/callback`, via le proxy Angular ; en production, l’URL publique du front suivie de `/api/auth/callback`).
- Les rôles se gèrent dans EventFlow, pas dans Authentik : un compte est créé à la première connexion sous l’identifiant `oidc:<sub>` avec le rôle `invite` (aucun droit), son nom et son courriel étant mis à jour à chaque connexion. Un administrateur lui attribue un rôle sur la page « Utilisateurs » (`GET /api/participants`, `PUT /api/participants/{username}/role`, qui exige `roles.write` ; on ne peut pas modifier son propre rôle).
- Les comptes Authentik n’ont pas de mot de passe local et ne peuvent pas se confondre avec un compte local.
- La déconnexion d’un compte FFvolley ferme aussi la session Authentik (`/api/auth/logout` → `end_session_endpoint`). Authentik exécute alors le flux d’invalidation du fournisseur : pour fermer réellement la session Authentik, ce flux doit contenir une étape « User Logout ».

Le middleware vérifie un JWT HS256 expirant après 4 heures et relit le rôle en base à chaque requête. Une modification de rôle prend donc effet immédiatement. Refus par défaut, contrôle de chaque propriété écrite et filtrage des informations lues. Argon2 pour les mots de passe. L’identifiant MD5 est calculé à partir de 32 octets aléatoires, avec contrainte UNIQUE en base ; il sert à identifier un badge, jamais à autoriser une API.

Permissions `resource → read/write → chemins`, administrables avec `GET /api/roles` et `PUT /api/roles/{name}`. Ressources : `templates`, `participants`, `roles`. Exemples : `name`, `fields`, `fields.*.value`, `backgrounds.front` ou `*`. Un droit sur `fields` couvre ses propriétés imbriquées. Le rôle admin est réservé. La création de comptes (`POST /api/participants`) nécessite également `roles.write` pour éviter l’élévation de privilèges.

```json
{"grants":{"templates":{"read":["name","fields.*.value"],"write":["fields.*.value"]}}}
```

L’interface actuelle est destinée aux administrateurs disposant de la lecture complète d’un modèle. Les profils de lecture partielle sont pris en charge par l’API ; leur interface dédiée et l’interface de gestion des rôles restent à ajouter. Les rôles s’appliquent globalement : la gestion multi-événement et l’isolation des organisations restent à construire.

## Vérifications

```powershell
cd Front
npm run build
cd ../Back
.venv/Scripts/python.exe -m pytest tests -q
```

Les tests API utilisent SQLite en mémoire pour vérifier les règles d’autorisation, les JWT, les bornes des champs et les identifiants/QR. Valider aussi une instance MySQL avant déploiement.

## Migrations du schéma

Le schéma est versionné avec Alembic (`Back/migrations/versions/`). `bootstrap()` (lancé par `python main.py`, c’est-à-dire par le Job du chart en production) applique les migrations manquantes ; une base créée avant Alembic est d’abord marquée à la révision initiale `0001`, sans rien recréer.

Après toute modification d’un modèle SQLAlchemy de `main.py`, créer une révision depuis `Back/`, avec `DATABASE_URL` pointant vers une base à jour (MySQL local) :

```powershell
.venv/Scripts/alembic.exe revision --autogenerate -m "ajouter la colonne x"
# relire le fichier créé dans migrations/versions/, puis :
.venv/Scripts/alembic.exe upgrade head
.venv/Scripts/alembic.exe check      # « No new upgrade operations detected »
```

Le test `test_migrations_build_the_model_schema` échoue si les migrations et les modèles divergent.

## Images Docker et publication

Deux workflows GitHub Actions construisent les images sur GHCR (`.github/workflows/`) :

| Workflow | Image | Avant l’image |
|---|---|---|
| `api.yml` (modifs de `Back/`) | `ghcr.io/ffvolley/ffvolley-evenementiel-api` | tests (SQLite), puis migrations contre un MySQL 8.4.13 : `python main.py` deux fois, `alembic check`, aller-retour `downgrade base` / `upgrade head` |
| `web.yml` (modifs de `Front/`) | `ghcr.io/ffvolley/ffvolley-evenementiel-web` | build Angular strict, dans le Dockerfile |

Une pull request construit sans publier. Un push sur `main` publie `main` et `sha-<court>` (essais). Une **étiquette Git `vX.Y.Z`** publie `X.Y.Z`, la seule forme que le chart de production doit référencer :

```powershell
git tag v0.1.0
git push origin v0.1.0
```

Puis, dans `infra-hebergement-apps-argocd`, passer `api.image.tag` et `web.image.tag` de `charts/evenementiel/values.yaml` à `0.1.0`. Au déploiement, le Job de bootstrap (`python main.py`) applique les migrations de l’image avant le remplacement des pods API.

Les images sont **privées** (elles héritent de la visibilité du dépôt) : le cluster les télécharge avec un PAT `read:packages` du compte de service FFvolleyTTN, chiffré dans le chart. Pour le poser ou le renouveler (jeton demandé sans affichage, vérifié auprès de GHCR, chiffré avec les clés publiques de `.sops.yaml`) :

```powershell
Back/.venv/Scripts/python.exe outils/poser-secret-ghcr.py ../infra-hebergement-apps-argocd
```

## Étapes suivantes

Gestion métier des participants, liaison des champs aux données, génération de badges en lot et PDF recto-verso, administration visuelle des rôles, planning, tenues, traiteur et scan/émargement avec journal d’audit. Avant exposition publique : HTTPS, limitation des tentatives de connexion, stratégie de sauvegarde et revue de sécurité.
