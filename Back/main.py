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
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator, model_validator
from pwdlib import PasswordHash
from sqlalchemy import JSON, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, and_, create_engine, delete, func, inspect, or_, select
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
    # Filled in by Authentik at each sign-in: they make an "oidc:<sub>" account recognisable.
    name: Mapped[str] = mapped_column(String(200), default='')
    email: Mapped[str] = mapped_column(String(254), default='')


class Template(Base):
    __tablename__ = 'templates'
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    data: Mapped[dict] = mapped_column(JSON)
    # Creator of the template. NULL: template older than permissions, visible to every role that
    # reads templates (historical behaviour) until an administrator shares it.
    owner: Mapped[str | None] = mapped_column(String(120), default=None)


class TemplateAccess(Base):
    """Access granted by the owner of a template to a user or to one of their groups."""
    __tablename__ = 'template_access'
    template_id: Mapped[str] = mapped_column(String(32), ForeignKey('templates.id'), primary_key=True)
    kind: Mapped[str] = mapped_column(String(5), primary_key=True)  # "user" or "group"
    principal: Mapped[str] = mapped_column(String(120), primary_key=True)  # username or group id
    level: Mapped[str] = mapped_column(String(5))  # "read" or "write"


class Group(Base):
    """Group of users private to the administrator who created it."""
    # "groups" is a reserved word in MySQL 8.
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


class ScanZone(Base):
    """Checkpoint of a project where badges are scanned (sign-in desk, ceremony, meal...)."""
    __tablename__ = 'scan_zones'
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(32), ForeignKey('projects.id'), index=True)
    # Secret of the public scanning link (/scan/<key>): whoever holds it can scan for this zone.
    key: Mapped[str] = mapped_column(String(64), unique=True)
    # ScanZoneBody without the project: name, repeat, access rules, displayed fields, active.
    data: Mapped[dict] = mapped_column(JSON)


class Scan(Base):
    """One badge read at a scan zone."""
    __tablename__ = 'scans'
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    zone_id: Mapped[str] = mapped_column(String(32), ForeignKey('scan_zones.id'), index=True)
    # QR content as read (a Person.id when the badge is known).
    code: Mapped[str] = mapped_column(String(64), index=True)
    status: Mapped[str] = mapped_column(String(8))  # "valid", "already" or "invalid"
    # Day of the scan at the scanning device ("2026-06-12"): "once a day" zones compare it.
    day: Mapped[str] = mapped_column(String(10))
    scanned_at: Mapped[datetime] = mapped_column(DateTime)  # UTC, without time zone
    # Username, or "link" for the public scanning link.
    scanned_by: Mapped[str] = mapped_column(String(120))
    # Why a scan is orange or red ("Unknown badge", "No access to this zone"...).
    reason: Mapped[str] = mapped_column(String(200), default='', server_default='')
    # Full QR content as read, kept as is (code is cut to 64 characters to be matched).
    raw: Mapped[str | None] = mapped_column(Text, default=None)
    # Scanning device: random id kept by its browser, name or code of the agent entered on it,
    # browser identification and address.
    device: Mapped[str] = mapped_column(String(64), default='', server_default='', index=True)
    agent: Mapped[str] = mapped_column(String(120), default='', server_default='')
    user_agent: Mapped[str] = mapped_column(String(255), default='', server_default='')
    ip: Mapped[str] = mapped_column(String(45), default='', server_default='')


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
    # /api/station/<key>: public scanning link, authorized by its secret key (scan_station).
    if not request.url.path.startswith('/api/') or request.url.path.startswith('/api/station/') or request.url.path in ('/api/login', '/api/health', '/api/auth/login', '/api/auth/callback', '/api/auth/logout'):
        return await call_next(request)
    token = request.headers.get('authorization', '').removeprefix('Bearer ')
    try:
        claims = jwt.decode(token, secret(), algorithms=['HS256'], options={'require': ['exp', 'sub']})
        with Sessions() as session:
            user = session.get(User, claims['sub'])
            role = session.get(Role, user.role) if user else None
            if not role:
                return JSONResponse({'detail': 'Invalid session'}, status_code=401)
            request.state.grants = role.grants
            request.state.username = user.username
            request.state.role = user.role
            request.state.name = user.name or user.username
        resource = request.url.path.split('/')[2]
        action = 'read' if request.method == 'GET' else 'write'
        if resource != 'me' and not request.state.grants.get(resource, {}).get(action):
            return JSONResponse({'detail': 'Access denied'}, status_code=403)
    except (jwt.InvalidTokenError, RuntimeError):
        return JSONResponse({'detail': 'Authentication required'}, status_code=401)
    return await call_next(request)


class Login(BaseModel):
    username: str
    password: str


def issue_token(username):
    return jwt.encode({'sub': username, 'exp': datetime.now(timezone.utc) + timedelta(hours=4)}, secret(), algorithm='HS256')


@app.post('/api/login')
def login(body: Login, db: DB):
    user = db.get(User, body.username)
    # Authentik accounts have no local password.
    if not user or not user.password or not password_hash.verify(body.password, user.password):
        raise HTTPException(401, 'Incorrect username or password')
    return {'access_token': issue_token(user.username), 'token_type': 'bearer'}


# OpenID Connect sign-in (Authentik), public client: the API exchanges the code with PKCE, reads the identity
# from userinfo, then issues its own JWT to the front.
OIDC_PREFIX = 'oidc:'
OIDC_COOKIE = 'eventflow-oidc'
# Role with no rights at all, given to accounts created at their first Authentik sign-in.
DEFAULT_ROLE = 'invite'
oidc_cache = {}


def oidc_settings():
    settings = {key: os.environ.get('OIDC_' + key.upper(), '') for key in ('issuer', 'client_id', 'redirect_uri')}
    if not all(settings.values()):
        raise HTTPException(503, 'Authentik sign-in is not configured')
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
    # Authentik's id_token is HS256-signed with a secret the public client does not hold:
    # the identity therefore comes from userinfo, queried over TLS with the access token just obtained.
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
        raise HTTPException(502, 'Authentik is unreachable') from None
    # PKCE binds the code to this browser (signed cookie): an intercepted or injected code is useless.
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
        # Fragment: the token is neither sent to the server nor logged; the front erases it as soon as it is read.
        response = RedirectResponse(front_url(settings, fragment), status_code=302)
        response.delete_cookie(OIDC_COOKIE, path='/api/auth')
        return response

    def failure(message):
        return redirect('login_error=' + quote(message))

    if error:
        return failure('Sign-in cancelled or refused by Authentik.')
    try:
        pending = jwt.decode(request.cookies.get(OIDC_COOKIE, ''), secret(), algorithms=['HS256'])
    except jwt.InvalidTokenError:
        return failure('Sign-in expired. Please try again.')
    if not code or not secrets.compare_digest(state, pending['state']):
        return failure('Invalid response from Authentik. Please try again.')
    try:
        tokens = oidc_exchange(settings, code, pending['verifier'])
        claims = oidc_userinfo(settings, tokens['access_token'])
        if not isinstance(claims.get('sub'), str) or not claims['sub']:
            raise ValueError
    except (httpx.HTTPError, KeyError, ValueError, TypeError, AttributeError):
        return failure('Authentik sign-in failed.')
    # Prefix: an Authentik account can never take the place of a local account.
    username = OIDC_PREFIX + claims['sub']
    name = str(claims.get('name') or claims.get('preferred_username') or '')[:200]
    email = str(claims.get('email') or '')[:254]
    # Roles are managed in EventFlow: a new account has no rights until one is assigned to it.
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
    # The front has already forgotten its EventFlow token; the Authentik session remains to be closed.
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


# "Administrator" role in terms of template permissions: the only one that can create groups,
# share a template and receive write access to someone else's template.
ADMIN_ROLE = 'admin'


def is_admin(request):
    return request.state.role == ADMIN_ROLE


HexColor = Annotated[str, Field(pattern='^#[0-9a-fA-F]{6}$')]
ZoneShape = Literal['round', 'square', 'triangle']
# Image imported in the front (PNG, JPEG or WebP, 5 MB maximum), encoded as a base64 data URL.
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
    allAccessText: Literal['ALL ACCESS'] = 'ALL ACCESS'
    allAccessScaleX: int = Field(default=100, ge=10, le=100)
    allAccessScaleY: int = Field(default=100, ge=10, le=100)

    @field_validator('allAccessText', mode='before')
    @classmethod
    def legacy_all_access_text(cls, value):
        # Legacy value stored by earlier versions.
        return 'ALL ACCESS' if value == 'TOUT ACCÈS' else value

    @model_validator(mode='after')
    def rows_within_count(self):
        if self.rows > self.count:
            raise ValueError('The number of rows exceeds the number of zones')
        return self


class StickerOptions(BaseModel):
    model_config = ConfigDict(extra='forbid')
    shape: Literal['round', 'oval', 'square', 'triangle', 'star', 'star6'] = 'round'
    background: HexColor = '#d7ebad'
    borderStyle: Literal['none', 'solid', 'dashed', 'dotted', 'double'] = 'none'
    borderColor: HexColor = '#19372e'
    borderWidth: float = Field(default=0.5, ge=0.1, le=5)
    # Degrees, clockwise.
    rotation: int = Field(default=0, ge=0, le=359)


class BadgeField(BaseModel):
    model_config = ConfigDict(extra='forbid')
    id: str = Field(max_length=80)
    # "title": former kind, kept for templates saved before "function".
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
    # Access sticker options (stored under a legacy key before migration 0003).
    sticker: StickerOptions | None = None

    @model_validator(mode='after')
    def check_kind(self):
        if self.kind == 'photo':
            if self.value:
                TypeAdapter(ImageData).validate_python(self.value)
        elif len(self.value) > 1000:
            raise ValueError('Value too long (1000 characters maximum)')
        if self.code is not None and self.kind not in ('text', 'access'):
            raise ValueError('Only free texts and access stickers can have a code')
        if self.zones is not None and self.kind != 'zones':
            raise ValueError('Only the zones field accepts zone options')
        if self.sticker is not None and self.kind != 'access':
            raise ValueError('Only the access sticker accepts shape options')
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
            raise ValueError('Each access sticker must have a unique code')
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
    """Access levels granted to the user, directly or through their groups, per template."""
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
    """"write", "read" or None (invisible template) for the user making the request."""
    if row.owner is None or row.owner == request.state.username:
        return 'write'
    level = levels.get(row.id)
    # A non-administrator only ever gets read access (and therefore generation), even through a group.
    return 'read' if level and not is_admin(request) else level


def template_meta(request, db, row, level):
    owner = db.get(User, row.owner) if row.owner else None
    return {
        'owner': row.owner, 'ownerName': (owner.name or owner.username) if owner else (row.owner or ''), 'access': level,
        # Managing permissions: the owner, or any administrator for a legacy template.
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
    # Optional properties absent rather than null: existing templates stay identical in the diff.
    for field in data['fields']:
        for key in ('code', 'zones', 'sticker'):
            if field[key] is None:
                del field[key]
    return data


@app.put('/api/templates/{template_id}')
def save_template(template_id: str, body: BadgeTemplate, request: Request, db: DB):
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,32}', template_id):
        raise HTTPException(422, 'Invalid template id')
    data = template_data(body)
    previous = db.get(Template, template_id)
    if previous:
        level = template_level(request, previous, shared_levels(db, request.state.username))
        # An invisible template is not revealed, and cannot be overwritten either.
        if not level:
            raise HTTPException(404, 'Template not found')
        if level != 'write':
            raise HTTPException(403, 'Read-only template: save it as a new template')
    for path in changed_paths(previous.data if previous else {}, data):
        if not allowed_path(request.state.grants, 'templates', 'write', path):
            raise HTTPException(403, f'Field not allowed: {path}')
    for field in body.fields:
        if field.x + field.width > 100.01 or field.y + field.height > 100.01:
            raise HTTPException(422, 'A field overflows the badge')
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
        raise HTTPException(404, 'Template not found')
    return row, level


@app.patch('/api/templates/{template_id}')
def rename_template(template_id: str, body: RenameBody, request: Request, db: DB):
    row, level = visible_template(template_id, request, db)
    if level != 'write':
        raise HTTPException(403, 'Read-only template')
    if not allowed_path(request.state.grants, 'templates', 'write', 'name'):
        raise HTTPException(403, 'Field not allowed: name')
    name = body.name.strip()
    if not name:
        raise HTTPException(422, 'Give the template a name')
    # New dict: SQLAlchemy does not detect in-place changes to a JSON column.
    row.data = {**row.data, 'name': name}
    db.commit()
    return template_view(request, db, row, level)


@app.delete('/api/templates/{template_id}', status_code=204)
def delete_template(template_id: str, request: Request, db: DB):
    row, level = visible_template(template_id, request, db)
    # Deleting takes the template away from everyone it is shared with: reserved to whoever manages its permissions.
    if not template_meta(request, db, row, level)['manage']:
        raise HTTPException(403, 'Only the administrator who owns the template can delete it')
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
        raise HTTPException(404, 'Template not found')
    if not template_meta(request, db, row, level)['manage']:
        raise HTTPException(403, 'Only the administrator who owns the template manages its permissions')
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
            raise HTTPException(422, 'Each user or group can appear only once')
        seen.add((entry.type, entry.id))
        if entry.type == 'user':
            user = db.get(User, entry.id)
            if not user:
                raise HTTPException(422, f'Unknown user: {entry.id}')
            if user.username == me:
                raise HTTPException(422, 'The owner already has every right on their template')
            if entry.level == 'write' and user.role != ADMIN_ROLE:
                raise HTTPException(422, f'{user.name or user.username} is not an administrator: read access only')
        else:
            group = db.get(Group, entry.id)
            # Sharing is only possible with one's own groups.
            if not group or group.owner != me:
                raise HTTPException(422, f'Unknown group: {entry.id}')
    # Sharing a legacy template makes it the template of the administrator who shares it.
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
        raise HTTPException(403, 'Group management is reserved to administrators')


def group_view(db, group):
    members = []
    for username in db.scalars(select(GroupMember.username).where(GroupMember.group_id == group.id)):
        user = db.get(User, username)
        members.append({'username': username, 'name': (user.name or user.username) if user else username})
    return {'id': group.id, 'name': group.name, 'members': sorted(members, key=lambda m: m['name'].lower())}


def own_group(group_id, request, db):
    group = db.get(Group, group_id)
    # Other administrators' groups do not exist for you.
    if not group or group.owner != request.state.username:
        raise HTTPException(404, 'Group not found')
    return group


def write_group(group, body, db):
    name = body.name.strip()
    if not name:
        raise HTTPException(422, 'Give the group a name')
    if db.scalar(select(Group).where(Group.owner == group.owner, Group.name == name, Group.id != group.id)):
        raise HTTPException(409, 'You already have a group with this name')
    members = list(dict.fromkeys(body.members))
    for username in members:
        if not db.get(User, username):
            raise HTTPException(422, f'Unknown user: {username}')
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
        raise HTTPException(403, 'Field not allowed')
    user = db.get(User, username)
    if not user:
        raise HTTPException(404, 'Participant not found')
    image = qrcode.make(user.badge_id)
    buffer = io.BytesIO()
    image.save(buffer, format='PNG')
    return Response(buffer.getvalue(), media_type='image/png')


class Person(BaseModel):
    model_config = ConfigDict(extra='forbid')
    # Content of the badge QR code.
    id: str = Field(pattern='^[a-zA-Z0-9_-]{1,64}$')
    lastname: str = Field(default='', max_length=200)
    firstname: str = Field(default='', max_length=200)
    function: str = Field(default='', max_length=200)
    # Zone labels separated by commas ("1, 3") or "ALL" for all access.
    zones: str = Field(default='', max_length=200)
    codes: list[Annotated[str, Field(pattern='^[A-Z0-9_-]{1,40}$')]] = Field(default=[], max_length=100)
    # Empty, imported image (data URL) or https address.
    photo: str = Field(default='', max_length=7_000_000)
    # Code of the project template used to print the badge (empty: to be chosen).
    template: str = Field(default='', pattern='^[A-Z0-9_-]{0,40}$')

    @model_validator(mode='after')
    def check_photo(self):
        if self.photo and not re.fullmatch(r'https://\S{1,2000}', self.photo):
            TypeAdapter(ImageData).validate_python(self.photo)
        return self


class ProjectTemplate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    # Code entered in the "Template" column of the people file.
    code: str = Field(pattern='^[A-Z0-9_-]{1,40}$')
    name: str = Field(min_length=1, max_length=150)
    # Original server template; the project keeps its own copy (template).
    templateId: str | None = Field(default=None, pattern='^[a-zA-Z0-9_-]{1,32}$')
    template: BadgeTemplate


class PeopleFile(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=255)
    # Original Excel/CSV file as a base64 data URL (5 MB file at most).
    data: str = Field(max_length=7_000_000, pattern=r'^data:[a-zA-Z0-9.+/-]*;base64,[A-Za-z0-9+/]*={0,2}$')
    importedAt: str = Field(max_length=40)


class ProjectBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=150)
    event: str = Field(default='', max_length=150)
    # Project dates, without time zone ("2026-06-12").
    startDate: str = Field(pattern='^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    endDate: str = Field(pattern='^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    # Unlimited number of templates: each has its own background, fields and format.
    templates: list[ProjectTemplate] = []
    people: list[Person] = Field(default=[], max_length=5000)
    # Last imported people file, kept with the project.
    peopleFile: PeopleFile | None = None

    @model_validator(mode='after')
    def unique_people(self):
        if len({person.id for person in self.people}) != len(self.people):
            raise ValueError('Each person must have a unique id')
        return self

    @model_validator(mode='after')
    def check_templates(self):
        codes = [template.code for template in self.templates]
        if len(codes) != len(set(codes)):
            raise ValueError('Each project template must have a unique code')
        unknown = {person.template for person in self.people if person.template} - set(codes)
        if unknown:
            raise ValueError(f'Unknown template code: {", ".join(sorted(unknown))}')
        return self

    @model_validator(mode='after')
    def check_dates(self):
        try:
            start, end = date.fromisoformat(self.startDate), date.fromisoformat(self.endDate)
        except ValueError:
            raise ValueError('Invalid date') from None
        if end < start:
            raise ValueError('The end date must be on or after the start date')
        return self


@app.get('/api/projects')
def projects(request: Request, db: DB):
    if not allows(request.state.grants, 'projects', 'read'):
        raise HTTPException(403, 'Access denied')
    return [{'id': row.id, 'name': row.data['name'], 'event': row.data.get('event', ''), 'startDate': row.data.get('startDate', ''), 'endDate': row.data.get('endDate', ''), 'count': len(row.data.get('people', [])), 'templateCount': len(upgrade_project(row.data)['templates'])} for row in db.scalars(select(Project))]


@app.get('/api/projects/{project_id}')
def project(project_id: str, request: Request, db: DB):
    if not allows(request.state.grants, 'projects', 'read'):
        raise HTTPException(403, 'Access denied')
    row = db.get(Project, project_id)
    if not row:
        raise HTTPException(404, 'Project not found')
    return {'id': row.id, **upgrade_project(row.data)}


def upgrade_project(data):
    """Projects saved with a single template (templateId/template): converted to a list of templates."""
    if 'templates' in data:
        return data
    template = data.get('template')
    upgraded = {key: value for key, value in data.items() if key not in ('templateId', 'template')}
    upgraded['templates'] = []
    if isinstance(template, dict):
        upgraded['templates'] = [{'code': 'A', 'name': template.get('name') or 'Template', 'templateId': data.get('templateId'), 'template': template}]
        upgraded['people'] = [{**person, 'template': person.get('template') or 'A'} for person in data.get('people', [])]
    return upgraded


@app.put('/api/projects/{project_id}')
def save_project(project_id: str, body: ProjectBody, request: Request, db: DB):
    if not allows(request.state.grants, 'projects', 'write'):
        raise HTTPException(403, 'Access denied')
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,32}', project_id):
        raise HTTPException(422, 'Invalid project id')
    data = body.model_dump()
    data['templates'] = [{**item, 'template': template_data(template.template)} for item, template in zip(data['templates'], body.templates)]
    row = db.get(Project, project_id)
    if row:
        row.data = data
    else:
        db.add(Project(id=project_id, data=data))
    db.commit()
    return {'id': project_id, **data}


# Badge scanning. A scan zone belongs to a server project and checks the QR code of its people
# (Person.id). The "scans" grant both lets a user scan and manage the zones (create, edit, delete);
# a zone's public link (/api/station/<key>) lets anyone holding it scan without an account.
ScanDisplay = Literal['function', 'template', 'zones', 'codes', 'photo']
AccessCode = Annotated[str, Field(pattern='^[A-Z0-9_-]{1,40}$')]


class ScanZoneBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    projectId: str = Field(pattern='^[a-zA-Z0-9_-]{1,32}$')
    name: str = Field(min_length=1, max_length=150)
    # "once": a badge is orange from its second scan during the whole event; "daily": once a day
    # (meals).
    repeat: Literal['once', 'daily'] = 'once'
    # Access rules, all optional (empty: any person of the project). A person must match every
    # non-empty rule: one of the badge zones (or all access), one of the codes, one of the templates.
    zones: list[Annotated[str, Field(pattern='^[A-Z0-9_-]{1,20}$')]] = Field(default=[], max_length=100)
    codes: list[AccessCode] = Field(default=[], max_length=100)
    templates: list[AccessCode] = Field(default=[], max_length=100)
    # Shown under the last and first names on green and orange results.
    display: list[ScanDisplay] = Field(default=['function'], max_length=5)
    # Closed zone: every scan is red.
    active: bool = True

    @field_validator('display')
    @classmethod
    def unique_display(cls, value):
        return list(dict.fromkeys(value))


class ScanBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    code: str = Field(min_length=1, max_length=4000)
    # Random id of the scanning device (kept in its browser) and name or code of its agent.
    device: str = Field(pattern='^[A-Za-z0-9_-]{8,64}$')
    agent: str = Field(min_length=1, max_length=120)
    # Day at the scanning device ("2026-06-12"); the server day (UTC) when absent or implausible.
    day: str | None = Field(default=None, pattern='^[0-9]{4}-[0-9]{2}-[0-9]{2}$')


SCANNER_ROLE = 'scanner'
ALL_ACCESS = ('ALL', 'ALLACCESS', '*', 'TOUT', 'TOUTACCES')


def person_zones(value):
    """Zones of a person ("1, 3", "ALL"): set of labels or None for all access (front zoneAccess)."""
    text = value.strip().upper()
    if re.sub(r'[\s_-]', '', text) in ALL_ACCESS:
        return None
    return {label for label in re.split(r'[\s,;/|+]+', text) if label}


def zone_view(db, row, project=None):
    project = project or db.get(Project, row.project_id)
    counts = db.execute(select(func.count(Scan.id), func.count(func.distinct(Scan.code))).where(Scan.zone_id == row.id, Scan.status != 'invalid')).one()
    return {'id': row.id, 'projectId': row.project_id, **row.data, 'key': row.key,
            'projectName': project.data.get('name', '') if project else '', 'event': project.data.get('event', '') if project else '',
            'scans': counts[0], 'people': counts[1]}


def scan_zone(zone_id, db):
    row = db.get(ScanZone, zone_id)
    if not row:
        raise HTTPException(404, 'Scan zone not found')
    return row


@app.get('/api/scans/projects')
def scan_projects(db: DB):
    """Server projects a zone can check, with the values its access rules can use."""
    result = []
    for row in db.scalars(select(Project)):
        data = upgrade_project(row.data)
        people = data.get('people', [])
        zones = set().union(*(person_zones(person.get('zones', '')) or set() for person in people))
        result.append({
            'id': row.id, 'name': data.get('name', ''), 'event': data.get('event', ''), 'people': len(people),
            'templates': [{'code': item['code'], 'name': item['name']} for item in data['templates']],
            'zones': sorted(zones, key=lambda label: (len(label), label)),
            'codes': sorted({code for person in people for code in person.get('codes', [])}),
        })
    return result


@app.get('/api/scans/zones')
def scan_zones(db: DB):
    return [zone_view(db, row) for row in db.scalars(select(ScanZone))]


@app.put('/api/scans/zones/{zone_id}')
def save_scan_zone(zone_id: str, body: ScanZoneBody, db: DB):
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,32}', zone_id):
        raise HTTPException(422, 'Invalid zone id')
    project = db.get(Project, body.projectId)
    if not project:
        raise HTTPException(422, 'Save the project to the server before creating its scan zones')
    data = body.model_dump(exclude={'projectId'})
    row = db.get(ScanZone, zone_id)
    if row:
        # Scans recorded for another project would no longer mean anything.
        if row.project_id != body.projectId:
            raise HTTPException(422, 'The project of a scan zone cannot be changed')
        row.data = data
    else:
        row = ScanZone(id=zone_id, project_id=body.projectId, key=secrets.token_urlsafe(24), data=data)
        db.add(row)
    db.commit()
    return zone_view(db, row, project)


@app.post('/api/scans/zones/{zone_id}/key')
def renew_scan_key(zone_id: str, db: DB):
    """New public link: the previous one stops working at once."""
    row = scan_zone(zone_id, db)
    row.key = secrets.token_urlsafe(24)
    db.commit()
    return zone_view(db, row)


@app.delete('/api/scans/zones/{zone_id}', status_code=204)
def delete_scan_zone(zone_id: str, db: DB):
    row = scan_zone(zone_id, db)
    db.execute(delete(Scan).where(Scan.zone_id == row.id))
    db.delete(row)
    db.commit()
    return Response(status_code=204)


@app.get('/api/scans/zones/{zone_id}/log')
def scan_log(zone_id: str, db: DB):
    """Last 100 scans of the zone, most recent first."""
    row = scan_zone(zone_id, db)
    project = db.get(Project, row.project_id)
    people = {person['id']: person for person in (project.data.get('people', []) if project else [])}
    scans = db.scalars(select(Scan).where(Scan.zone_id == row.id).order_by(Scan.id.desc()).limit(100))
    return [{'code': scan.code, 'status': scan.status, 'reason': scan.reason, 'at': scan.scanned_at.isoformat() + 'Z', 'by': scan.scanned_by,
             'device': scan.device, 'agent': scan.agent, 'userAgent': scan.user_agent, 'ip': scan.ip,
             # Unknown badges: the QR content as read, to understand what was presented.
             'raw': scan.raw if scan.status == 'invalid' else None,
             'lastname': people.get(scan.code, {}).get('lastname', ''), 'firstname': people.get(scan.code, {}).get('firstname', '')}
            for scan in scans]


@app.post('/api/scans/zones/{zone_id}/check')
def check_scan(zone_id: str, body: ScanBody, request: Request, db: DB):
    return record_scan(scan_zone(zone_id, db), body, request, request.state.username, db)


def station_zone(key, db):
    row = db.scalar(select(ScanZone).where(ScanZone.key == key)) if re.fullmatch(r'[A-Za-z0-9_-]{16,64}', key) else None
    if not row:
        raise HTTPException(404, 'Unknown or expired scanning link')
    return row


@app.get('/api/station/{key}')
def scan_station(key: str, db: DB):
    row = station_zone(key, db)
    project = db.get(Project, row.project_id)
    return {'name': row.data['name'], 'active': row.data['active'], 'projectName': project.data.get('name', '') if project else '',
            'event': project.data.get('event', '') if project else ''}


@app.post('/api/station/{key}')
def station_scan(key: str, body: ScanBody, request: Request, db: DB):
    return record_scan(station_zone(key, db), body, request, 'link', db)


def scan_day(day):
    today = datetime.now(timezone.utc).date()
    try:
        # The device's day may differ from UTC by its time zone, never by more.
        if day and abs((date.fromisoformat(day) - today).days) <= 1:
            return day
    except ValueError:
        pass
    return today.isoformat()


def client_ip(request):
    # Behind the Ingress, the client address is the first one of X-Forwarded-For.
    forwarded = request.headers.get('x-forwarded-for', '').split(',')[0].strip()
    return (forwarded or (request.client.host if request.client else ''))[:45]


def record_scan(row, body, request, scanned_by, db):
    """Checks a QR code at a zone and logs the scan, whatever its result."""
    zone = row.data
    code = body.code.strip()
    day = scan_day(body.day)
    project = db.get(Project, row.project_id)
    data = upgrade_project(project.data) if project else {'people': [], 'templates': []}
    person = next((item for item in data.get('people', []) if item.get('id') == code), None)
    status, reason = 'valid', ''
    if not zone['active']:
        status, reason = 'invalid', 'This scan zone is closed'
    elif not person:
        status, reason = 'invalid', 'Unknown badge'
    else:
        zones = person_zones(person.get('zones', ''))
        if zone['zones'] and zones is not None and not zones & set(zone['zones']):
            status, reason = 'invalid', 'No access to this zone'
        elif zone['codes'] and not set(person.get('codes', [])) & set(zone['codes']):
            status, reason = 'invalid', 'No access to this zone'
        elif zone['templates'] and person.get('template') not in zone['templates']:
            status, reason = 'invalid', 'Badge type not allowed here'
    previous = []
    if status == 'valid':
        query = select(Scan.scanned_at).where(Scan.zone_id == row.id, Scan.code == code, Scan.status != 'invalid')
        if zone['repeat'] == 'daily':
            query = query.where(Scan.day == day)
        previous = [moment.isoformat() + 'Z' for moment in db.scalars(query.order_by(Scan.id))]
        if previous:
            status, reason = 'already', 'Already scanned today' if zone['repeat'] == 'daily' else ''
    db.add(Scan(zone_id=row.id, code=code[:64], status=status, reason=reason, raw=body.code, day=day,
                scanned_at=datetime.now(timezone.utc).replace(tzinfo=None), scanned_by=scanned_by,
                device=body.device, agent=body.agent.strip()[:120], user_agent=request.headers.get('user-agent', '')[:255], ip=client_ip(request)))
    db.commit()
    result = {'status': status, 'reason': reason, 'zone': zone['name'], 'previous': previous, 'person': None}
    # Red results show no identity: the badge may belong to someone else's event.
    if status != 'invalid':
        names = {item['code']: item['name'] for item in data.get('templates', [])}
        shown = {'lastname': person.get('lastname', ''), 'firstname': person.get('firstname', '')}
        for key in zone['display']:
            if key == 'template':
                shown['template'] = names.get(person.get('template', ''), person.get('template', ''))
            elif key == 'codes':
                shown['codes'] = person.get('codes', [])
            else:
                shown[key] = person.get(key, '')
        result['person'] = shown
    return result


class RoleBody(BaseModel):
    grants: dict[str, dict[str, list[str]]]


@app.get('/api/roles')
def roles(request: Request, db: DB):
    if not allows(request.state.grants, 'roles', 'read'):
        raise HTTPException(403, 'Access denied')
    return [{'name': role.name, 'grants': role.grants} for role in db.scalars(select(Role))]


@app.put('/api/roles/{name}')
def save_role(name: str, body: RoleBody, request: Request, db: DB):
    if not allows(request.state.grants, 'roles', 'write'):
        raise HTTPException(403, 'Access denied')
    if name == 'admin' or not re.fullmatch(r'[a-zA-Z0-9_-]{1,80}', name):
        raise HTTPException(422, 'Reserved or invalid role')
    for resource, actions in body.grants.items():
        if resource not in ('templates', 'participants', 'roles', 'projects', 'scans') or any(action not in ('read', 'write') for action in actions):
            raise HTTPException(422, 'Unknown permission')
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
        raise HTTPException(403, 'Creating accounts requires role management rights')
    if body.username.startswith(OIDC_PREFIX):
        raise HTTPException(422, 'Username reserved for Authentik accounts')
    if not db.get(Role, body.role):
        raise HTTPException(422, 'Unknown role')
    if db.get(User, body.username):
        raise HTTPException(409, 'Username already taken')
    identifier = new_badge_id()
    db.add(User(username=body.username, password=password_hash.hash(body.password), role=body.role, badge_id=identifier))
    db.commit()
    return {'username': body.username, 'badge_id': identifier}


@app.get('/api/participants')
def users(request: Request, db: DB):
    if not allows(request.state.grants, 'participants', 'read'):
        raise HTTPException(403, 'Access denied')
    return [{'username': user.username, 'name': user.name, 'email': user.email, 'role': user.role} for user in db.scalars(select(User).order_by(User.name, User.username))]


class UserRoleBody(BaseModel):
    role: str = Field(max_length=80)


@app.put('/api/participants/{username}/role')
def save_user_role(username: str, body: UserRoleBody, request: Request, db: DB):
    # Assigning a role amounts to granting its rights: same requirement as role management.
    if not allows(request.state.grants, 'roles', 'write'):
        raise HTTPException(403, 'Assigning roles requires role management rights')
    if username == request.state.username:
        raise HTTPException(422, 'You cannot change your own role')
    user = db.get(User, username)
    if not user:
        raise HTTPException(404, 'User not found')
    if not db.get(Role, body.role):
        raise HTTPException(422, 'Unknown role')
    user.role = body.role
    db.commit()
    return {'username': user.username, 'name': user.name, 'email': user.email, 'role': user.role}


MIGRATIONS = Path(__file__).with_name('migrations')
# Revision of the schema that `create_all` used to create before migrations.
BASELINE_REVISION = '0001'


def migrate(bind):
    """Brings the schema to the latest Alembic revision (migrations/versions)."""
    config = AlembicConfig()
    config.set_main_option('script_location', str(MIGRATIONS))
    with bind.begin() as connection:
        config.attributes['connection'] = connection
        tables = inspect(connection)
        # Database created by `create_all`, untracked: it is already at the initial revision.
        # A `create_all` database that already holds the permission tables (tests) is at 0002,
        # one that holds the scan tables is at the latest revision.
        if tables.has_table('users') and not tables.has_table('alembic_version'):
            revision = '0005' if tables.has_table('scan_zones') else '0002' if tables.has_table('template_access') else BASELINE_REVISION
            alembic_command.stamp(config, revision)
        alembic_command.upgrade(config, 'head')


def bootstrap():
    secret()
    migrate(engine)
    with Sessions() as db:
        # The admin role cannot be changed through the API: it gets every right back, including those
        # on resources added since it was created.
        # "groups" is only granted to the admin role: save_role does not know this resource.
        grants = {resource: {'read': ['*'], 'write': ['*']} for resource in ('templates', 'participants', 'roles', 'projects', 'groups', 'scans')}
        if admin := db.get(Role, 'admin'):
            admin.grants = grants
        else:
            db.add(Role(name='admin', grants=grants))
        if not db.get(Role, DEFAULT_ROLE):
            db.add(Role(name=DEFAULT_ROLE, grants={}))
        # Ready-made role for badge scanning (scan with every zone and manage the zones).
        if not db.get(Role, SCANNER_ROLE):
            db.add(Role(name=SCANNER_ROLE, grants={'scans': {'read': ['*'], 'write': ['*']}}))
        # Only local account: the emergency administrator. Everyone else signs in through Authentik.
        username = os.environ['ADMIN_USERNAME']
        if username != 'admin' and (legacy := db.get(User, 'admin')):
            db.delete(legacy)
        if not db.get(User, username):
            # argon2 hash, not a plain-text password: the .env never contains the secret itself.
            password = os.environ['ADMIN_PASSWORD_HASH']
            if not password.startswith('$argon2'):
                raise RuntimeError('ADMIN_PASSWORD_HASH must be an argon2 hash')
            db.add(User(username=username, password=password, role='admin', name=username, badge_id=new_badge_id()))
        db.commit()


if __name__ == '__main__':
    bootstrap()
