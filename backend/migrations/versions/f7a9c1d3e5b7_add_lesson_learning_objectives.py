"""add lesson learning objectives

Revision ID: f7a9c1d3e5b7
Revises: d2a4c6e8f0b1
Create Date: 2026-12-15 23:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f7a9c1d3e5b7"
down_revision: Union[str, Sequence[str], None] = "d2a4c6e8f0b1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "lessons",
        sa.Column(
            "learning_objectives",
            sa.JSON(),
            nullable=False,
            server_default=sa.text("'[]'::json"),
        ),
    )


def downgrade() -> None:
    op.drop_column("lessons", "learning_objectives")
