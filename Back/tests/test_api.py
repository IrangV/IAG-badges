import os
from urllib.parse import parse_qsl, urlsplit
os.environ['DATABASE_URL'] = 'sqlite://'
os.environ['JWT_SECRET'] = 'test-secret-only-012345678901234567890'

import jwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
import main


@pytest.fixture()
def client():
    engine = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
    main.Base.metadata.create_all(engine)
    main.Sessions = sessionmaker(engine)
    with main.Sessions() as db:
        db.add_all([
            main.Role(name='editor', grants={'templates': {'read': ['name', 'fields.*.value'], 'write': ['fields.*.value']}}),
            main.Role(name='admin', grants={'templates': {'read': ['*'], 'write': ['*']}, 'participants': {'read': ['*'], 'write': ['*']}, 'roles': {'read': ['*'], 'write': ['*']}, 'projects': {'read': ['*'], 'write': ['*']}}),
            main.User(username='editor', password=main.password_hash.hash('example-password'), role='editor', badge_id='0' * 32),
            main.User(username='admin', password=main.password_hash.hash('example-password'), role='admin', badge_id='1' * 32),
        ])
        db.commit()
    with TestClient(main.app) as test_client:
        yield test_client


def headers(client, username='admin'):
    response = client.post('/api/login', json={'username': username, 'password': 'example-password'})
    assert response.status_code == 200
    return {'Authorization': 'Bearer ' + response.json()['access_token']}


def template():
    return {'name': 'Test', 'format': 'A6', 'width': 105, 'height': 148, 'duplex': False, 'backgrounds': {'front': None, 'back': None}, 'fields': [{'id': 'name', 'kind': 'name', 'label': 'Nom', 'value': 'Martin', 'x': 10, 'y': 10, 'width': 80, 'height': 10, 'size': 20, 'color': '#19372e', 'side': 'front'}]}


def test_unauthenticated_and_forged_tokens_are_rejected(client):
    assert client.get('/api/templates').status_code == 401
    forged = jwt.encode({'sub': 'admin', 'exp': 9999999999}, 'wrong-secret-012345678901234567890', algorithm='HS256')
    assert client.get('/api/templates', headers={'Authorization': f'Bearer {forged}'}).status_code == 401
    assert client.post('/api/login', json={'username': 'admin', 'password': 'wrong'}).status_code == 401


def test_field_write_and_read_permissions(client):
    data = template()
    assert client.put('/api/templates/test', json=data, headers=headers(client)).status_code == 200
    editor = headers(client, 'editor')
    response = client.get('/api/templates', headers=editor)
    assert response.json() == [{'id': 'test', 'name': 'Test', 'fields': [{'value': 'Martin'}]}]
    data['fields'][0]['value'] = 'Dupont'
    assert client.put('/api/templates/test', json=data, headers=editor).status_code == 200
    data['fields'][0]['x'] = 15
    assert client.put('/api/templates/test', json=data, headers=editor).status_code == 403
    assert client.put('/api/roles/custom', json={'grants': {}}, headers=editor).status_code == 403


def test_bounds_and_unique_qr(client):
    admin = headers(client)
    data = template()
    data['fields'][0]['x'] = 99
    assert client.put('/api/templates/test', json=data, headers=admin).status_code == 422
    identifiers = []
    for name in ['alice', 'bob']:
        response = client.post('/api/participants', json={'username': name, 'password': 'example-password', 'role': 'editor'}, headers=admin)
        assert response.status_code == 201
        identifiers.append(response.json()['badge_id'])
        qr = client.get(f'/api/participants/{name}/qr', headers=admin)
        assert qr.status_code == 200 and qr.content.startswith(b'\x89PNG')
    assert len(set(identifiers)) == 2
    assert all(len(identifier) == 32 for identifier in identifiers)


def test_text_field_code(client):
    admin = headers(client)
    data = template()
    data['fields'].append({**data['fields'][0], 'id': 'role', 'kind': 'text', 'label': 'Texte libre', 'value': 'BÉNÉVOLE', 'y': 30, 'code': 'BENEVOLE'})
    response = client.put('/api/templates/test', json=data, headers=admin)
    assert response.status_code == 200
    fields = response.json()['fields']
    assert fields[1]['code'] == 'BENEVOLE' and 'code' not in fields[0]
    data['fields'][1]['code'] = 'pas valide'
    assert client.put('/api/templates/test', json=data, headers=admin).status_code == 422
    access = {**data['fields'][0], 'kind': 'access', 'label': 'Pastille d’accès', 'value': 'VIP', 'y': 50, 'code': 'VIP'}
    data['fields'][1]['code'] = 'BENEVOLE'
    data['fields'].append({**access, 'id': 'vip'})
    assert client.put('/api/templates/test', json=data, headers=admin).status_code == 200
    data['fields'].append({**access, 'id': 'vip-2', 'y': 70})
    assert client.put('/api/templates/test', json=data, headers=admin).status_code == 422
    data['fields'][-1]['code'] = 'PRESSE'
    assert client.put('/api/templates/test', json=data, headers=admin).status_code == 200


def test_role_change_applies_to_existing_token(client):
    editor = headers(client, 'editor')
    admin = headers(client)
    assert client.put('/api/roles/editor', json={'grants': {}}, headers=admin).status_code == 200
    assert client.get('/api/templates', headers=editor).status_code == 403


def test_template_keeps_every_editor_property(client):
    admin = headers(client)
    image = 'data:image/png;base64,iVBORw0KGgo='
    zones = {'count': 3, 'shape': 'triangle', 'shapes': [None, 'square'], 'labels': 'letters', 'rows': 2, 'margin': 2, 'padding': 1.5, 'colors': ['#c8102e', '#0057b8', '#00843d'], 'allAccess': True, 'allAccessColor': '#19372e', 'allAccessTextColor': '#ffffff', 'allAccessSize': 20, 'allAccessFont': 'Impact, sans-serif', 'allAccessStyle': 'rounded', 'allAccessBorderWidth': 1, 'allAccessBorderColor': '#000000', 'allAccessText': 'ALL ACCESS', 'allAccessScaleX': 80, 'allAccessScaleY': 60}
    data = template()
    data['backgrounds'] = {'front': image, 'back': None}
    base = data['fields'][0]
    data['fields'] += [
        {**base, 'id': 'zones', 'kind': 'zones', 'label': 'Zones de sécurité', 'value': 'ZONE A', 'y': 30, 'zones': zones},
        {**base, 'id': 'photo', 'kind': 'photo', 'label': 'Photo', 'value': image, 'y': 50},
        {**base, 'id': 'function', 'kind': 'function', 'label': 'Fonction', 'value': 'BÉNÉVOLE', 'y': 70},
        {**base, 'id': 'vip', 'kind': 'access', 'label': 'Pastille d’accès', 'value': 'VIP', 'y': 85, 'width': 20, 'height': 14, 'code': 'VIP', 'pastille': {'shape': 'star6', 'background': '#f2a900', 'borderStyle': 'double', 'borderColor': '#19372e', 'borderWidth': 1.2, 'rotation': 15}},
    ]
    assert client.put('/api/templates/test', json=data, headers=admin).status_code == 200
    assert client.get('/api/templates', headers=admin).json() == [{'id': 'test', **data}]
    invalid = [
        (1, 'zones', {**zones, 'rows': 4}),
        (1, 'zones', {**zones, 'allAccessFont': 'Comic Sans'}),
        (1, 'zones', {**zones, 'colors': ['red']}),
        (0, 'zones', zones),
        (2, 'value', 'https://example.com/photo.png'),
        (3, 'code', 'BENEVOLE'),
        (3, 'unknown', True),
        (3, 'pastille', {'shape': 'round'}),
        (4, 'pastille', {'shape': 'hexagon'}),
        (4, 'pastille', {'borderStyle': 'groove'}),
        (4, 'pastille', {'borderWidth': 6}),
        (4, 'pastille', {'rotation': 360}),
    ]
    for index, key, value in invalid:
        broken = {**data, 'fields': [dict(f) for f in data['fields']]}
        broken['fields'][index][key] = value
        assert client.put('/api/templates/test', json=broken, headers=admin).status_code == 422, key
    assert client.put('/api/templates/test', json={**data, 'backgrounds': {'front': 'javascript:alert(1)', 'back': None}}, headers=admin).status_code == 422


def test_generation_project(client):
    admin = headers(client)
    person = {'id': 'a' * 32, 'lastname': 'MARTIN', 'firstname': 'Camille', 'function': 'Bénévole', 'zones': '1, 3', 'codes': ['VIP'], 'photo': 'https://example.com/camille.jpg'}
    data = {'name': 'Volley 2026', 'event': 'Volley Experience', 'startDate': '2026-06-12', 'endDate': '2026-06-14', 'templateId': 'test', 'template': template(), 'people': [person]}
    response = client.put('/api/projects/volley', json=data, headers=admin)
    assert response.status_code == 200
    assert client.get('/api/projects', headers=admin).json() == [{'id': 'volley', 'name': 'Volley 2026', 'event': 'Volley Experience', 'startDate': '2026-06-12', 'endDate': '2026-06-14', 'count': 1}]
    assert client.get('/api/projects/volley', headers=admin).json() == {'id': 'volley', **data}
    assert client.get('/api/projects/inconnu', headers=admin).status_code == 404
    editor = headers(client, 'editor')
    assert client.get('/api/projects', headers=editor).status_code == 403
    assert client.put('/api/projects/volley', json=data, headers=editor).status_code == 403
    invalid = [
        {**data, 'people': [person, person]},
        {**data, 'people': [{**person, 'codes': ['pas valide']}]},
        {**data, 'people': [{**person, 'photo': 'http://example.com/camille.jpg'}]},
        {**data, 'people': [{**person, 'unknown': True}]},
        {**data, 'name': ''},
        {**data, 'startDate': None},
        {k: v for k, v in data.items() if k != 'endDate'},
        {**data, 'endDate': '2026-06-11'},
        {**data, 'startDate': '12/06/2026'},
        {**data, 'startDate': 1781222400},
        {**data, 'startDate': '2026-02-30'},
    ]
    for body in invalid:
        assert client.put('/api/projects/volley', json=body, headers=admin).status_code == 422
    assert client.put('/api/projects/volley', json={'name': 'Vide', 'startDate': '2026-06-12', 'endDate': '2026-06-12'}, headers=admin).status_code == 200


OIDC = {'issuer': 'https://login.example.org/application/o/eventflow/', 'client_id': 'eventflow', 'redirect_uri': 'http://localhost:4200/api/auth/callback'}


@pytest.fixture()
def oidc(client, monkeypatch):
    for key, value in OIDC.items():
        monkeypatch.setenv('OIDC_' + key.upper(), value)
    monkeypatch.setattr(main, 'oidc_metadata', lambda issuer: {'authorization_endpoint': 'https://login.example.org/application/o/authorize/', 'end_session_endpoint': 'https://login.example.org/application/o/eventflow/end-session/'})
    identity = {'sub': 'abc123', 'name': 'Camille Martin', 'email': 'camille@example.org'}

    def exchange(settings, code, verifier):
        assert code == 'the-code' and verifier
        return {'access_token': 'authentik-access-token'}
    monkeypatch.setattr(main, 'oidc_exchange', exchange)

    def userinfo(settings, access_token):
        assert access_token == 'authentik-access-token'
        return dict(identity)
    monkeypatch.setattr(main, 'oidc_userinfo', userinfo)

    def sign_in(state=None):
        response = client.get('/api/auth/login', follow_redirects=False)
        assert response.status_code == 302
        query = dict(parse_qsl(urlsplit(response.headers['location']).query))
        assert query['code_challenge_method'] == 'S256' and query['client_id'] == 'eventflow'
        response = client.get('/api/auth/callback', params={'code': 'the-code', 'state': state or query['state']}, follow_redirects=False)
        assert response.status_code == 302
        location = response.headers['location']
        assert location.startswith('http://localhost:4200/#')
        return dict([location.split('#', 1)[1].split('=', 1)])
    sign_in.identity = identity
    return sign_in


def test_oidc_account_has_no_rights_until_a_role_is_assigned(client, oidc):
    auth = {'Authorization': 'Bearer ' + oidc()['access_token']}
    me = client.get('/api/me', headers=auth).json()
    assert me == {'username': 'oidc:abc123', 'name': 'Camille Martin', 'grants': {}}
    assert client.get('/api/templates', headers=auth).status_code == 403
    admin = headers(client)
    listed = client.get('/api/participants', headers=admin).json()
    assert {'username': 'oidc:abc123', 'name': 'Camille Martin', 'email': 'camille@example.org', 'role': 'invite'} in listed
    # Le rôle s’attribue dans EventFlow et survit aux connexions suivantes ; le nom suit Authentik.
    assert client.put('/api/participants/oidc:abc123/role', json={'role': 'editor'}, headers=admin).status_code == 200
    oidc.identity['name'] = 'Camille Martin-Durand'
    auth = {'Authorization': 'Bearer ' + oidc()['access_token']}
    me = client.get('/api/me', headers=auth).json()
    assert me['name'] == 'Camille Martin-Durand' and me['grants']['templates']['write'] == ['fields.*.value']
    # Pas de mot de passe local pour un compte Authentik, ni d’identifiant « oidc: » créé à la main.
    assert client.post('/api/login', json={'username': 'oidc:abc123', 'password': ''}).status_code == 401
    assert client.post('/api/participants', json={'username': 'oidc:other', 'password': 'example-password', 'role': 'editor'}, headers=admin).status_code == 422


def test_role_assignment_rules(client, oidc):
    oidc()
    admin = headers(client)
    assert client.put('/api/participants/oidc:abc123/role', json={'role': 'inconnu'}, headers=admin).status_code == 422
    assert client.put('/api/participants/admin/role', json={'role': 'editor'}, headers=admin).status_code == 422
    assert client.put('/api/participants/nobody/role', json={'role': 'editor'}, headers=admin).status_code == 404
    editor = headers(client, 'editor')
    assert client.get('/api/participants', headers=editor).status_code == 403
    assert client.put('/api/participants/oidc:abc123/role', json={'role': 'admin'}, headers=editor).status_code == 403


def test_oidc_rejects_bad_state_and_keeps_local_accounts_apart(client, oidc):
    assert 'login_error' in oidc(state='forged')
    # Un sub « admin » ne donne pas accès au compte local admin.
    oidc.identity['sub'] = 'admin'
    token = oidc()['access_token']
    assert client.get('/api/me', headers={'Authorization': 'Bearer ' + token}).json()['username'] == 'oidc:admin'


def test_oidc_logout_ends_authentik_session(client, oidc):
    response = client.get('/api/auth/logout', follow_redirects=False)
    assert response.status_code == 302
    location = urlsplit(response.headers['location'])
    assert location.path == '/application/o/eventflow/end-session/'
    assert dict(parse_qsl(location.query)) == {'client_id': 'eventflow', 'post_logout_redirect_uri': 'http://localhost:4200/'}


def test_bootstrap_replaces_admin_account(client, monkeypatch):
    monkeypatch.setattr(main, 'engine', main.Sessions.kw['bind'])
    monkeypatch.setenv('ADMIN_USERNAME', 'Vince')
    monkeypatch.setenv('ADMIN_PASSWORD_HASH', main.password_hash.hash('a-very-long-password'))
    main.bootstrap()
    assert client.post('/api/login', json={'username': 'admin', 'password': 'example-password'}).status_code == 401
    response = client.post('/api/login', json={'username': 'Vince', 'password': 'a-very-long-password'})
    assert response.status_code == 200
    me = client.get('/api/me', headers={'Authorization': 'Bearer ' + response.json()['access_token']}).json()
    assert me['grants']['roles'] == {'read': ['*'], 'write': ['*']}


def test_oidc_not_configured(client):
    assert client.get('/api/auth/login', follow_redirects=False).status_code == 503


def test_migrations_build_the_model_schema():
    from alembic.autogenerate import compare_metadata
    from alembic.migration import MigrationContext
    from sqlalchemy import inspect
    engine = create_engine('sqlite://', poolclass=StaticPool)
    main.migrate(engine)
    main.migrate(engine)  # rejouable : déjà à la dernière révision
    with engine.connect() as connection:
        assert compare_metadata(MigrationContext.configure(connection), main.Base.metadata) == []
        assert MigrationContext.configure(connection).get_current_revision() is not None
        assert inspect(connection).has_table('alembic_version')


def test_migrations_adopt_a_create_all_database():
    from alembic.migration import MigrationContext
    from alembic.script import ScriptDirectory
    engine = create_engine('sqlite://', poolclass=StaticPool)
    main.Base.metadata.create_all(engine)
    main.migrate(engine)  # marquée à la révision initiale, puis amenée à la dernière
    with engine.connect() as connection:
        assert MigrationContext.configure(connection).get_current_revision() == ScriptDirectory(str(main.MIGRATIONS)).get_current_head()
