from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class ConsumedDiscordOAuthState(Base):
    """One-way identifiers of consumed states, kept until the state expires."""

    __tablename__ = "consumed_discord_oauth_states"
    __table_args__ = (Index("ix_consumed_discord_oauth_states_expires_at", "expires_at"),)

    nonce_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
