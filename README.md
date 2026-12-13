# IAG badges — event management

First slice: an Angular 22.2 badge workshop, a FastAPI API and a MySQL schema.

## Frontend

```powershell
cd Front
npm ci
npm start
```

Open http://localhost:4200. The `/api` proxy targets `127.0.0.1:8000`.
The editor also works without a server: its draft is saved in the browser's local storage. The values and QR code shown are samples, with no real identity. Avoid personal photos on a shared workstation.

A5/A6/A7/custom formats, independent front and back, background images, photo/last name/first name/title/text/zones/QR/dot fields, moving with the pointer and arrow keys, resizing with a handle or numeric values, undoable deletion, preview, duplication, reopening server templates, JSON export and printing of the active side. Printing uses physical dimensions; disable headers and choose a 100% scale in the browser. Imposition and production double-sided PDF are not part of this slice.

The current project is chosen or created with the selector at the top of the left menu and is shared by every page; it is saved with its badge templates, its people and its imported people file. Bulk generation: a project groups as many badge templates as needed (each with its own background, format, fields, name and code). The Excel/CSV file of people contains every option of every template, plus a "Template" column where you enter each person's template code (the "Templates" sheet of the downloaded file). When adding a template whose code or zone numbering resembles that of another template in the project, the application offers to reuse the existing name. Each template is printed on its own sheets, at its own format.

## Backend and MySQL

From the root, copy `.env.example` to `.env` and replace every value (`ADMIN_PASSWORD_HASH`: argon2 hash of the local account's password; the command to generate it is in `.env.example`). Load the variables into the terminal or use `--env-file` with uvicorn. Docker Compose reads `.env` automatically for MySQL.

```powershell
docker compose up -d
python -m venv Back/.venv
Back/.venv/Scripts/python.exe -m pip install -r Back/requirements.txt
cd Back
# Load .env, create the tables, the admin/invite roles and the ADMIN_USERNAME local account:
.venv/Scripts/python.exe -c "from dotenv import load_dotenv; load_dotenv('../.env'); from main import bootstrap; bootstrap()"
.venv/Scripts/python.exe -m uvicorn main:app --reload --env-file ../.env
```

Sign in with the button at the bottom of the sidebar using the SSO account, or "Local account" with `ADMIN_USERNAME` (the only local account, for emergency access; the former `admin` account is deleted by bootstrap). Swagger: http://127.0.0.1:8000/docs.

### Authentik sign-in (SSO)

The "Sign in with single sign-on (SSO)" button goes through `GET /api/auth/login`: the API redirects to Authentik (public client: authorization code + PKCE S256, `state` and verifier in a signed 10-minute cookie), exchanges the code on `/api/auth/callback`, reads the identity and groups from Authentik's `userinfo` endpoint with the access token obtained, then returns the EventFlow JWT to the front end in the URL fragment. `OIDC_*` variables are in `.env.example`.

- In Authentik, declare the redirect URI `OIDC_REDIRECT_URI` (locally: `http://localhost:4200/api/auth/callback`, through the Angular proxy; in production, the front end's public URL followed by `/api/auth/callback`).
- Roles are managed in EventFlow, not in Authentik: an account is created on first sign-in under the identifier `oidc:<sub>` with the `invite` role (no permissions), and its name and e-mail are updated on every sign-in. An administrator assigns it a role on the "Users" page (`GET /api/participants`, `PUT /api/participants/{username}/role`, which requires `roles.write`; you cannot change your own role).
- Authentik accounts have no local password and cannot be confused with a local account.
- Signing out of an SSO account also closes the Authentik session (`/api/auth/logout` → `end_session_endpoint`). Authentik then runs the provider's invalidation flow: to actually close the Authentik session, this flow must contain a "User Logout" stage.

The middleware verifies an HS256 JWT that expires after 4 hours and re-reads the role from the database on every request, so a role change takes effect immediately. Deny by default, checks on every written property and filtering of the information read. Argon2 for passwords. The MD5 identifier is computed from 32 random bytes, with a UNIQUE constraint in the database; it identifies a badge and is never used to authorize an API call.

Permissions are `resource → read/write → paths`, managed with `GET /api/roles` and `PUT /api/roles/{name}`. Resources: `templates`, `participants`, `roles`. Examples: `name`, `fields`, `fields.*.value`, `backgrounds.front` or `*`. A permission on `fields` covers its nested properties. The admin role is reserved. Creating accounts (`POST /api/participants`) also requires `roles.write` to prevent privilege escalation.

```json
{"grants":{"templates":{"read":["name","fields.*.value"],"write":["fields.*.value"]}}}
```

The current interface is intended for administrators with full read access to a template. Partial-read profiles are supported by the API; their dedicated interface and the role management interface are still to be added. Roles apply globally: multi-event management and organization isolation are still to be built.

## Checks

```powershell
cd Front
npm run build
cd ../Back
.venv/Scripts/python.exe -m pytest tests -q
```

The API tests use in-memory SQLite to check the authorization rules, JWTs, field bounds and identifiers/QR codes. Also validate against a MySQL instance before deployment.

## Schema migrations

The schema is versioned with Alembic (`Back/migrations/versions/`). `bootstrap()` (run by `python main.py`, i.e. by the chart's Job in production) applies missing migrations; a database created before Alembic is first stamped at the initial revision `0001`, without recreating anything.

After any change to an SQLAlchemy model in `main.py`, create a revision from `Back/`, with `DATABASE_URL` pointing to an up-to-date database (local MySQL):

```powershell
.venv/Scripts/alembic.exe revision --autogenerate -m "add column x"
# review the file created in migrations/versions/, then:
.venv/Scripts/alembic.exe upgrade head
.venv/Scripts/alembic.exe check      # "No new upgrade operations detected"
```

The `test_migrations_build_the_model_schema` test fails if the migrations and the models diverge.

## Docker images and publishing

Two GitHub Actions workflows build the images on GHCR (`.github/workflows/`):

| Workflow | Image | Before the image |
|---|---|---|
| `api.yml` (changes to `Back/`) | `ghcr.io/my-organisation/eventflow-api` | tests (SQLite), then migrations against MySQL 8.4.13: `python main.py` twice, `alembic check`, `downgrade base` / `upgrade head` round trip |
| `web.yml` (changes to `Front/`) | `ghcr.io/my-organisation/eventflow-web` | strict Angular build, in the Dockerfile |

A pull request builds without publishing. A push to `main` publishes `main` and `sha-<short>` (for trials). A **Git tag `vX.Y.Z`** publishes `X.Y.Z`, the only form the production chart should reference:

```powershell
git tag v0.1.0
git push origin v0.1.0
```

Then, in `infra-hosting-apps-argocd`, set `api.image.tag` and `web.image.tag` in `charts/eventflow/values.yaml` to `0.1.0`. On deployment, the bootstrap Job (`python main.py`) applies the image's migrations before the API pods are replaced.

The images are **private** (they inherit the repository's visibility): the cluster downloads them with a `read:packages` PAT from the ci-service-account service account, encrypted in the chart. To set or renew it (token requested without being displayed, checked against GHCR, encrypted with the public keys from `.sops.yaml`):

```powershell
Back/.venv/Scripts/python.exe tools/set-ghcr-secret.py ../infra-hosting-apps-argocd
```

## Next steps

Business management of participants, binding fields to data, batch badge generation and double-sided PDF, visual role administration, scheduling, outfits, catering and scanning/check-in with an audit log. Before public exposure: HTTPS, sign-in rate limiting, a backup strategy and a security review.
