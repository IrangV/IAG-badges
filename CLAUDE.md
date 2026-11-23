# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

EventFlow: an event-management app (originally generated with Codex). The current slice is an accreditation/badge editor: Angular 22 frontend (`Front/`), single-file FastAPI backend (`Back/main.py`), MySQL via Docker Compose. All UI text, API error messages and docs are in French — keep it that way. `docs/DESIGN.md` describes the UX direction (forest/ivory/sage palette, left field library / centre badge / right properties layout, keyboard and numeric alternatives to drag-and-drop, accessibility requirements).

The environment is Windows (PowerShell); the Python venv lives at `Back/.venv` and is invoked via `.venv/Scripts/python.exe`.

## Commands

Frontend (from `Front/`):
```powershell
npm ci
npm start          # ng serve on :4200, proxies /api -> 127.0.0.1:8000 (proxy.conf.json)
npm run build      # strict production build; this is the frontend's only check (no test runner, schematics use skipTests)
npx prettier --write src   # printWidth 100, single quotes, angular parser for .html
```

Backend (from repo root, needs `.env` copied from `.env.example` with real values):
```powershell
docker compose up -d
python -m venv Back/.venv
Back/.venv/Scripts/python.exe -m pip install -r Back/requirements.txt
cd Back
# create tables, admin/invite roles and the only local user (reads ADMIN_USERNAME, ADMIN_PASSWORD_HASH = argon2 hash, JWT_SECRET >= 32 chars)
.venv/Scripts/python.exe -c "from dotenv import load_dotenv; load_dotenv('../.env'); from main import bootstrap; bootstrap()"
.venv/Scripts/python.exe -m uvicorn main:app --reload --env-file ../.env   # Swagger at :8000/docs
```
`python-dotenv` is used above but is not in `requirements.txt` (it comes in via `uvicorn[standard]`).

Tests (from `Back/`):
```powershell
.venv/Scripts/python.exe -m pytest tests -q
.venv/Scripts/python.exe -m pytest tests/test_api.py::test_field_write_and_read_permissions -q
```
Tests use in-memory SQLite: `test_api.py` sets `DATABASE_URL`/`JWT_SECRET` env vars *before* importing `main`, then the `client` fixture replaces `main.Sessions` with a StaticPool SQLite sessionmaker and seeds `admin`/`editor` roles and users. Any new code must go through `main.Sessions` (not a captured engine/session) to stay testable this way.

## Backend architecture (`Back/main.py`)

- Models: `Role(name, grants JSON)`, `User(username, argon2 password, role, badge_id, name, email)`, `Template(id, data JSON)` — a template's whole badge document is stored as one JSON blob — and `Project(id, data JSON)` for accreditation generation (`ProjectBody`: name, event, required `startDate`/`endDate` as timezone-less `AAAA-MM-JJ` strings with end ≥ start, templateId, template snapshot, `people: list[Person]`; `/api/projects` GET list/GET one/PUT, coarse `projects` grant only). The schema is managed by **Alembic** (`Back/migrations/versions/`, `Back/alembic.ini`): `bootstrap()` calls `migrate(engine)`, which stamps a pre-Alembic database (tables present, no `alembic_version`) at `BASELINE_REVISION` (`0001`) then runs `upgrade head`. Any model change needs a new revision (from `Back/`, with `DATABASE_URL` set: `.venv/Scripts/alembic.exe revision --autogenerate -m "..."`, review it, then `alembic check`); `test_migrations_build_the_model_schema` fails if migrations and models diverge. `migrations/env.py` imports `main` for the metadata and reuses the connection passed by `migrate()`.
- **Authorization is a global HTTP middleware**, not per-route dependencies. Everything under `/api/` except `/api/login` and `/api/health` requires a HS256 JWT (4h, `sub` = username). The middleware re-reads the user and role from the DB on every request (role changes apply to existing tokens), stores `request.state.grants`/`username`, and does a coarse check: resource = second path segment (`/api/<resource>/...`), action = `read` for GET else `write`; denied if the role has no rules for that resource/action (`me` is exempt). New endpoints must therefore live under a path whose first segment is a resource name in the grants.
- **Field-level permissions**: grants look like `{"templates": {"read": [...paths], "write": [...paths]}}`. Paths are dotted, lists are addressed with `*` (e.g. `fields.*.value`), `*` alone means everything, and a grant on a prefix covers its children (`allowed_path`). Reads are pruned with `filter_template`; writes are checked by diffing old vs new with `changed_paths` (lists of dicts with `id` are diffed by id) and rejecting any changed path not allowed. Known resources are hard-coded in `save_role`: `templates`, `participants`, `roles`, `projects`; `bootstrap()` resets the `admin` role to full grants on every resource. The `admin` role cannot be edited via the API, and creating accounts (`POST /api/participants`) requires `roles.write` to prevent privilege escalation.
- **Authentik SSO** (`/api/auth/login` → `/api/auth/callback`, exempt from the middleware): the provider is a public client (no secret) whose `id_token` is HS256-signed with a secret we don't hold, so the backend does the code exchange (PKCE + `state` in a signed `eventflow-oidc` cookie), takes the identity from the `userinfo` endpoint (not the unverifiable `id_token`), upserts `User(username='oidc:<sub>', password='', name, email)` — roles are managed in the app, never from Authentik groups: new accounts get the grant-less `invite` role (`DEFAULT_ROLE`) and an admin assigns one via `PUT /api/participants/{username}/role` (needs `roles.write`, not on yourself) — and redirects to the front with `#access_token=` (or `#login_error=`), which `Session` reads and strips. `/api/auth/logout` redirects to Authentik's `end_session_endpoint` (the front calls it on logout for `oidc:` users). Local `/api/login` is only for the `ADMIN_USERNAME` emergency account (bootstrap deletes the legacy `admin` user); empty passwords never match and `oidc:` usernames can't be created via the API. Tests monkeypatch `main.oidc_metadata`/`main.oidc_exchange`/`main.oidc_userinfo`.
- **Template ownership and sharing** (migration `0002`): `Template.owner` = creator (set on first `PUT /api/templates/{id}`); `NULL` = pre-sharing template, visible/writable by every role with `templates` grants (historical behaviour). Other users only see a template shared with them through `TemplateAccess(template_id, kind=user|group, principal, level=read|write)` — invisible templates are 404 on read *and* write, so an id can't be overwritten blindly. "Admin" here means role `admin` (`ADMIN_ROLE`, `is_admin`): only admins receive `write` (a non-admin is capped to `read`, i.e. read + generation, even through a write group; a direct user `write` to a non-admin is a 422), and only the admin owner manages a template's access (`GET/PUT /api/templates/{id}/access`; sharing an ownerless template makes the sharer its owner). Role field-level grants still apply on top. `GET /api/templates` adds `meta: {owner, ownerName, access, manage}` to each template — the front strips it (`readTemplate`) since `BadgeTemplate` forbids extra keys. `PATCH /api/templates/{id}` `{name}` renames (needs `write` access + `name` write grant); `DELETE /api/templates/{id}` is reserved to whoever `manage`s it and drops its shares. Groups (`Group` in table `user_groups` — `groups` is reserved in MySQL — and `GroupMember`) are private to the admin who created them (`/api/groups` CRUD, 404 on someone else's); deleting a group removes its shares. The `groups` grant exists only on the `admin` role (bootstrap + migration 0002, not accepted by `save_role`). `/api/me` returns `admin`.
- `badge_id` is an MD5 of 32 random bytes with a UNIQUE constraint; it identifies a badge (QR content via `/api/participants/{username}/qr`) and must never be used for authorization.
- Pydantic `BadgeTemplate`/`BadgeField`/`ZoneOptions`/`Backgrounds` mirror the whole front document with `extra='forbid'` (an unmodelled front property is a 422, never silently dropped) and enforce bounds (positions/sizes in percent 0–100, field kinds, formats A5/A6/A7/custom, hex colors, zone and pastille options, images as PNG/JPEG/WebP data URLs ≤ 5 Mo, `code` only on `text`/`access` fields and unique among `access` fields, `zones` only on `zones` fields, `pastille` only on `access` fields); `save_template` additionally rejects fields overflowing the badge and stores absent `code`/`zones`/`pastille` rather than `null`.

## Frontend architecture (`Front/src/app`)

- Standalone, zoneless-style Angular with OnPush and signals. `shell/` is the layout route (global sidebar menu, top bar, login dialog) with lazy children `''` → `editor/editor.page.ts`, `generation` → `generation/generation.page.ts` and `utilisateurs` → `users/users.page.ts` (role assignment, shown with `participants.read`). `session.ts` (root service) holds the JWT, `/api/me` grants, login/logout and an authenticated `api()` fetch helper. `ui/_ui.scss` is the base form/button/modal styling for the shell and generation pages (the editor keeps its own copy, deliberately not reordered). `icon.component.ts` provides inline SVG icons.
- `badge/badge.ts` holds the badge types, defaults and layout functions (`layoutZones`, `layoutPastille`, `normalize`) shared by the editor and `badge/badge-view.component.ts`, a read-only renderer that personalizes a template with a `Person` (name/firstname/function/photo values, `code` fields shown only if the person has the code, zones filtered by `ZoneAccess`, QR = person id).
- Generation (`generation/`): a project (name, event, template from server / editor draft / JSON upload, people) autosaves to IndexedDB (`project-store.ts`, last project in `eventflow-project-id`) and can be pushed to `/api/projects`. `generation.ts` derives import columns from the template, parses rows (SheetJS `xlsx`, installed from cdn.sheetjs.com, lazy-imported), and computes A4 imposition (`layout`: best portrait/landscape grid without rotation; `sheets`: back sheets mirror columns). The PDF is produced via `window.print()` on hidden `.print-sheets` with an injected `@page` size.
- `EditorPage` holds the entire editor state in signals and uses the experimental **Signal Forms** API (`@angular/forms/signals`: `form`, `FormField`, validators). There is no HttpClient or service layer: it calls the API with `fetch` and a Bearer token.
- The `Badge`/`BadgeField` (`badge/badge.ts`) and `Person`/`Project` (`generation/generation.ts`) TypeScript interfaces mirror the Pydantic models in `main.py` — change both together.
- Saving (`EditorPage.save()` → save dialog): "update" the server template matching `modelId` (only if its `meta.access` is `write`) or "save as new" (always a fresh id — never reuse `modelId` for a new template, that was the old "only one model" bug), plus an access editor (groups/users, read/write) for admins on a new template or one they manage. "Nouveau modèle" resets the draft with a new id. Types/helpers in `templates/access.ts`; "Mes modèles" page `models/models.page.ts` (route `modeles`: list, rename, delete, pencil → `/?modele=<id>`, which `EditorPage` opens after its first `loadModels()` then strips from the URL); admin groups page `groups/groups.page.ts` (route `groupes`, shown when `Session.admin()`).
- Persistence: the draft badge autosaves to `localStorage` (`eventflow-badge`, `eventflow-model-id`) so the editor works without a backend; the JWT is kept in `sessionStorage` (`eventflow-token`). After login it fetches `/api/me` to get grants, and `canWrite()` mirrors the backend path rules to disable controls (everything is writable when logged out).
- Printing uses physical dimensions (mm) of the active face; QR rendering uses the `qrcode` package with placeholder content.

## Current scope / not yet built

The UI targets admins with full template read access; partial-read profiles are supported by the API only. Not yet built: a UI to edit role grants (only assigning roles to users exists), linking generated people to server participants (`User.badge_id`), a true vector PDF export (printing goes through the browser dialog), multi-event/organization isolation, login rate limiting.
