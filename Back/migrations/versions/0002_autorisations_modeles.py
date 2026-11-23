"""Autorisations des modèles : propriétaire, groupes d'utilisateurs et partages.

Les modèles existants gardent un propriétaire NULL : ils restent visibles de tous les rôles qui
lisent les modèles, jusqu'à ce qu'un administrateur les partage (il en devient alors propriétaire).
Le rôle admin reçoit la ressource « groups » sans attendre le prochain bootstrap().

Révision : 0002
Précédente : 0001
"""
from alembic import op
import sqlalchemy as sa

revision = '0002'
down_revision = '0001'
branch_labels = None
depends_on = None

roles = sa.table('roles', sa.column('name', sa.String(80)), sa.column('grants', sa.JSON()))


def upgrade():
    with op.batch_alter_table('templates') as batch:
        batch.add_column(sa.Column('owner', sa.String(120), nullable=True))
    op.create_table(
        'template_access',
        sa.Column('template_id', sa.String(32), nullable=False),
        sa.Column('kind', sa.String(5), nullable=False),
        sa.Column('principal', sa.String(120), nullable=False),
        sa.Column('level', sa.String(5), nullable=False),
        sa.ForeignKeyConstraint(['template_id'], ['templates.id']),
        sa.PrimaryKeyConstraint('template_id', 'kind', 'principal'),
    )
    op.create_table(
        'user_groups',
        sa.Column('id', sa.String(32), nullable=False),
        sa.Column('owner', sa.String(120), nullable=False),
        sa.Column('name', sa.String(150), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('owner', 'name'),
    )
    op.create_table(
        'group_members',
        sa.Column('group_id', sa.String(32), nullable=False),
        sa.Column('username', sa.String(120), nullable=False),
        sa.ForeignKeyConstraint(['group_id'], ['user_groups.id']),
        sa.PrimaryKeyConstraint('group_id', 'username'),
    )
    bind = op.get_bind()
    row = bind.execute(sa.select(roles.c.grants).where(roles.c.name == 'admin')).first()
    if row is not None:
        grants = dict(row.grants or {})
        grants['groups'] = {'read': ['*'], 'write': ['*']}
        bind.execute(roles.update().where(roles.c.name == 'admin').values(grants=grants))


def downgrade():
    op.drop_table('group_members')
    op.drop_table('user_groups')
    op.drop_table('template_access')
    with op.batch_alter_table('templates') as batch:
        batch.drop_column('owner')
