"""add multi-section publishing for modules, lessons and quizzes

Revision ID: a3d5c7e9f1b2
Revises: 8c1f2a7d9e30
Create Date: 2026-12-15 15:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = 'a3d5c7e9f1b2'
down_revision: Union[str, Sequence[str], None] = '8c1f2a7d9e30'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _section_table(name: str, owner_column: str, owner_table: str) -> None:
    op.create_table(
        name,
        sa.Column(owner_column, sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('class_id', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.ForeignKeyConstraint([owner_column], [f'{owner_table}.id']),
        sa.ForeignKeyConstraint(['class_id'], ['classes.id']),
        sa.PrimaryKeyConstraint(owner_column, 'class_id'),
    )
    op.create_index(op.f(f'ix_{name}_class_id'), name, ['class_id'], unique=False)


def upgrade() -> None:
    """Upgrade schema and backfill each row's current single section."""
    _section_table('module_sections', 'module_id', 'lesson_modules')
    _section_table('lesson_sections', 'lesson_id', 'lessons')
    _section_table('quiz_sections', 'quiz_id', 'quizzes')

    op.execute(
        "INSERT INTO module_sections (module_id, class_id) "
        "SELECT id, class_id FROM lesson_modules"
    )
    op.execute(
        "INSERT INTO lesson_sections (lesson_id, class_id) "
        "SELECT id, class_id FROM lessons"
    )
    # Only published quizzes have an audience; drafts get theirs on publish.
    op.execute(
        "INSERT INTO quiz_sections (quiz_id, class_id) "
        "SELECT id, target_class_id FROM quizzes "
        "WHERE status = 'published' AND target_class_id IS NOT NULL"
    )


def downgrade() -> None:
    """Downgrade schema."""
    for name in ('quiz_sections', 'lesson_sections', 'module_sections'):
        op.drop_index(op.f(f'ix_{name}_class_id'), table_name=name)
        op.drop_table(name)
