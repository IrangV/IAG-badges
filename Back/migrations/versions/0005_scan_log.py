"""Scan log: reason, full QR content, scanning device and agent of each scan.

Revision: 0005
Revises: 0004
"""
from alembic import op
import sqlalchemy as sa

revision = '0005'
down_revision = '0004'
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table('scans') as batch:
        batch.add_column(sa.Column('reason', sa.String(200), nullable=False, server_default=''))
        batch.add_column(sa.Column('raw', sa.Text(), nullable=True))
        batch.add_column(sa.Column('device', sa.String(64), nullable=False, server_default=''))
        batch.add_column(sa.Column('agent', sa.String(120), nullable=False, server_default=''))
        batch.add_column(sa.Column('user_agent', sa.String(255), nullable=False, server_default=''))
        batch.add_column(sa.Column('ip', sa.String(45), nullable=False, server_default=''))
    op.create_index('ix_scans_device', 'scans', ['device'])


def downgrade():
    op.drop_index('ix_scans_device', 'scans')
    with op.batch_alter_table('scans') as batch:
        for column in ('ip', 'user_agent', 'agent', 'device', 'raw', 'reason'):
            batch.drop_column(column)
