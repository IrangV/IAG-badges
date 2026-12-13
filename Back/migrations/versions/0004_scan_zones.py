"""Badge scanning: scan zones and the scans recorded there.

Revision: 0004
Revises: 0003
"""
from alembic import op
import sqlalchemy as sa

revision = '0004'
down_revision = '0003'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'scan_zones',
        sa.Column('id', sa.String(32), primary_key=True),
        sa.Column('project_id', sa.String(32), sa.ForeignKey('projects.id'), nullable=False),
        sa.Column('key', sa.String(64), nullable=False, unique=True),
        sa.Column('data', sa.JSON(), nullable=False),
    )
    op.create_index('ix_scan_zones_project_id', 'scan_zones', ['project_id'])
    op.create_table(
        'scans',
        sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column('zone_id', sa.String(32), sa.ForeignKey('scan_zones.id'), nullable=False),
        sa.Column('code', sa.String(64), nullable=False),
        sa.Column('status', sa.String(8), nullable=False),
        sa.Column('day', sa.String(10), nullable=False),
        sa.Column('scanned_at', sa.DateTime(), nullable=False),
        sa.Column('scanned_by', sa.String(120), nullable=False),
    )
    op.create_index('ix_scans_zone_id', 'scans', ['zone_id'])
    op.create_index('ix_scans_code', 'scans', ['code'])


def downgrade():
    op.drop_table('scans')
    op.drop_table('scan_zones')
