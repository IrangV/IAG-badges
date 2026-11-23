import base64
import hashlib
import io
import os
import secrets
import re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import quote, urlencode, urlsplit

import httpx
import jwt
import qrcode
from alembic import command as alembic_command
from alembic.config import Config as AlembicConfig
from fastapi import FastAPI, HTTPException, Request, Depends
from fastapi.responses import JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator
from pwdlib import PasswordHash
from sqlalchemy import JSON, ForeignKey, String, UniqueConstraint, and_, create_engine, delete, inspect, or_, select
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker, Session


class Base(DeclarativeBase):
    pass


class Role(Base):
    __tablename__ = 'roles'
    name: Mapped[str] = mapped_column(String(80), primary_key=True)
    grants: Mapped[dict] = mapped_column(JSON)


class User(Base):
    __tablename__ = 'users'
    username: Mapped[str] = mapped_column(String(120), primary_key=True)
    password: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(80))
    badge_id: Mapped[str] = mapped_column(String(32), unique=True)
    # Renseignés par Authentik à chaque connexion : permettent de reconnaître un compte « oidc:<sub> ».
    name: Mapped[str] = mapped_column(String(200), default='')
    email: Mapped[str] = mapped_column(String(254), default='')


class Template(Base):
    __tablename__ = 'templates'
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    data: Mapped[dict] = mapped_column(JSON)
    # Créateur du modèle. NULL : modèle antérieur aux autorisations, visible de tous les rôles qui
    # lisent les modèles (comportement historique) jusqu’à ce qu’un administrateur le partage.
    owner: Mapped[str | None] = mapped_column(String(120), default=None)


class TemplateAccess(Base):
    """Accès accordé par le propriétaire d’un modèle à un utilisateur ou à l’un de ses groupes."""
    __tablename__ = 'template_access'
    template_id: Mapped[str] = mapped_column(String(32), ForeignKey('templates.id'), primary_key=True)
    kind: Mapped[str] = mapped_column(String(5), primary_key=True)  # « user » ou « group »
    principal: Mapped[str] = mapped_column(String(120), primary_key=True)  # username ou id du groupe
    level: Mapped[str] = mapped_column(String(5))  # « read » ou « write »


class Group(Base):
    """Groupe d’utilisateurs propre à l’administrateur qui l’a créé."""
    # « groups » est un mot réservé de MySQL 8.
    __tablename__ = 'user_groups'
    __table_args__ = (UniqueConstraint('owner', 'name'),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    owner: Mapped[str] = mapped_column(String(120))
    name: Mapped[str] = mapped_column(String(150))


class GroupMember(Base):
    __tablename__ = 'group_members'
    group_id: Mapped[str] = mapped_column(String(32), ForeignKey('user_groups.id'), primary_key=True)
    username: Mapped[str] = mapped_column(String(120), primary_key=True)


class Project(Base):
    __tablename__ = 'projects'
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    data: Mapped[dict] = mapped_column(JSON)


engine = create_engine(os.environ.get('DATABASE_URL', 'mysql+pymysql://eventflow:eventflow@localhost/eventflow'), pool_pre_ping=True)
Sessions = sessionmaker(engine)
app = FastAPI(title='EventFlow API', version='0.1.0')
password_hash = PasswordHash.recommended()


def secret():
    value = os.environ.get('JWT_SECRET', '')
    if len(value) < 32:
        raise RuntimeError('JWT_SECRET must contain at least 32 characters')
    return value


def new_badge_id():
    return hashlib.md5(secrets.token_bytes(32), usedforsecurity=False).hexdigest()


def database():
    with Sessions() as session:
        yield session


DB = Annotated[Session, Depends(database)]


def allows(grants, resource, action, field='*'):
    rules = grants.get(resource, {})
    allowed = rules.get(action, [])
    return any(rule == '*' or rule == field or (rule.endswith('.*') and field.startswith(rule[:-1])) for rule in allowed)


@app.middleware('http')
async def authorization(request: Request, call_next):
    if not request.url.path.startswith('/api/') or request.url.path in ('/api/login', '/api/health', '/api/auth/login', '/api/auth/callback', '/api/auth/logout'):
        return await call_next(request)
    token = request.headers.get('authorization', '').removeprefix('Bearer ')
    try:
        claims = jwt.decode(token, secret(), algorithms=['HS256'], options={'require': ['exp', 'sub']})
        with Sessions() as session:
            user = session.get(User, claims['sub'])
            role = session.get(Role, user.role) if user else None
            if not role:
                return JSONResponse({'detail': 'Session invalide'}, status_code=401)
            request.state.grants = role.grants
            request.state.username = user.username
            request.state.role = user.role
            request.state.name = user.name or user.username
        resource = request.url.path.split('/')[2]
        action = 'read' if request.method == 'GET' else 'write'
        if resource != 'me' and not request.state.grants.get(resource, {}).get(action):
            return JSONResponse({'detail': 'Accès interdit'}, status_code=403)
    except (jwt.InvalidTokenError, RuntimeError):
        return JSONResponse({'detail': 'Authentification requise'}, status_code=401)
    return await call_next(request)


class Login(BaseModel):
    username: str
    password: str


def issue_token(username):
    return jwt.encode({'sub': username, 'exp': datetime.now(timezone.utc) + timedelta(hours=4)}, secret(), algorithm='HS256')


@app.post('/api/login')
def login(body: Login, db: DB):
    user = db.get(User, body.username)
    # Les comptes Authentik n’ont pas de mot de passe local.
    if not user or not user.password or not password_hash.verify(body.password, user.password):
        raise HTTPException(401, 'Identifiants incorrects')
    return {'access_token': issue_token(user.username), 'token_type': 'bearer'}


# Connexion OpenID Connect (Authentik), client public : l’API échange le code avec PKCE, lit l’identité
# sur userinfo puis délivre son propre JWT au front.
OIDC_PREFIX = 'oidc:'
OIDC_COOKIE = 'eventflow-oidc'
# Rôle sans aucun droit des comptes créés à la première connexion Authentik.
DEFAULT_ROLE = 'invite'
oidc_cache = {}


def oidc_settings():
    settings = {key: os.environ.get('OIDC_' + key.upper(), '') for key in ('issuer', 'client_id', 'redirect_uri')}
    if not all(settings.values()):
        raise HTTPException(503, 'Connexion Authentik non configurée')
    return settings


def oidc_metadata(issuer):
    if issuer not in oidc_cache:
        response = httpx.get(issuer.rstrip('/') + '/.well-known/openid-configuration', timeout=10)
        response.raise_for_status()
        oidc_cache[issuer] = response.json()
    return oidc_cache[issuer]


def oidc_exchange(settings, code, verifier):
    response = httpx.post(oidc_metadata(settings['issuer'])['token_endpoint'], timeout=10, data={
        'grant_type': 'authorization_code', 'code': code, 'redirect_uri': settings['redirect_uri'], 'code_verifier': verifier,
        'client_id': settings['client_id'],
    })
    response.raise_for_status()
    return response.json()


def oidc_userinfo(settings, access_token):
    # L’id_token d’Authentik est signé en HS256 avec un secret que le client public ne détient pas :
    # l’identité vient donc de userinfo, interrogé en TLS avec le jeton d’accès tout juste obtenu.
    response = httpx.get(oidc_metadata(settings['issuer'])['userinfo_endpoint'], timeout=10, headers={'Authorization': 'Bearer ' + access_token})
    response.raise_for_status()
    return response.json()


def front_url(settings, fragment=''):
    origin = urlsplit(settings['redirect_uri'])
    return f'{origin.scheme}://{origin.netloc}/' + (f'#{fragment}' if fragment else '')


@app.get('/api/auth/login')
def oidc_login():
    settings = oidc_settings()
    try:
        metadata = oidc_metadata(settings['issuer'])
    except httpx.HTTPError:
        raise HTTPException(502, 'Authentik est injoignable') from None
    # PKCE lie le code à ce navigateur (cookie signé) : un code intercepté ou injecté est inutilisable.
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b'=').decode()
    response = RedirectResponse(metadata['authorization_endpoint'] + '?' + urlencode({
        'response_type': 'code', 'client_id': settings['client_id'], 'redirect_uri': settings['redirect_uri'],
        'scope': 'openid profile email', 'state': state, 'code_challenge': challenge, 'code_challenge_method': 'S256',
    }), status_code=302)
    pending = jwt.encode({'state': state, 'verifier': verifier, 'exp': datetime.now(timezone.utc) + timedelta(minutes=10)}, secret(), algorithm='HS256')
    response.set_cookie(OIDC_COOKIE, pending, max_age=600, path='/api/auth', httponly=True, samesite='lax', secure=settings['redirect_uri'].startswith('https://'))
    return response


@app.get('/api/auth/callback')
def oidc_callback(request: Request, db: DB, code: str = '', state: str = '', error: str = ''):
    settings = oidc_settings()

    def redirect(fragment):
        # Fragment : le jeton n’est ni envoyé au serveur ni journalisé, le front l’efface aussitôt lu.
        response = RedirectResponse(front_url(settings, fragment), status_code=302)
        response.delete_cookie(OIDC_COOKIE, path='/api/auth')
        return response

    def failure(message):
        return redirect('login_error=' + quote(message))

    if error:
        return failure('Connexion annulée ou refusée par Authentik.')
    try:
        pending = jwt.decode(request.cookies.get(OIDC_COOKIE, ''), secret(), algorithms=['HS256'])
    except jwt.InvalidTokenError:
        return failure('Connexion expirée. Recommencez.')
    if not code or not secrets.compare_digest(state, pending['state']):
        return failure('Réponse d’Authentik invalide. Recommencez.')
    try:
        tokens = oidc_exchange(settings, code, pending['verifier'])
        claims = oidc_userinfo(settings, tokens['access_token'])
        if not isinstance(claims.get('sub'), str) or not claims['sub']:
            raise ValueError
    except (httpx.HTTPError, KeyError, ValueError, TypeError, AttributeError):
        return failure('Échec de la connexion Authentik.')
    # Préfixe : un compte Authentik ne peut jamais prendre la place d’un compte local.
    username = OIDC_PREFIX + claims['sub']
    name = str(claims.get('name') or claims.get('preferred_username') or '')[:200]
    email = str(claims.get('email') or '')[:254]
    # Les rôles se gèrent dans EventFlow : un nouveau compte n’a aucun droit tant qu’on ne lui en attribue pas.
    if not db.get(Role, DEFAULT_ROLE):
        db.add(Role(name=DEFAULT_ROLE, grants={}))
    if user := db.get(User, username):
        user.name, user.email = name, email
    else:
        db.add(User(username=username, password='', role=DEFAULT_ROLE, name=name, email=email, badge_id=new_badge_id()))
    db.commit()
    return redirect('access_token=' + issue_token(username))


@app.get('/api/auth/logout')
def oidc_logout():
    # Le front a déjà oublié son jeton EventFlow ; il reste à fermer la session Authentik.
    settings = oidc_settings()
    try:
        endpoint = oidc_metadata(settings['issuer'])['end_session_endpoint']
    except (httpx.HTTPError, KeyError):
        return RedirectResponse(front_url(settings), status_code=302)
    return RedirectResponse(endpoint + '?' + urlencode({'client_id': settings['client_id'], 'post_logout_redirect_uri': front_url(settings)}), status_code=302)


@app.get('/api/health')
def health():
    return {'status': 'ok'}


@app.get('/api/me')
def me(request: Request):
    return {'username': request.state.username, 'name': request.state.name, 'grants': request.state.grants, 'admin': is_admin(request)}


# Rôle « administrateur » au sens des autorisations de modèles : seul à pouvoir créer des groupes,
# partager un modèle et recevoir un accès en écriture sur le modèle d’un autre.
ADMIN_ROLE = 'admin'


def is_admin(request):
    return request.state.role == ADMIN_ROLE


HexColor = Annotated[str, Field(pattern='^#[0-9a-fA-F]{6}$')]
ZoneShape = Literal['round', 'square', 'triangle']
# Image importée côté front (PNG, JPEG ou WebP de 5 Mo maximum), encodée en data URL base64.
ImageData = Annotated[str, Field(max_length=7_000_000, pattern=r'^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$')]


class ZoneOptions(BaseModel):
    model_config = ConfigDict(extra='forbid')
    count: int = Field(default=4, ge=1, le=26)
    shape: ZoneShape = 'round'
    shapes: list[ZoneShape | None] = Field(default=[], max_length=26)
    labels: Literal['numbers', 'letters'] = 'numbers'
    rows: int = Field(default=1, ge=1, le=26)
    margin: float = Field(default=1.5, ge=0, le=20)
    padding: float = Field(default=1, ge=0, le=20)
    colors: list[HexColor] = Field(default=['#c8102e', '#0057b8', '#00843d', '#f2a900'], max_length=26)
    allAccess: bool = False
    allAccessColor: HexColor = '#19372e'
    allAccessTextColor: HexColor | None = None
    allAccessSize: int | None = Field(default=None, ge=8, le=72)
    allAccessFont: Literal["'Segoe UI', sans-serif", 'Arial, sans-serif', 'Impact, sans-serif', 'Georgia, serif', "'Courier New', monospace"] = "'Segoe UI', sans-serif"
    allAccessStyle: Literal['pill', 'rounded', 'square'] = 'pill'
    allAccessBorderWidth: float = Field(default=0, ge=0, le=5)
    allAccessBorderColor: HexColor = '#ffffff'
    allAccessText: Literal['TOUT ACCÈS', 'ALL ACCESS'] = 'TOUT ACCÈS'
    allAccessScaleX: int = Field(default=100, ge=10, le=100)
    allAccessScaleY: int = Field(default=100, ge=10, le=100)

    @model_validator(mode='after')
    def rows_within_count(self):
        if self.rows > self.count:
            raise ValueError('Le nombre de lignes dépasse le nombre de zones')
        return self


class PastilleOptions(BaseModel):
    model_config = ConfigDict(extra='forbid')
    shape: Literal['round', 'oval', 'square', 'triangle', 'star', 'star6'] = 'round'
    background: HexColor = '#d7ebad'
    borderStyle: Literal['none', 'solid', 'dashed', 'dotted', 'double'] = 'none'
    borderColor: HexColor = '#19372e'
    borderWidth: float = Field(default=0.5, ge=0.1, le=5)
    # Degrés, sens horaire.
    rotation: int = Field(default=0, ge=0, le=359)


class BadgeField(BaseModel):
    model_config = ConfigDict(extra='forbid')
    id: str = Field(max_length=80)
    # « title » : ancien type, conservé pour les modèles enregistrés avant « function ».
    kind: Literal['photo', 'text', 'name', 'firstname', 'function', 'title', 'zones', 'qr', 'access']
    label: str = Field(max_length=200)
    code: str | None = Field(default=None, pattern='^[A-Z0-9_-]{1,40}$')
    value: str = Field(max_length=7_000_000)
    x: float = Field(ge=0, le=100)
    y: float = Field(ge=0, le=100)
    width: float = Field(gt=0, le=100)
    height: float = Field(gt=0, le=100)
    size: int = Field(ge=8, le=72)
    color: HexColor
    side: Literal['front', 'back']
    zones: ZoneOptions | None = None
    pastille: PastilleOptions | None = None

    @model_validator(mode='after')
    def check_kind(self):
        if self.kind == 'photo':
            if self.value:
                TypeAdapter(ImageData).validate_python(self.value)
        elif len(self.value) > 1000:
            raise ValueError('Valeur trop longue (1000 caractères maximum)')
        if self.code is not None and self.kind not in ('text', 'access'):
            raise ValueError('Seuls les textes libres et les pastilles d’accès peuvent avoir un code')
        if self.zones is not None and self.kind != 'zones':
            raise ValueError('Seul le champ de zones accepte des options de zones')
        if self.pastille is not None and self.kind != 'access':
            raise ValueError('Seule la pastille d’accès accepte des options de forme')
        return self


class Backgrounds(BaseModel):
    model_config = ConfigDict(extra='forbid')
    front: ImageData | None = None
    back: ImageData | None = None


class BadgeTemplate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=150)
    format: Literal['A5', 'A6', 'A7', 'custom']
    width: float = Field(ge=30, le=500)
    height: float = Field(ge=30, le=500)
    duplex: bool
    backgrounds: Backgrounds
    fields: list[BadgeField] = Field(max_length=100)

    @model_validator(mode='after')
    def unique_access_codes(self):
        codes = [field.code for field in self.fields if field.kind == 'access' and field.code]
        if len(codes) != len(set(codes)):
            raise ValueError('Chaque pastille d’accès doit avoir un code unique')
        return self


def filter_template(data, grants):
    omitted = object()
    def filtered(value, path):
        if allows(grants, 'templates', 'read', path):
            return value
        if isinstance(value, dict):
            result = {key: item for key, child in value.items() if (item := filtered(child, f'{path}.{key}' if path else key)) is not omitted}
            return result if result or not path else omitted
        if isinstance(value, list):
            result = [item for child in value if (item := filtered(child, f'{path}.*')) is not omitted]
            return result if result else omitted
        return omitted
    return filtered(data, '')


def changed_paths(old, new, path=''):
    if old == new:
        return []
    if isinstance(new, dict):
        before = old if isinstance(old, dict) else {}
        return [p for key in set(before) | set(new) for p in changed_paths(before.get(key), new.get(key), f'{path}.{key}' if path else key)]
    if isinstance(new, list) and all(isinstance(item, dict) and 'id' in item for item in new):
        before = {item['id']: item for item in old or []}
        after = {item['id']: item for item in new}
        return [p for key in set(before) | set(after) for p in changed_paths(before.get(key), after.get(key), f'{path}.*')]
    return [path]


def allowed_path(grants, resource, action, path):
    parts = path.split('.')
    return any(allows(grants, resource, action, '.'.join(parts[:i])) for i in range(1, len(parts) + 1))


def shared_levels(db, username):
    """Niveaux d’accès accordés à l’utilisateur, directement ou via ses groupes, par modèle."""
    groups = select(GroupMember.group_id).where(GroupMember.username == username)
    rows = db.execute(select(TemplateAccess.template_id, TemplateAccess.level).where(or_(
        and_(TemplateAccess.kind == 'user', TemplateAccess.principal == username),
        and_(TemplateAccess.kind == 'group', TemplateAccess.principal.in_(groups)),
    )))
    levels = {}
    for template_id, level in rows:
        if levels.get(template_id) != 'write':
            levels[template_id] = level
    return levels


def template_level(request, row, levels):
    """« write », « read » ou None (modèle invisible) pour l’utilisateur de la requête."""
    if row.owner is None or row.owner == request.state.username:
        return 'write'
    level = levels.get(row.id)
    # Un non-administrateur n’a jamais que la lecture (et donc la génération), même via un groupe.
    return 'read' if level and not is_admin(request) else level


def template_meta(request, db, row, level):
    owner = db.get(User, row.owner) if row.owner else None
    return {
        'owner': row.owner, 'ownerName': (owner.name or owner.username) if owner else (row.owner or ''), 'access': level,
        # Gérer les autorisations : le propriétaire, ou tout administrateur pour un modèle historique.
        'manage': is_admin(request) and row.owner in (None, request.state.username),
    }


def template_view(request, db, row, level):
    return {'id': row.id, **filter_template(row.data, request.state.grants), 'meta': template_meta(request, db, row, level)}


@app.get('/api/templates')
def templates(request: Request, db: DB):
    levels = shared_levels(db, request.state.username)
    rows = [(row, template_level(request, row, levels)) for row in db.scalars(select(Template).order_by(Template.id))]
    return [template_view(request, db, row, level) for row, level in rows if level]


def template_data(body: BadgeTemplate):
    data = body.model_dump()
    # Propriétés optionnelles absentes plutôt que nulles : les modèles existants restent identiques au diff.
    for field in data['fields']:
        for key in ('code', 'zones', 'pastille'):
            if field[key] is None:
                del field[key]
    return data


@app.put('/api/templates/{template_id}')
def save_template(template_id: str, body: BadgeTemplate, request: Request, db: DB):
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,32}', template_id):
        raise HTTPException(422, 'Identifiant de modèle invalide')
    data = template_data(body)
    previous = db.get(Template, template_id)
    if previous:
        level = template_level(request, previous, shared_levels(db, request.state.username))
        # Un modèle invisible ne se révèle pas, et ne peut pas non plus être écrasé.
        if not level:
            raise HTTPException(404, 'Modèle introuvable')
        if level != 'write':
            raise HTTPException(403, 'Modèle en lecture seule : enregistrez-le comme nouveau modèle')
    for path in changed_paths(previous.data if previous else {}, data):
        if not allowed_path(request.state.grants, 'templates', 'write', path):
            raise HTTPException(403, f'Champ interdit : {path}')
    for field in body.fields:
        if field.x + field.width > 100.01 or field.y + field.height > 100.01:
            raise HTTPException(422, 'Un champ dépasse du badge')
    if previous:
        previous.data = data
        row = previous
    else:
        row = Template(id=template_id, data=data, owner=request.state.username)
        db.add(row)
    db.commit()
    return template_view(request, db, row, 'write')


class RenameBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=150)


def visible_template(template_id, request, db):
    row = db.get(Template, template_id)
    level = template_level(request, row, shared_levels(db, request.state.username)) if row else None
    if not level:
        raise HTTPException(404, 'Modèle introuvable')
    return row, level


@app.patch('/api/templates/{template_id}')
def rename_template(template_id: str, body: RenameBody, request: Request, db: DB):
    row, level = visible_template(template_id, request, db)
    if level != 'write':
        raise HTTPException(403, 'Modèle en lecture seule')
    if not allowed_path(request.state.grants, 'templates', 'write', 'name'):
        raise HTTPException(403, 'Champ interdit : name')
    name = body.name.strip()
    if not name:
        raise HTTPException(422, 'Donnez un nom au modèle')
    # Nouveau dict : SQLAlchemy ne détecte pas la modification en place d’une colonne JSON.
    row.data = {**row.data, 'name': name}
    db.commit()
    return template_view(request, db, row, level)


@app.delete('/api/templates/{template_id}', status_code=204)
def delete_template(template_id: str, request: Request, db: DB):
    row, level = visible_template(template_id, request, db)
    # Supprimer revient à retirer le modèle à tous ceux qui le partagent : réservé à qui gère ses droits.
    if not template_meta(request, db, row, level)['manage']:
        raise HTTPException(403, 'Seul le propriétaire administrateur du modèle peut le supprimer')
    db.execute(delete(TemplateAccess).where(TemplateAccess.template_id == row.id))
    db.delete(row)
    db.commit()
    return Response(status_code=204)


class AccessEntry(BaseModel):
    model_config = ConfigDict(extra='forbid')
    type: Literal['user', 'group']
    id: str = Field(min_length=1, max_length=120)
    level: Literal['read', 'write']


class AccessBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    entries: list[AccessEntry] = Field(default=[], max_length=500)


def managed_template(template_id, request, db):
    row = db.get(Template, template_id)
    level = template_level(request, row, shared_levels(db, request.state.username)) if row else None
    if not level:
        raise HTTPException(404, 'Modèle introuvable')
    if not template_meta(request, db, row, level)['manage']:
        raise HTTPException(403, 'Seul le propriétaire administrateur du modèle gère ses autorisations')
    return row


def access_view(db, row):
    entries = []
    for entry in db.scalars(select(TemplateAccess).where(TemplateAccess.template_id == row.id).order_by(TemplateAccess.kind, TemplateAccess.principal)):
        if entry.kind == 'user':
            user = db.get(User, entry.principal)
            name = (user.name or user.username) if user else entry.principal
        else:
            group = db.get(Group, entry.principal)
            name = group.name if group else entry.principal
        entries.append({'type': entry.kind, 'id': entry.principal, 'level': entry.level, 'name': name})
    return {'owner': row.owner, 'entries': entries}


@app.get('/api/templates/{template_id}/access')
def template_access(template_id: str, request: Request, db: DB):
    return access_view(db, managed_template(template_id, request, db))


@app.put('/api/templates/{template_id}/access')
def save_template_access(template_id: str, body: AccessBody, request: Request, db: DB):
    row = managed_template(template_id, request, db)
    me = request.state.username
    seen = set()
    for entry in body.entries:
        if (entry.type, entry.id) in seen:
            raise HTTPException(422, 'Chaque utilisateur ou groupe ne peut apparaître qu’une fois')
        seen.add((entry.type, entry.id))
        if entry.type == 'user':
            user = db.get(User, entry.id)
            if not user:
                raise HTTPException(422, f'Utilisateur inconnu : {entry.id}')
            if user.username == me:
                raise HTTPException(422, 'Le propriétaire a déjà tous les droits sur son modèle')
            if entry.level == 'write' and user.role != ADMIN_ROLE:
                raise HTTPException(422, f'{user.name or user.username} n’est pas administrateur : accès en lecture seulement')
        else:
            group = db.get(Group, entry.id)
            # On ne partage qu’avec ses propres groupes.
            if not group or group.owner != me:
                raise HTTPException(422, f'Groupe inconnu : {entry.id}')
    # Partager un modèle historique en fait le modèle de l’administrateur qui le partage.
    row.owner = me
    db.execute(delete(TemplateAccess).where(TemplateAccess.template_id == row.id))
    db.add_all(TemplateAccess(template_id=row.id, kind=entry.type, principal=entry.id, level=entry.level) for entry in body.entries)
    db.commit()
    return access_view(db, row)


class GroupBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=150)
    members: list[Annotated[str, Field(min_length=1, max_length=120)]] = Field(default=[], max_length=500)


def require_admin(request):
    if not is_admin(request):
        raise HTTPException(403, 'La gestion des groupes est réservée aux administrateurs')


def group_view(db, group):
    members = []
    for username in db.scalars(select(GroupMember.username).where(GroupMember.group_id == group.id)):
        user = db.get(User, username)
        members.append({'username': username, 'name': (user.name or user.username) if user else username})
    return {'id': group.id, 'name': group.name, 'members': sorted(members, key=lambda m: m['name'].lower())}


def own_group(group_id, request, db):
    group = db.get(Group, group_id)
    # Les groupes des autres administrateurs n’existent pas pour vous.
    if not group or group.owner != request.state.username:
        raise HTTPException(404, 'Groupe introuvable')
    return group


def write_group(group, body, db):
    name = body.name.strip()
    if not name:
        raise HTTPException(422, 'Donnez un nom au groupe')
    if db.scalar(select(Group).where(Group.owner == group.owner, Group.name == name, Group.id != group.id)):
        raise HTTPException(409, 'Vous avez déjà un groupe de ce nom')
    members = list(dict.fromkeys(body.members))
    for username in members:
        if not db.get(User, username):
            raise HTTPException(422, f'Utilisateur inconnu : {username}')
    group.name = name
    db.execute(delete(GroupMember).where(GroupMember.group_id == group.id))
    db.add_all(GroupMember(group_id=group.id, username=username) for username in members)


@app.get('/api/groups')
def groups(request: Request, db: DB):
    require_admin(request)
    return [group_view(db, group) for group in db.scalars(select(Group).where(Group.owner == request.state.username).order_by(Group.name))]


@app.post('/api/groups', status_code=201)
def create_group(body: GroupBody, request: Request, db: DB):
    require_admin(request)
    group = Group(id=secrets.token_hex(16), owner=request.state.username, name='')
    write_group(group, body, db)
    db.add(group)
    db.commit()
    return group_view(db, group)


@app.put('/api/groups/{group_id}')
def save_group(group_id: str, body: GroupBody, request: Request, db: DB):
    require_admin(request)
    group = own_group(group_id, request, db)
    write_group(group, body, db)
    db.commit()
    return group_view(db, group)


@app.delete('/api/groups/{group_id}', status_code=204)
def delete_group(group_id: str, request: Request, db: DB):
    require_admin(request)
    group = own_group(group_id, request, db)
    db.execute(delete(TemplateAccess).where(TemplateAccess.kind == 'group', TemplateAccess.principal == group.id))
    db.execute(delete(GroupMember).where(GroupMember.group_id == group.id))
    db.delete(group)
    db.commit()
    return Response(status_code=204)


@app.get('/api/participants/{username}/qr')
def participant_qr(username: str, request: Request, db: DB):
    if not allows(request.state.grants, 'participants', 'read', 'badge_id'):
        raise HTTPException(403, 'Champ interdit')
    user = db.get(User, username)
    if not user:
        raise HTTPException(404, 'Participant introuvable')
    image = qrcode.make(user.badge_id)
    buffer = io.BytesIO()
    image.save(buffer, format='PNG')
    return Response(buffer.getvalue(), media_type='image/png')


class Person(BaseModel):
    model_config = ConfigDict(extra='forbid')
    # Contenu du QR code de l’accréditation.
    id: str = Field(pattern='^[a-zA-Z0-9_-]{1,64}$')
    lastname: str = Field(default='', max_length=200)
    firstname: str = Field(default='', max_length=200)
    function: str = Field(default='', max_length=200)
    # Repères des zones séparés par des virgules (« 1, 3 ») ou « TOUT » pour tout accès.
    zones: str = Field(default='', max_length=200)
    codes: list[Annotated[str, Field(pattern='^[A-Z0-9_-]{1,40}$')]] = Field(default=[], max_length=100)
    # Vide, image importée (data URL) ou adresse https.
    photo: str = Field(default='', max_length=7_000_000)

    @model_validator(mode='after')
    def check_photo(self):
        if self.photo and not re.fullmatch(r'https://\S{1,2000}', self.photo):
            TypeAdapter(ImageData).validate_python(self.photo)
        return self


class ProjectBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=150)
    event: str = Field(default='', max_length=150)
    # Dates du projet, sans fuseau horaire (« 2026-06-12 »).
    startDate: str = Field(pattern='^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    endDate: str = Field(pattern='^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    templateId: str | None = Field(default=None, pattern='^[a-zA-Z0-9_-]{1,32}$')
    template: BadgeTemplate | None = None
    people: list[Person] = Field(default=[], max_length=5000)

    @model_validator(mode='after')
    def unique_people(self):
        if len({person.id for person in self.people}) != len(self.people):
            raise ValueError('Chaque personne doit avoir un identifiant unique')
        return self

    @model_validator(mode='after')
    def check_dates(self):
        try:
            start, end = date.fromisoformat(self.startDate), date.fromisoformat(self.endDate)
        except ValueError:
            raise ValueError('Date invalide') from None
        if end < start:
            raise ValueError('La date de fin doit être postérieure ou égale à la date de début')
        return self


@app.get('/api/projects')
def projects(request: Request, db: DB):
    if not allows(request.state.grants, 'projects', 'read'):
        raise HTTPException(403, 'Accès interdit')
    return [{'id': row.id, 'name': row.data['name'], 'event': row.data.get('event', ''), 'startDate': row.data.get('startDate', ''), 'endDate': row.data.get('endDate', ''), 'count': len(row.data.get('people', []))} for row in db.scalars(select(Project))]


@app.get('/api/projects/{project_id}')
def project(project_id: str, request: Request, db: DB):
    if not allows(request.state.grants, 'projects', 'read'):
        raise HTTPException(403, 'Accès interdit')
    row = db.get(Project, project_id)
    if not row:
        raise HTTPException(404, 'Projet introuvable')
    return {'id': row.id, **row.data}


@app.put('/api/projects/{project_id}')
def save_project(project_id: str, body: ProjectBody, request: Request, db: DB):
    if not allows(request.state.grants, 'projects', 'write'):
        raise HTTPException(403, 'Accès interdit')
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,32}', project_id):
        raise HTTPException(422, 'Identifiant de projet invalide')
    data = body.model_dump()
    if body.template:
        data['template'] = template_data(body.template)
    row = db.get(Project, project_id)
    if row:
        row.data = data
    else:
        db.add(Project(id=project_id, data=data))
    db.commit()
    return {'id': project_id, **data}


class RoleBody(BaseModel):
    grants: dict[str, dict[str, list[str]]]


@app.get('/api/roles')
def roles(request: Request, db: DB):
    if not allows(request.state.grants, 'roles', 'read'):
        raise HTTPException(403, 'Accès interdit')
    return [{'name': role.name, 'grants': role.grants} for role in db.scalars(select(Role))]


@app.put('/api/roles/{name}')
def save_role(name: str, body: RoleBody, request: Request, db: DB):
    if not allows(request.state.grants, 'roles', 'write'):
        raise HTTPException(403, 'Accès interdit')
    if name == 'admin' or not re.fullmatch(r'[a-zA-Z0-9_-]{1,80}', name):
        raise HTTPException(422, 'Rôle réservé ou invalide')
    for resource, actions in body.grants.items():
        if resource not in ('templates', 'participants', 'roles', 'projects') or any(action not in ('read', 'write') for action in actions):
            raise HTTPException(422, 'Permission inconnue')
    role = db.get(Role, name)
    if role:
        role.grants = body.grants
    else:
        db.add(Role(name=name, grants=body.grants))
    db.commit()
    return {'name': name, 'grants': body.grants}


class UserBody(BaseModel):
    username: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=12, max_length=256)
    role: str = Field(max_length=80)


@app.post('/api/participants', status_code=201)
def create_user(body: UserBody, request: Request, db: DB):
    if not allows(request.state.grants, 'roles', 'write'):
        raise HTTPException(403, 'La création de comptes exige les droits de gestion des rôles')
    if body.username.startswith(OIDC_PREFIX):
        raise HTTPException(422, 'Identifiant réservé aux comptes Authentik')
    if not db.get(Role, body.role):
        raise HTTPException(422, 'Rôle inconnu')
    if db.get(User, body.username):
        raise HTTPException(409, 'Identifiant déjà utilisé')
    identifier = new_badge_id()
    db.add(User(username=body.username, password=password_hash.hash(body.password), role=body.role, badge_id=identifier))
    db.commit()
    return {'username': body.username, 'badge_id': identifier}


@app.get('/api/participants')
def users(request: Request, db: DB):
    if not allows(request.state.grants, 'participants', 'read'):
        raise HTTPException(403, 'Accès interdit')
    return [{'username': user.username, 'name': user.name, 'email': user.email, 'role': user.role} for user in db.scalars(select(User).order_by(User.name, User.username))]


class UserRoleBody(BaseModel):
    role: str = Field(max_length=80)


@app.put('/api/participants/{username}/role')
def save_user_role(username: str, body: UserRoleBody, request: Request, db: DB):
    # Attribuer un rôle revient à accorder ses droits : même exigence que la gestion des rôles.
    if not allows(request.state.grants, 'roles', 'write'):
        raise HTTPException(403, 'L’attribution des rôles exige les droits de gestion des rôles')
    if username == request.state.username:
        raise HTTPException(422, 'Vous ne pouvez pas modifier votre propre rôle')
    user = db.get(User, username)
    if not user:
        raise HTTPException(404, 'Utilisateur introuvable')
    if not db.get(Role, body.role):
        raise HTTPException(422, 'Rôle inconnu')
    user.role = body.role
    db.commit()
    return {'username': user.username, 'name': user.name, 'email': user.email, 'role': user.role}


MIGRATIONS = Path(__file__).with_name('migrations')
# Révision du schéma que créait `create_all` avant les migrations.
BASELINE_REVISION = '0001'


def migrate(bind):
    """Amène le schéma à la dernière révision Alembic (migrations/versions)."""
    config = AlembicConfig()
    config.set_main_option('script_location', str(MIGRATIONS))
    with bind.begin() as connection:
        config.attributes['connection'] = connection
        tables = inspect(connection)
        # Base créée par `create_all`, sans suivi : elle est déjà à la révision initiale.
        # Une base `create_all` contenant déjà les tables des autorisations (tests) est à la 0002.
        if tables.has_table('users') and not tables.has_table('alembic_version'):
            alembic_command.stamp(config, '0002' if tables.has_table('template_access') else BASELINE_REVISION)
        alembic_command.upgrade(config, 'head')


def bootstrap():
    secret()
    migrate(engine)
    with Sessions() as db:
        # Le rôle admin n’est pas modifiable par l’API : on lui redonne tous les droits, y compris ceux
        # des ressources ajoutées depuis sa création.
        # « groups » n’est accordé qu’au rôle admin : save_role ne connaît pas cette ressource.
        grants = {resource: {'read': ['*'], 'write': ['*']} for resource in ('templates', 'participants', 'roles', 'projects', 'groups')}
        if admin := db.get(Role, 'admin'):
            admin.grants = grants
        else:
            db.add(Role(name='admin', grants=grants))
        if not db.get(Role, DEFAULT_ROLE):
            db.add(Role(name=DEFAULT_ROLE, grants={}))
        # Seul compte local : l’administrateur de secours. Les autres se connectent via Authentik.
        username = os.environ['ADMIN_USERNAME']
        if username != 'admin' and (legacy := db.get(User, 'admin')):
            db.delete(legacy)
        if not db.get(User, username):
            # Empreinte argon2 et non mot de passe en clair : le .env ne contient jamais le secret lui-même.
            password = os.environ['ADMIN_PASSWORD_HASH']
            if not password.startswith('$argon2'):
                raise RuntimeError('ADMIN_PASSWORD_HASH doit être une empreinte argon2')
            db.add(User(username=username, password=password, role='admin', name=username, badge_id=new_badge_id()))
        db.commit()


if __name__ == '__main__':
    bootstrap()
