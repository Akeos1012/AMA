"""add activities, submissions and uploaded files

Revision ID: c9f1a3b5d7e2
Revises: b7e2d4f6a8c1
Create Date: 2026-12-15 20:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel


revision: str = 'c9f1a3b5d7e2'
down_revision: Union[str, Sequence[str], None] = 'b7e2d4f6a8c1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

S = sqlmodel.sql.sqltypes.AutoString
T = sqlmodel.sql.sqltypes.UTCDateTime


def upgrade() -> None:
    op.create_table(
        'activities',
        sa.Column('id', S(), nullable=False),
        sa.Column('teacher_id', S(), nullable=False),
        sa.Column('subject_id', S(), nullable=False),
        sa.Column('class_id', S(), nullable=False),
        sa.Column('module_id', S(), nullable=True),
        sa.Column('title', S(), nullable=False),
        sa.Column('instructions', S(), nullable=True),
        sa.Column('due_at', T(), nullable=True),
        sa.Column('points', sa.Integer(), nullable=False, server_default='100'),
        sa.Column('allow_late_submissions', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('status', S(), nullable=False, server_default='draft'),
        sa.Column('published_at', T(), nullable=True),
        sa.Column('created_at', T(), nullable=False),
        sa.Column('updated_at', T(), nullable=True),
        sa.ForeignKeyConstraint(['teacher_id'], ['users.uid']),
        sa.ForeignKeyConstraint(['subject_id'], ['subjects.id']),
        sa.ForeignKeyConstraint(['class_id'], ['classes.id']),
        sa.ForeignKeyConstraint(['module_id'], ['lesson_modules.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    for column in ('teacher_id', 'subject_id', 'class_id', 'module_id', 'due_at', 'status'):
        op.create_index(op.f(f'ix_activities_{column}'), 'activities', [column], unique=False)

    op.create_table(
        'activity_sections',
        sa.Column('activity_id', S(), nullable=False),
        sa.Column('class_id', S(), nullable=False),
        sa.ForeignKeyConstraint(['activity_id'], ['activities.id']),
        sa.ForeignKeyConstraint(['class_id'], ['classes.id']),
        sa.PrimaryKeyConstraint('activity_id', 'class_id'),
    )
    op.create_index(op.f('ix_activity_sections_class_id'), 'activity_sections', ['class_id'], unique=False)

    op.create_table(
        'activity_submissions',
        sa.Column('id', S(), nullable=False),
        sa.Column('activity_id', S(), nullable=False),
        sa.Column('student_uid', S(), nullable=False),
        sa.Column('class_id', S(), nullable=False),
        sa.Column('text_response', S(), nullable=True),
        sa.Column('submitted_at', T(), nullable=False),
        sa.Column('updated_at', T(), nullable=True),
        sa.Column('score', sa.Float(), nullable=True),
        sa.Column('feedback', S(), nullable=True),
        sa.Column('graded_at', T(), nullable=True),
        sa.Column('graded_by', S(), nullable=True),
        sa.ForeignKeyConstraint(['activity_id'], ['activities.id']),
        sa.ForeignKeyConstraint(['student_uid'], ['users.uid']),
        sa.ForeignKeyConstraint(['class_id'], ['classes.id']),
        sa.ForeignKeyConstraint(['graded_by'], ['users.uid']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('activity_id', 'student_uid', name='uq_submission_activity_student'),
    )
    op.create_index(op.f('ix_activity_submissions_activity_id'), 'activity_submissions', ['activity_id'], unique=False)
    op.create_index(op.f('ix_activity_submissions_student_uid'), 'activity_submissions', ['student_uid'], unique=False)

    op.create_table(
        'activity_files',
        sa.Column('id', S(), nullable=False),
        sa.Column('activity_id', S(), nullable=False),
        sa.Column('submission_id', S(), nullable=True),
        sa.Column('uploaded_by', S(), nullable=False),
        sa.Column('original_name', S(), nullable=False),
        sa.Column('content_type', S(), nullable=False),
        sa.Column('size_bytes', sa.Integer(), nullable=False),
        sa.Column('storage_key', S(), nullable=False),
        sa.Column('created_at', T(), nullable=False),
        sa.ForeignKeyConstraint(['activity_id'], ['activities.id']),
        sa.ForeignKeyConstraint(['submission_id'], ['activity_submissions.id']),
        sa.ForeignKeyConstraint(['uploaded_by'], ['users.uid']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('storage_key'),
    )
    op.create_index(op.f('ix_activity_files_activity_id'), 'activity_files', ['activity_id'], unique=False)
    op.create_index(op.f('ix_activity_files_submission_id'), 'activity_files', ['submission_id'], unique=False)


def downgrade() -> None:
    op.drop_table('activity_files')
    op.drop_table('activity_submissions')
    op.drop_table('activity_sections')
    op.drop_table('activities')
