"""add formative quiz kinds and versions

Revision ID: a2c4e6f8b0d1
Revises: e1f3a5b7c9d2
Create Date: 2026-12-15 11:20:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a2c4e6f8b0d1"
down_revision: Union[str, Sequence[str], None] = "e1f3a5b7c9d2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "quizzes",
        sa.Column(
            "assessment_kind",
            sa.String(),
            nullable=False,
            server_default="official",
        ),
    )
    op.add_column(
        "quizzes",
        sa.Column(
            "formative_version",
            sa.Integer(),
            nullable=False,
            server_default="1",
        ),
    )
    op.create_index(
        "ix_quizzes_assessment_kind",
        "quizzes",
        ["assessment_kind"],
    )
    op.create_index(
        "uq_lesson_practice_quiz",
        "quizzes",
        ["lesson_id"],
        unique=True,
        postgresql_where=sa.text("assessment_kind = 'lesson_practice'"),
        sqlite_where=sa.text("assessment_kind = 'lesson_practice'"),
    )
    op.create_index(
        "uq_module_checkpoint_version",
        "quizzes",
        ["source_module_id", "formative_version"],
        unique=True,
        # Published checkpoints only: drafts all carry version 1 until
        # they are published and numbered.
        postgresql_where=sa.text("assessment_kind = 'module_checkpoint' AND status = 'published'"),
        sqlite_where=sa.text("assessment_kind = 'module_checkpoint' AND status = 'published'"),
    )


def downgrade() -> None:
    op.drop_index("uq_module_checkpoint_version", table_name="quizzes")
    op.drop_index("uq_lesson_practice_quiz", table_name="quizzes")
    op.drop_index("ix_quizzes_assessment_kind", table_name="quizzes")
    op.drop_column("quizzes", "formative_version")
    op.drop_column("quizzes", "assessment_kind")
