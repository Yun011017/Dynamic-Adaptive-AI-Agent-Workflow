"""add published_at and insights_last_error to execution_actions

Revision ID: 0015
Revises: 0014
Create Date: 2026-11-29 17:30:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "execution_actions",
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "execution_actions",
        sa.Column("insights_last_error", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("execution_actions", "insights_last_error")
    op.drop_column("execution_actions", "published_at")