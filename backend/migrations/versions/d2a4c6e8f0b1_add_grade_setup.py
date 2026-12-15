"""add grade setup

Revision ID: d2a4c6e8f0b1
Revises: c9f1a3b5d7e2
Create Date: 2026-12-15 22:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel


revision: str = 'd2a4c6e8f0b1'
down_revision: Union[str, Sequence[str], None] = 'c9f1a3b5d7e2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

S = sqlmodel.sql.sqltypes.AutoString
T = sqlmodel.sql.sqltypes.UTCDateTime


def upgrade() -> None:
    op.create_table(
        'grade_setups',
        sa.Column('id', S(), nullable=False),
        sa.Column('class_id', S(), nullable=False),
        sa.Column('subject_id', S(), nullable=False),
        sa.Column('written_works_weight', sa.Integer(), nullable=False, server_default='30'),
        sa.Column('performance_tasks_weight', sa.Integer(), nullable=False, server_default='50'),
        sa.Column('quarterly_assessment_weight', sa.Integer(), nullable=False, server_default='20'),
        sa.Column('updated_by', S(), nullable=False),
        sa.Column('updated_at', T(), nullable=False),
        sa.ForeignKeyConstraint(['class_id'], ['classes.id']),
        sa.ForeignKeyConstraint(['subject_id'], ['subjects.id']),
        sa.ForeignKeyConstraint(['updated_by'], ['users.uid']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('class_id', 'subject_id', name='uq_grade_setup_class_subject'),
    )
    op.create_index(op.f('ix_grade_setups_class_id'), 'grade_setups', ['class_id'], unique=False)
    op.create_index(op.f('ix_grade_setups_subject_id'), 'grade_setups', ['subject_id'], unique=False)
    op.create_table(
        'grade_item_components',
        sa.Column('item_type', S(), nullable=False),
        sa.Column('item_id', S(), nullable=False),
        sa.Column('component', S(), nullable=False),
        sa.Column('updated_at', T(), nullable=False),
        sa.PrimaryKeyConstraint('item_type', 'item_id'),
    )


def downgrade() -> None:
    op.drop_table('grade_item_components')
    op.drop_index(op.f('ix_grade_setups_subject_id'), table_name='grade_setups')
    op.drop_index(op.f('ix_grade_setups_class_id'), table_name='grade_setups')
    op.drop_table('grade_setups')
