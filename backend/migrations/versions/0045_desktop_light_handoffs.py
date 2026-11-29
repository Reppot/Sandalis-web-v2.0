"""Add one-time PKCE handoffs for Chronum Light."""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0045_desktop_light_handoffs"
down_revision = "0044_game_stockpile_identity"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "desktop_auth_handoffs",
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.String(length=64), nullable=False),
        sa.Column("clan_id", sa.String(length=64), nullable=False),
        sa.Column("pkce_challenge", sa.String(length=43), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["clan_id"], ["clans.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("code_hash", name=op.f("pk_desktop_auth_handoffs")),
    )
    op.create_index(
        "ix_desktop_auth_handoffs_expires_at",
        "desktop_auth_handoffs",
        ["expires_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_desktop_auth_handoffs_expires_at", table_name="desktop_auth_handoffs")
    op.drop_table("desktop_auth_handoffs")
