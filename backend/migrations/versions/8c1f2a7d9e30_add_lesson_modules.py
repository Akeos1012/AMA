"""add lesson modules

Revision ID: 8c1f2a7d9e30
Revises: 2e38b59fc38e
Create Date: 2026-12-15 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '8c1f2a7d9e30'
down_revision: Union[str, Sequence[str], None] = '2e38b59fc38e'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        'lesson_modules',
        sa.Column('id', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('teacher_id', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('class_id', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('subject_id', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('title', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('description', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('position', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('status', sqlmodel.sql.sqltypes.AutoString(), nullable=False, server_default='draft'),
        sa.Column('published_at', sqlmodel.sql.sqltypes.UTCDateTime(), nullable=True),
        sa.Column('created_at', sqlmodel.sql.sqltypes.UTCDateTime(), nullable=False),
        sa.Column('updated_at', sqlmodel.sql.sqltypes.UTCDateTime(), nullable=True),
        sa.ForeignKeyConstraint(['teacher_id'], ['users.uid']),
        sa.ForeignKeyConstraint(['class_id'], ['classes.id']),
        sa.ForeignKeyConstraint(['subject_id'], ['subjects.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_lesson_modules_teacher_id'), 'lesson_modules', ['teacher_id'], unique=False)
    op.create_index(op.f('ix_lesson_modules_class_id'), 'lesson_modules', ['class_id'], unique=False)
    op.create_index(op.f('ix_lesson_modules_subject_id'), 'lesson_modules', ['subject_id'], unique=False)

    op.add_column('lessons', sa.Column('module_id', sqlmodel.sql.sqltypes.AutoString(), nullable=True))
    op.create_index(op.f('ix_lessons_module_id'), 'lessons', ['module_id'], unique=False)
    op.create_foreign_key('fk_lessons_module_id', 'lessons', 'lesson_modules', ['module_id'], ['id'])


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_constraint('fk_lessons_module_id', 'lessons', type_='foreignkey')
    op.drop_index(op.f('ix_lessons_module_id'), table_name='lessons')
    op.drop_column('lessons', 'module_id')
    op.drop_index(op.f('ix_lesson_modules_subject_id'), table_name='lesson_modules')
    op.drop_index(op.f('ix_lesson_modules_class_id'), table_name='lesson_modules')
    op.drop_index(op.f('ix_lesson_modules_teacher_id'), table_name='lesson_modules')
    op.drop_table('lesson_modules')
