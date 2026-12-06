"""Repair databases stamped past 0015 without generated form metadata."""
from alembic import op
import sqlalchemy as sa

revision = '0017'
down_revision = '0016'
branch_labels = None
depends_on = None


def upgrade():
    columns = {column['name'] for column in sa.inspect(op.get_bind()).get_columns('form_sources')}
    if 'generated_form' not in columns:
        op.add_column('form_sources', sa.Column('generated_form', sa.JSON(), nullable=True))


def downgrade():
    raise RuntimeError('Forward-only repair; preserve existing generated form links.')
