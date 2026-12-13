"""Access sticker options stored under "sticker".

Templates and generation projects saved by earlier versions keep these options under a legacy
key: it is renamed in every stored badge document (templates, project templates and the
single template of projects saved before multiple templates). No schema change.

Revision: 0003
Revises: 0002
"""
from alembic import op
import sqlalchemy as sa

revision = '0003'
down_revision = '0002'
branch_labels = None
depends_on = None

LEGACY_KEY = 'pastille'
templates = sa.table('templates', sa.column('id', sa.String(32)), sa.column('data', sa.JSON()))
projects = sa.table('projects', sa.column('id', sa.String(32)), sa.column('data', sa.JSON()))


def rename_badge(badge, old, new):
    """Renames the key in the fields of one badge document; True when something changed."""
    changed = False
    if isinstance(badge, dict):
        for field in badge.get('fields') or []:
            if isinstance(field, dict) and old in field:
                field[new] = field.pop(old)
                changed = True
    return changed


def rename_project(data, old, new):
    changed = rename_badge(data.get('template'), old, new)
    for item in data.get('templates') or []:
        if isinstance(item, dict):
            changed = rename_badge(item.get('template'), old, new) or changed
    return changed


def rename(old, new):
    bind = op.get_bind()
    for table, change in ((templates, rename_badge), (projects, rename_project)):
        for row in bind.execute(sa.select(table.c.id, table.c.data)).all():
            data = row.data
            if isinstance(data, dict) and change(data, old, new):
                bind.execute(table.update().where(table.c.id == row.id).values(data=data))


def upgrade():
    rename(LEGACY_KEY, 'sticker')


def downgrade():
    rename('sticker', LEGACY_KEY)
