"""add quiz source provenance

Revision ID: e1f3a5b7c9d2
Revises: f7a9c1d3e5b7
Create Date: 2026-12-15 10:50:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel


revision: str = "e1f3a5b7c9d2"
down_revision: Union[str, Sequence[str], None] = "f7a9c1d3e5b7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "quizzes",
        sa.Column(
            "source_lesson_ids",
            sa.JSON(),
            nullable=False,
            server_default=sa.text("'[]'::json"),
        ),
    )
    op.add_column(
        "quizzes",
        sa.Column(
            "source_module_id",
            sqlmodel.sql.sqltypes.AutoString(),
            nullable=True,
        ),
    )
    op.execute(
        "UPDATE quizzes "
        "SET source_lesson_ids = json_build_array(lesson_id) "
        # Postgres has no "json = json" operator; check for an empty array.
        "WHERE json_array_length(source_lesson_ids) = 0"
    )


def downgrade() -> None:
    op.drop_column("quizzes", "source_module_id")
    op.drop_column("quizzes", "source_lesson_ids")
