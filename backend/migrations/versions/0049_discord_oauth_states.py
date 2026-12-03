"""Track consumed Discord OAuth states until their expiration."""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0049_discord_oauth_states"
down_revision = "0048_revoked_sessions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "consumed_discord_oauth_states",
        sa.Column("nonce_hash", sa.String(length=64), primary_key=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_consumed_discord_oauth_states_expires_at",
        "consumed_discord_oauth_states",
        ["expires_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_consumed_discord_oauth_states_expires_at", table_name="consumed_discord_oauth_states")
    op.drop_table("consumed_discord_oauth_states")
