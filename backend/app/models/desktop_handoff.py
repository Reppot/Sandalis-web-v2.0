from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class DesktopAuthHandoff(Base):
    """Short-lived, single-use PKCE grant from the browser to Chronum Light."""

    __tablename__ = "desktop_auth_handoffs"
    __table_args__ = (Index("ix_desktop_auth_handoffs_expires_at", "expires_at"),)

    code_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(64), nullable=False)
    clan_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("clans.id", ondelete="CASCADE"), nullable=False
    )
    pkce_challenge: Mapped[str] = mapped_column(String(43), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
