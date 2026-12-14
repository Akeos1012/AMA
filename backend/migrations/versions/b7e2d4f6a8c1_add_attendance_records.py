"""add attendance records

Revision ID: b7e2d4f6a8c1
Revises: a3d5c7e9f1b2
Create Date: 2026-12-15 18:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = 'b7e2d4f6a8c1'
down_revision: Union[str, Sequence[str], None] = 'a3d5c7e9f1b2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        'attendance_records',
        sa.Column('id', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('class_id', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('subject_id', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('attendance_date', sa.Date(), nullable=False),
        sa.Column('student_uid', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('status', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('remarks', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('recorded_by', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('created_at', sqlmodel.sql.sqltypes.UTCDateTime(), nullable=False),
        sa.Column('updated_at', sqlmodel.sql.sqltypes.UTCDateTime(), nullable=True),
        sa.ForeignKeyConstraint(['class_id'], ['classes.id']),
        sa.ForeignKeyConstraint(['subject_id'], ['subjects.id']),
        sa.ForeignKeyConstraint(['student_uid'], ['users.uid']),
        sa.ForeignKeyConstraint(['recorded_by'], ['users.uid']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint(
            'class_id', 'subject_id', 'attendance_date', 'student_uid',
            name='uq_attendance_class_subject_date_student',
        ),
    )
    for column in ('class_id', 'subject_id', 'attendance_date', 'student_uid'):
        op.create_index(
            op.f(f'ix_attendance_records_{column}'),
            'attendance_records', [column], unique=False,
        )


def downgrade() -> None:
    """Downgrade schema."""
    for column in ('student_uid', 'attendance_date', 'subject_id', 'class_id'):
        op.drop_index(op.f(f'ix_attendance_records_{column}'), table_name='attendance_records')
    op.drop_table('attendance_records')
