"""Add shared counters for API rate limits."""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0046_api_rate_limit_buckets"
down_revision = "0045_desktop_light_handoffs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "api_rate_limit_buckets",
        sa.Column("bucket_id", sa.String(length=64), nullable=False),
        sa.Column("hits", sa.Integer(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("bucket_id", name=op.f("pk_api_rate_limit_buckets")),
    )
    op.create_index(
        "ix_api_rate_limit_buckets_expires_at",
        "api_rate_limit_buckets",
        ["expires_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_api_rate_limit_buckets_expires_at", table_name="api_rate_limit_buckets")
    op.drop_table("api_rate_limit_buckets")
