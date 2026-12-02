"""Add clan faction and allow duplicate stockpile display names."""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0046_clan_faction_stockpile_names"
down_revision = "0045_desktop_light_handoffs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("clans", sa.Column("faction", sa.String(length=16), nullable=True))
    op.create_check_constraint(
        "ck_clans_faction", "clans",
        "faction IS NULL OR faction IN ('wardens', 'colonials')",
    )
    op.drop_constraint("uq_stockpiles_clan_id_name", "stockpiles", type_="unique")


def downgrade() -> None:
    # This can fail if duplicate names were added after upgrading; no rows are deleted.
    op.create_unique_constraint(
        "uq_stockpiles_clan_id_name", "stockpiles", ["clan_id", "name"]
    )
    op.drop_constraint("ck_clans_faction", "clans", type_="check")
    op.drop_column("clans", "faction")
