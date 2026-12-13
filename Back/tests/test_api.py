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
            main.Role(name='admin', grants={'templates': {'read': ['*'], 'write': ['*']}, 'participants': {'read': ['*'], 'write': ['*']}, 'roles': {'read': ['*'], 'write': ['*']}, 'projects': {'read': ['*'], 'write': ['*']}, 'groups': {'read': ['*'], 'write': ['*']}, 'scans': {'read': ['*'], 'write': ['*']}}),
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
    return {'name': 'Test', 'format': 'A6', 'width': 105, 'height': 148, 'duplex': False, 'backgrounds': {'front': None, 'back': None}, 'fields': [{'id': 'name', 'kind': 'name', 'label': 'Last name', 'value': 'Martin', 'x': 10, 'y': 10, 'width': 80, 'height': 10, 'size': 20, 'color': '#19372e', 'side': 'front'}]}


def test_unauthenticated_and_forged_tokens_are_rejected(client):
    assert client.get('/api/templates').status_code == 401
    forged = jwt.encode({'sub': 'admin', 'exp': 9999999999}, 'wrong-secret-012345678901234567890', algorithm='HS256')
    assert client.get('/api/templates', headers={'Authorization': f'Bearer {forged}'}).status_code == 401
    assert client.post('/api/login', json={'username': 'admin', 'password': 'wrong'}).status_code == 401


def test_field_write_and_read_permissions(client):
    data = template()
    assert client.put('/api/templates/test', json=data, headers=headers(client)).status_code == 200
    editor = headers(client, 'editor')
    # Legacy template (no owner): visible and writable according to the role rules alone.
    legacy(client, 'test')
    response = client.get('/api/templates', headers=editor)
    assert response.json() == [{'id': 'test', 'name': 'Test', 'fields': [{'value': 'Martin'}], 'meta': {'owner': None, 'ownerName': '', 'access': 'write', 'manage': False}}]
    data['fields'][0]['value'] = 'Dupont'
    assert client.put('/api/templates/test', json=data, headers=editor).status_code == 200
    data['fields'][0]['x'] = 15
    assert client.put('/api/templates/test', json=data, headers=editor).status_code == 403
    assert client.put('/api/roles/custom', json={'grants': {}}, headers=editor).status_code == 403


def legacy(client, template_id):
    with main.Sessions() as db:
        db.get(main.Template, template_id).owner = None
        db.commit()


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
    data['fields'].append({**data['fields'][0], 'id': 'role', 'kind': 'text', 'label': 'Free text', 'value': 'VOLUNTEER', 'y': 30, 'code': 'VOLUNTEER'})
    response = client.put('/api/templates/test', json=data, headers=admin)
    assert response.status_code == 200
    fields = response.json()['fields']
    assert fields[1]['code'] == 'VOLUNTEER' and 'code' not in fields[0]
    data['fields'][1]['code'] = 'not valid'
    assert client.put('/api/templates/test', json=data, headers=admin).status_code == 422
    access = {**data['fields'][0], 'kind': 'access', 'label': 'Access sticker', 'value': 'VIP', 'y': 50, 'code': 'VIP'}
    data['fields'][1]['code'] = 'VOLUNTEER'
    data['fields'].append({**access, 'id': 'vip'})
    assert client.put('/api/templates/test', json=data, headers=admin).status_code == 200
    data['fields'].append({**access, 'id': 'vip-2', 'y': 70})
    assert client.put('/api/templates/test', json=data, headers=admin).status_code == 422
    data['fields'][-1]['code'] = 'PRESS'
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
        {**base, 'id': 'zones', 'kind': 'zones', 'label': 'Security zones', 'value': 'ZONE A', 'y': 30, 'zones': zones},
        {**base, 'id': 'photo', 'kind': 'photo', 'label': 'Photo', 'value': image, 'y': 50},
        {**base, 'id': 'function', 'kind': 'function', 'label': 'Function', 'value': 'VOLUNTEER', 'y': 70},
        {**base, 'id': 'vip', 'kind': 'access', 'label': 'Access sticker', 'value': 'VIP', 'y': 85, 'width': 20, 'height': 14, 'code': 'VIP', 'sticker': {'shape': 'star6', 'background': '#f2a900', 'borderStyle': 'double', 'borderColor': '#19372e', 'borderWidth': 1.2, 'rotation': 15}},
    ]
    assert client.put('/api/templates/test', json=data, headers=admin).status_code == 200
    assert client.get('/api/templates', headers=admin).json() == [{'id': 'test', **data, 'meta': {'owner': 'admin', 'ownerName': 'admin', 'access': 'write', 'manage': True}}]
    invalid = [
        (1, 'zones', {**zones, 'rows': 4}),
        (1, 'zones', {**zones, 'allAccessFont': 'Comic Sans'}),
        (1, 'zones', {**zones, 'colors': ['red']}),
        (0, 'zones', zones),
        (2, 'value', 'https://example.com/photo.png'),
        (3, 'code', 'VOLUNTEER'),
        (3, 'unknown', True),
        (3, 'sticker', {'shape': 'round'}),
        (4, 'sticker', {'shape': 'hexagon'}),
        (4, 'sticker', {'borderStyle': 'groove'}),
        (4, 'sticker', {'borderWidth': 6}),
        (4, 'sticker', {'rotation': 360}),
    ]
    for index, key, value in invalid:
        broken = {**data, 'fields': [dict(f) for f in data['fields']]}
        broken['fields'][index][key] = value
        assert client.put('/api/templates/test', json=broken, headers=admin).status_code == 422, key
    assert client.put('/api/templates/test', json={**data, 'backgrounds': {'front': 'javascript:alert(1)', 'back': None}}, headers=admin).status_code == 422


def test_generation_project(client):
    admin = headers(client)
    person = {'id': 'a' * 32, 'lastname': 'MARTIN', 'firstname': 'Camille', 'function': 'Volunteer', 'zones': '1, 3', 'codes': ['VIP'], 'photo': 'https://example.com/camille.jpg', 'template': 'STAFF'}
    guest = {**person, 'id': 'b' * 32, 'template': 'GUEST'}
    templates = [
        {'code': 'STAFF', 'name': 'Team', 'templateId': 'test', 'template': template()},
        {'code': 'GUEST', 'name': 'Guests', 'templateId': None, 'template': {**template(), 'name': 'Guests', 'format': 'A7', 'width': 74, 'height': 105}},
    ]
    data = {'name': 'Expo 2026', 'event': 'Expo Experience', 'startDate': '2026-06-12', 'endDate': '2026-06-14', 'templates': templates, 'people': [person, guest], 'peopleFile': {'name': 'people.csv', 'data': 'data:text/csv;base64,TGFzdCBuYW1lCk1BUlRJTgo=', 'importedAt': '2026-06-01T10:00:00Z'}}
    response = client.put('/api/projects/expo', json=data, headers=admin)
    assert response.status_code == 200
    assert client.get('/api/projects', headers=admin).json() == [{'id': 'expo', 'name': 'Expo 2026', 'event': 'Expo Experience', 'startDate': '2026-06-12', 'endDate': '2026-06-14', 'count': 2, 'templateCount': 2}]
    assert client.get('/api/projects/expo', headers=admin).json() == {'id': 'expo', **data}
    assert client.get('/api/projects/unknown', headers=admin).status_code == 404
    editor = headers(client, 'editor')
    assert client.get('/api/projects', headers=editor).status_code == 403
    assert client.put('/api/projects/expo', json=data, headers=editor).status_code == 403
    invalid = [
        {**data, 'people': [person, person]},
        {**data, 'peopleFile': {'name': 'people.csv', 'data': 'javascript:alert(1)', 'importedAt': ''}},
        {**data, 'peopleFile': {'name': '', 'data': 'data:text/csv;base64,', 'importedAt': ''}},
        {**data, 'people': [{**person, 'codes': ['not valid']}]},
        {**data, 'people': [{**person, 'photo': 'http://example.com/camille.jpg'}]},
        {**data, 'people': [{**person, 'unknown': True}]},
        {**data, 'people': [{**person, 'template': 'UNKNOWN'}]},
        {**data, 'people': [{**person, 'template': 'lowercase'}]},
        {**data, 'templates': [templates[0], {**templates[1], 'code': 'STAFF'}]},
        {**data, 'templates': [{**templates[0], 'code': ''}]},
        {**data, 'templates': [{**templates[0], 'name': ''}]},
        {**data, 'templates': [{**templates[0], 'template': {**template(), 'width': 10}}]},
        {**data, 'name': ''},
        {**data, 'startDate': None},
        {k: v for k, v in data.items() if k != 'endDate'},
        {**data, 'endDate': '2026-06-11'},
        {**data, 'startDate': '12/06/2026'},
        {**data, 'startDate': 1781222400},
        {**data, 'startDate': '2026-02-30'},
    ]
    for body in invalid:
        assert client.put('/api/projects/expo', json=body, headers=admin).status_code == 422
    assert client.put('/api/projects/expo', json={'name': 'Empty', 'startDate': '2026-06-12', 'endDate': '2026-06-12'}, headers=admin).status_code == 200
    # Any number of templates is accepted.
    many = [{'code': f'M{i}', 'name': f'Template {i}', 'template': template()} for i in range(30)]
    assert client.put('/api/projects/expo', json={**data, 'templates': many, 'people': []}, headers=admin).status_code == 200


def test_single_template_projects_are_upgraded(client):
    admin = headers(client)
    legacy = {'name': 'Old', 'event': '', 'startDate': '2026-06-12', 'endDate': '2026-06-12', 'templateId': 'test', 'template': template(), 'people': [{'id': 'c' * 32, 'lastname': 'DURAND', 'firstname': '', 'function': '', 'zones': '', 'codes': [], 'photo': ''}]}
    with main.Sessions() as db:
        db.add(main.Project(id='old', data=legacy))
        db.commit()
    project = client.get('/api/projects/old', headers=admin).json()
    assert 'template' not in project and 'templateId' not in project
    assert project['templates'] == [{'code': 'A', 'name': 'Test', 'templateId': 'test', 'template': template()}]
    assert project['people'][0]['template'] == 'A'
    assert client.get('/api/projects', headers=admin).json()[0]['templateCount'] == 1
    body = {k: v for k, v in project.items() if k != 'id'}
    assert client.put('/api/projects/old', json=body, headers=admin).status_code == 200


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
    assert me == {'username': 'oidc:abc123', 'name': 'Camille Martin', 'grants': {}, 'admin': False}
    assert client.get('/api/templates', headers=auth).status_code == 403
    admin = headers(client)
    listed = client.get('/api/participants', headers=admin).json()
    assert {'username': 'oidc:abc123', 'name': 'Camille Martin', 'email': 'camille@example.org', 'role': 'invite'} in listed
    # The role is assigned in EventFlow and survives later sign-ins; the name follows Authentik.
    assert client.put('/api/participants/oidc:abc123/role', json={'role': 'editor'}, headers=admin).status_code == 200
    oidc.identity['name'] = 'Camille Martin-Durand'
    auth = {'Authorization': 'Bearer ' + oidc()['access_token']}
    me = client.get('/api/me', headers=auth).json()
    assert me['name'] == 'Camille Martin-Durand' and me['grants']['templates']['write'] == ['fields.*.value']
    # No local password for an Authentik account, and no "oidc:" username created by hand.
    assert client.post('/api/login', json={'username': 'oidc:abc123', 'password': ''}).status_code == 401
    assert client.post('/api/participants', json={'username': 'oidc:other', 'password': 'example-password', 'role': 'editor'}, headers=admin).status_code == 422


def test_role_assignment_rules(client, oidc):
    oidc()
    admin = headers(client)
    assert client.put('/api/participants/oidc:abc123/role', json={'role': 'unknown'}, headers=admin).status_code == 422
    assert client.put('/api/participants/admin/role', json={'role': 'editor'}, headers=admin).status_code == 422
    assert client.put('/api/participants/nobody/role', json={'role': 'editor'}, headers=admin).status_code == 404
    editor = headers(client, 'editor')
    assert client.get('/api/participants', headers=editor).status_code == 403
    assert client.put('/api/participants/oidc:abc123/role', json={'role': 'admin'}, headers=editor).status_code == 403


def test_oidc_rejects_bad_state_and_keeps_local_accounts_apart(client, oidc):
    assert 'login_error' in oidc(state='forged')
    # An "admin" sub does not give access to the local admin account.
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
    main.migrate(engine)  # replayable: already at the latest revision
    with engine.connect() as connection:
        assert compare_metadata(MigrationContext.configure(connection), main.Base.metadata) == []
        assert MigrationContext.configure(connection).get_current_revision() is not None
        assert inspect(connection).has_table('alembic_version')


def test_migrations_adopt_a_create_all_database():
    from alembic.migration import MigrationContext
    from alembic.script import ScriptDirectory
    engine = create_engine('sqlite://', poolclass=StaticPool)
    main.Base.metadata.create_all(engine)
    main.migrate(engine)  # stamped at the initial revision, then brought to the latest
    with engine.connect() as connection:
        assert MigrationContext.configure(connection).get_current_revision() == ScriptDirectory(str(main.MIGRATIONS)).get_current_head()


def add_user(username, role):
    with main.Sessions() as db:
        db.add(main.User(username=username, password=main.password_hash.hash('example-password'), role=role, badge_id=main.new_badge_id(), name=username.title()))
        db.commit()


def ids(response):
    assert response.status_code == 200
    return {model['id']: model['meta']['access'] for model in response.json()}


def test_templates_are_private_until_shared(client):
    add_user('alice', 'admin')
    admin, alice, editor = headers(client), headers(client, 'alice'), headers(client, 'editor')
    for name in ('one', 'two'):
        assert client.put(f'/api/templates/{name}', json={**template(), 'name': name}, headers=admin).status_code == 200
    # Several templates coexist; other people's are invisible and cannot be overwritten.
    assert ids(client.get('/api/templates', headers=admin)) == {'one': 'write', 'two': 'write'}
    assert ids(client.get('/api/templates', headers=alice)) == {}
    assert client.put('/api/templates/one', json=template(), headers=alice).status_code == 404
    assert client.get('/api/templates/one/access', headers=alice).status_code == 404
    # Direct sharing: write for an administrator, read-only for the others.
    entries = [{'type': 'user', 'id': 'alice', 'level': 'write'}, {'type': 'user', 'id': 'editor', 'level': 'read'}]
    response = client.put('/api/templates/one/access', json={'entries': entries}, headers=admin)
    assert response.status_code == 200
    assert response.json() == {'owner': 'admin', 'entries': [{'type': 'user', 'id': 'alice', 'level': 'write', 'name': 'Alice'}, {'type': 'user', 'id': 'editor', 'level': 'read', 'name': 'editor'}]}
    assert ids(client.get('/api/templates', headers=alice)) == {'one': 'write'}
    assert client.put('/api/templates/one', json={**template(), 'name': 'By Alice'}, headers=alice).status_code == 200
    assert ids(client.get('/api/templates', headers=editor)) == {'one': 'read'}
    assert client.put('/api/templates/one', json=template(), headers=editor).status_code == 403
    # Only the owner manages permissions.
    assert client.put('/api/templates/one/access', json={'entries': []}, headers=alice).status_code == 403
    invalid = [
        [{'type': 'user', 'id': 'editor', 'level': 'write'}],
        [{'type': 'user', 'id': 'nobody', 'level': 'read'}],
        [{'type': 'user', 'id': 'admin', 'level': 'read'}],
        [{'type': 'group', 'id': 'nogroup', 'level': 'read'}],
        [{'type': 'user', 'id': 'alice', 'level': 'read'}, {'type': 'user', 'id': 'alice', 'level': 'write'}],
        [{'type': 'role', 'id': 'admin', 'level': 'read'}],
    ]
    for body in invalid:
        assert client.put('/api/templates/one/access', json={'entries': body}, headers=admin).status_code == 422, body
    assert client.put('/api/templates/one/access', json={'entries': []}, headers=admin).status_code == 200
    assert ids(client.get('/api/templates', headers=alice)) == {}


def test_groups_share_templates(client):
    add_user('alice', 'admin')
    add_user('bob', 'admin')
    admin, alice, bob, editor = headers(client), headers(client, 'alice'), headers(client, 'bob'), headers(client, 'editor')
    assert client.get('/api/groups', headers=editor).status_code == 403
    response = client.post('/api/groups', json={'name': 'Team', 'members': ['alice', 'editor']}, headers=admin)
    assert response.status_code == 201
    group = response.json()
    assert group['name'] == 'Team' and [m['username'] for m in group['members']] == ['alice', 'editor']
    assert client.post('/api/groups', json={'name': 'Team'}, headers=admin).status_code == 409
    assert client.post('/api/groups', json={'name': 'X', 'members': ['nobody']}, headers=admin).status_code == 422
    # Each administrator has their own groups.
    assert client.post('/api/groups', json={'name': 'Team'}, headers=bob).status_code == 201
    assert group['id'] not in [g['id'] for g in client.get('/api/groups', headers=bob).json()]
    assert client.put(f'/api/groups/{group["id"]}', json={'name': 'Stolen'}, headers=bob).status_code == 404
    assert client.put('/api/templates/one', json=template(), headers=admin).status_code == 200
    entries = [{'type': 'group', 'id': group['id'], 'level': 'write'}]
    assert client.put('/api/templates/one/access', json={'entries': entries}, headers=bob).status_code == 404
    assert client.put('/api/templates/one/access', json={'entries': entries}, headers=admin).status_code == 200
    # Write through the group for the administrator, capped to read for the non-administrator.
    assert ids(client.get('/api/templates', headers=alice)) == {'one': 'write'}
    assert ids(client.get('/api/templates', headers=editor)) == {'one': 'read'}
    assert ids(client.get('/api/templates', headers=bob)) == {}
    response = client.put(f'/api/groups/{group["id"]}', json={'name': 'Team', 'members': ['bob']}, headers=admin)
    assert response.status_code == 200
    assert ids(client.get('/api/templates', headers=bob)) == {'one': 'write'}
    assert ids(client.get('/api/templates', headers=alice)) == {}
    assert client.delete(f'/api/groups/{group["id"]}', headers=admin).status_code == 204
    assert ids(client.get('/api/templates', headers=bob)) == {}
    assert client.get('/api/templates/one/access', headers=admin).json()['entries'] == []


def test_sharing_a_legacy_template_claims_it(client):
    add_user('alice', 'admin')
    admin, alice = headers(client), headers(client, 'alice')
    assert client.put('/api/templates/old', json=template(), headers=admin).status_code == 200
    legacy(client, 'old')
    assert client.get('/api/templates', headers=alice).json()[0]['meta']['manage'] is True
    assert client.put('/api/templates/old/access', json={'entries': []}, headers=alice).status_code == 200
    assert ids(client.get('/api/templates', headers=admin)) == {}
    assert client.get('/api/me', headers=alice).json()['admin'] is True


def test_migration_0002_keeps_templates_shared_and_grants_groups():
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import text
    engine = create_engine('sqlite://', poolclass=StaticPool)
    config = Config()
    config.set_main_option('script_location', str(main.MIGRATIONS))
    with engine.begin() as connection:
        config.attributes['connection'] = connection
        command.upgrade(config, '0001')
        connection.execute(text("INSERT INTO roles (name, grants) VALUES ('admin', '{\"templates\": {\"read\": [\"*\"], \"write\": [\"*\"]}}')"))
        connection.execute(text("INSERT INTO templates (id, data) VALUES ('old', '{}')"))
    main.migrate(engine)
    with main.sessionmaker(engine)() as db:
        assert db.get(main.Role, 'admin').grants['groups'] == {'read': ['*'], 'write': ['*']}
        assert db.get(main.Template, 'old').owner is None


def test_rename_and_delete_templates(client):
    add_user('alice', 'admin')
    admin, alice, editor = headers(client), headers(client, 'alice'), headers(client, 'editor')
    assert client.put('/api/templates/one', json=template(), headers=admin).status_code == 200
    assert client.patch('/api/templates/one', json={'name': 'Stolen'}, headers=alice).status_code == 404
    assert client.delete('/api/templates/one', headers=alice).status_code == 404
    entries = [{'type': 'user', 'id': 'alice', 'level': 'write'}, {'type': 'user', 'id': 'editor', 'level': 'read'}]
    assert client.put('/api/templates/one/access', json={'entries': entries}, headers=admin).status_code == 200
    # Write: renaming yes, deleting no (reserved to the owner).
    response = client.patch('/api/templates/one', json={'name': '  Press badge  '}, headers=alice)
    assert response.status_code == 200 and response.json()['name'] == 'Press badge'
    assert client.get('/api/templates', headers=admin).json()[0]['name'] == 'Press badge'
    assert client.patch('/api/templates/one', json={'name': 'X'}, headers=editor).status_code == 403
    assert client.patch('/api/templates/one', json={'name': ' '}, headers=admin).status_code == 422
    assert client.patch('/api/templates/one', json={'name': 'X', 'width': 10}, headers=admin).status_code == 422
    assert client.delete('/api/templates/one', headers=alice).status_code == 403
    assert client.delete('/api/templates/one', headers=editor).status_code == 403
    assert client.delete('/api/templates/one', headers=admin).status_code == 204
    assert client.get('/api/templates', headers=admin).json() == []
    assert ids(client.get('/api/templates', headers=alice)) == {}
    # Recreating the same id starts again without any share.
    assert client.put('/api/templates/one', json=template(), headers=admin).status_code == 200
    assert client.get('/api/templates/one/access', headers=admin).json()['entries'] == []


def test_migration_0003_renames_the_sticker_key():
    import json
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import text
    engine = create_engine('sqlite://', poolclass=StaticPool)
    config = Config()
    config.set_main_option('script_location', str(main.MIGRATIONS))
    legacy = {**template(), 'fields': [{'id': 'vip', 'kind': 'access', 'code': 'VIP', 'pastille': {'shape': 'star'}}]}
    project = {'name': 'Old', 'template': legacy, 'templates': [{'code': 'A', 'template': legacy}]}
    with engine.begin() as connection:
        config.attributes['connection'] = connection
        command.upgrade(config, '0002')
        connection.execute(text('INSERT INTO templates (id, data) VALUES (:id, :data)'), {'id': 'old', 'data': json.dumps(legacy)})
        connection.execute(text('INSERT INTO projects (id, data) VALUES (:id, :data)'), {'id': 'old', 'data': json.dumps(project)})
    main.migrate(engine)
    with main.sessionmaker(engine)() as db:
        field = db.get(main.Template, 'old').data['fields'][0]
        assert field == {'id': 'vip', 'kind': 'access', 'code': 'VIP', 'sticker': {'shape': 'star'}}
        data = db.get(main.Project, 'old').data
        assert data['template']['fields'][0]['sticker'] == {'shape': 'star'}
        assert data['templates'][0]['template']['fields'][0] == field
    with engine.begin() as connection:
        config.attributes['connection'] = connection
        command.downgrade(config, '0002')
    with main.sessionmaker(engine)() as db:
        assert 'sticker' not in db.get(main.Template, 'old').data['fields'][0]


DEVICE = {'device': 'device-0001', 'agent': 'Gate 1 · Marie'}


def scan_project(client, admin):
    people = [
        {'id': 'a' * 32, 'lastname': 'Martin', 'firstname': 'Alice', 'function': 'Referee', 'zones': '1, 3', 'codes': ['MEAL'], 'template': 'A'},
        {'id': 'b' * 32, 'lastname': 'Durand', 'firstname': 'Bob', 'function': 'Press', 'zones': 'ALL', 'template': 'B'},
        {'id': 'c' * 32, 'lastname': 'Petit', 'firstname': 'Chloe', 'zones': '2', 'template': 'A'},
    ]
    templates = [{'code': code, 'name': name, 'template': template()} for code, name in (('A', 'Staff'), ('B', 'Media'))]
    body = {'name': 'Cup', 'event': 'Final', 'startDate': '2026-06-12', 'endDate': '2026-06-14', 'templates': templates, 'people': people}
    assert client.put('/api/projects/cup', json=body, headers=admin).status_code == 200


def test_scan_zones_check_badges(client):
    admin = headers(client)
    scan_project(client, admin)
    zone = {'projectId': 'cup', 'name': 'Opening ceremony', 'zones': ['1'], 'display': ['function', 'template']}
    assert client.put('/api/scans/zones/z1', json={**zone, 'projectId': 'none'}, headers=admin).status_code == 422
    saved = client.put('/api/scans/zones/z1', json=zone, headers=admin).json()
    assert saved['projectName'] == 'Cup' and saved['repeat'] == 'once' and len(saved['key']) >= 16
    projects = client.get('/api/scans/projects', headers=admin).json()
    assert projects[0]['zones'] == ['1', '2', '3'] and projects[0]['codes'] == ['MEAL']

    def check(code, day=None):
        return client.post('/api/scans/zones/z1/check', json={'code': code, 'day': day, **DEVICE}, headers=admin).json()

    first = check('a' * 32)
    assert first['status'] == 'valid'
    assert first['person'] == {'lastname': 'Martin', 'firstname': 'Alice', 'function': 'Referee', 'template': 'Staff'}
    again = check('a' * 32)
    assert again['status'] == 'already' and len(again['previous']) == 1
    # All access passes every zone; zone 2 is refused and shows no identity.
    assert check('b' * 32)['status'] == 'valid'
    refused = check('c' * 32)
    assert refused == {'status': 'invalid', 'reason': 'No access to this zone', 'zone': 'Opening ceremony', 'previous': [], 'person': None}
    assert check('unknown')['reason'] == 'Unknown badge'
    log = client.get('/api/scans/zones/z1/log', headers=admin).json()
    assert [item['status'] for item in log] == ['invalid', 'invalid', 'valid', 'already', 'valid']
    # Every scan is logged with its device and agent; unknown badges keep the QR content as read.
    assert log[0]['raw'] == 'unknown' and log[0]['reason'] == 'Unknown badge' and log[2]['raw'] is None
    assert {(item['device'], item['agent'], item['by']) for item in log} == {('device-0001', 'Gate 1 · Marie', 'admin')}
    assert log[0]['userAgent'] and log[0]['ip']
    # The device and the agent are required.
    assert client.post('/api/scans/zones/z1/check', json={'code': 'a' * 32}, headers=admin).status_code == 422
    assert client.post('/api/scans/zones/z1/check', json={'code': 'a' * 32, 'device': 'x', 'agent': 'A'}, headers=admin).status_code == 422
    assert client.get('/api/scans/zones', headers=admin).json()[0]['people'] == 2
    # The project of a zone is fixed; a closed zone refuses everything.
    assert client.put('/api/scans/zones/z1', json={**zone, 'projectId': 'cup2'}, headers=admin).status_code == 422
    client.put('/api/scans/zones/z1', json={**zone, 'active': False}, headers=admin)
    assert check('b' * 32)['reason'] == 'This scan zone is closed'


def test_daily_scan_zone_and_codes(client):
    admin = headers(client)
    scan_project(client, admin)
    client.put('/api/scans/zones/meal', json={'projectId': 'cup', 'name': 'Lunch', 'repeat': 'daily', 'codes': ['MEAL']}, headers=admin)
    from datetime import date, timedelta
    today = date.today()
    check = lambda code, day: client.post('/api/scans/zones/meal/check', json={'code': code, 'day': day, **DEVICE}, headers=admin).json()['status']
    assert check('a' * 32, today.isoformat()) == 'valid'
    assert check('a' * 32, today.isoformat()) == 'already'
    assert check('a' * 32, (today + timedelta(days=1)).isoformat()) == 'valid'
    # Implausible device day: the server day is used.
    assert check('a' * 32, '2001-01-01') == 'already'
    assert check('b' * 32, today.isoformat()) == 'invalid'


def test_public_scanning_link(client):
    admin = headers(client)
    scan_project(client, admin)
    key = client.put('/api/scans/zones/z1', json={'projectId': 'cup', 'name': 'Sign-in desk', 'display': ['zones', 'codes']}, headers=admin).json()['key']
    assert client.get(f'/api/station/{key}').json() == {'name': 'Sign-in desk', 'active': True, 'projectName': 'Cup', 'event': 'Final'}
    result = client.post(f'/api/station/{key}', json={'code': 'a' * 32, **DEVICE}).json()
    assert result['status'] == 'valid' and result['person'] == {'lastname': 'Martin', 'firstname': 'Alice', 'zones': '1, 3', 'codes': ['MEAL']}
    assert client.get('/api/scans/zones/z1/log', headers=admin).json()[0]['by'] == 'link'
    # A renewed key revokes the previous link.
    renewed = client.post('/api/scans/zones/z1/key', headers=admin).json()['key']
    assert client.post(f'/api/station/{key}', json={'code': 'a' * 32, **DEVICE}).status_code == 404
    assert client.get(f'/api/station/{renewed}').status_code == 200
    # Without the scans grant: neither zones nor checks.
    editor = headers(client, 'editor')
    assert client.get('/api/scans/zones', headers=editor).status_code == 403
    assert client.post('/api/scans/zones/z1/check', json={'code': 'a' * 32, **DEVICE}, headers=editor).status_code == 403
    assert client.get('/api/scans/zones').status_code == 401
    assert client.delete('/api/scans/zones/z1', headers=admin).status_code == 204
    assert client.get(f'/api/station/{renewed}').status_code == 404
