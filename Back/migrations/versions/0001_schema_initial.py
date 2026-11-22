"""Schéma initial : rôles, utilisateurs, modèles de badge, projets.

Identique à ce que créait `create_all` avant l'arrivée des migrations : une base créée ainsi est
marquée à cette révision par bootstrap() (`stamp`), sans rien recréer.

Révision : 0001
Précédente :
"""
from alembic import op
import sqlalchemy as sa

revision = '0001'
down_revision = None
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'roles',
        sa.Column('name', sa.String(80), nullable=False),
        sa.Column('grants', sa.JSON(), nullable=False),
        sa.PrimaryKeyConstraint('name'),
    )
    op.create_table(
        'users',
        sa.Column('username', sa.String(120), nullable=False),
        sa.Column('password', sa.String(255), nullable=False),
        sa.Column('role', sa.String(80), nullable=False),
        sa.Column('badge_id', sa.String(32), nullable=False),
        sa.Column('name', sa.String(200), nullable=False),
        sa.Column('email', sa.String(254), nullable=False),
        sa.PrimaryKeyConstraint('username'),
        sa.UniqueConstraint('badge_id'),
    )
    op.create_table(
        'templates',
        sa.Column('id', sa.String(32), nullable=False),
        sa.Column('data', sa.JSON(), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_table(
        'projects',
        sa.Column('id', sa.String(32), nullable=False),
        sa.Column('data', sa.JSON(), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )


def downgrade():
    op.drop_table('projects')
    op.drop_table('templates')
    op.drop_table('users')
    op.drop_table('roles')
