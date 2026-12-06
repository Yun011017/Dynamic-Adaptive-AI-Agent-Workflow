"""Allow binding forms without human/AI classification."""
from alembic import op

revision = '0016'
down_revision = '0015'
branch_labels = None
depends_on = None


def upgrade():
    op.drop_constraint('ck_form_binding_copy_source', 'form_execution_bindings', type_='check')
    op.create_check_constraint('ck_form_binding_copy_source', 'form_execution_bindings',
                               "copy_source IN ('人工','ai','general')")


def downgrade():
    raise RuntimeError('Forward-only: unclassified form bindings must be preserved.')
