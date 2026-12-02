from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Sequence

from sqlalchemy import or_, select

from app.core.errors import ConflictError, NotFoundError, PermissionDeniedError
from app.core.permissions import Scopes
from app.domain.catalog.resolve import CatalogIndex
from app.models.catalog import CatalogItem
from app.models.clan_settings import ClanSettings
from app.models.recipe import ProductionRecipe
from app.models.report import REPORT_TRANSITIONS, OrderReport, OrderReportLine, ReportStatus
from app.schemas.report import ReportCreate, ReportLineIn, ReportStatusUpdate, ReportUpdate
from app.services.base import ClanScopedService
from app.services import discord_bot
from app.services.discord_webhook import post_webhook
from app.services.faction_visibility import effective_faction, item_faction_values, visible_item_codes

DOMAIN = "reports"
STATUS_COLORS = {
    ReportStatus.OPEN: 0xA3E635,
    ReportStatus.IN_PROGRESS: 0x60A5FA,
    ReportStatus.DONE: 0x4ADE80,
    ReportStatus.CANCELLED: 0xEF4444,
}


CatalogNames = dict[str, tuple[str, str]]     # код -> (русское, английское)


def line_names(names: CatalogNames, code: str | None) -> dict[str, str | None]:
    """Поля name_ru / name_en строки заказа из словаря ReportService.names_for."""
    ru, en = names.get(code or "", (None, None))
    return {"name_ru": ru, "name_en": en}


def line_icon(icons: dict[str, str | None], code: str | None, name: str) -> str | None:
    """Иконка строки заказа из словаря ReportService.icons_for."""
    return icons.get(code or "") or icons.get(f"name:{name}")


class ReportService(ClanScopedService):
    """Рапорты снабжения клана («Текущие заказы клана»): CRUD, статусы, отправка в Discord."""

    # ---------------- read ------------------------------------------------- #
    async def list_reports(
        self,
        *,
        statuses: Sequence[ReportStatus] | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[Sequence[OrderReport], int]:
        stmt = self._scoped(select(OrderReport), OrderReport)
        faction = await effective_faction(self.session, self.clan_id)
        if faction:
            opposing_codes = select(CatalogItem.code).where(
                CatalogItem.faction.not_in((*item_faction_values(faction), "neutral"))
            )
            # Keep mixed-faction reports private until both factions are enabled. This
            # avoids exposing hidden line names, codes, quantities, and progress together.
            stmt = stmt.where(~OrderReport.lines.any(OrderReportLine.item_code.in_(opposing_codes)))
        if statuses:
            stmt = stmt.where(OrderReport.status.in_([s.value for s in statuses]))
        total = await self._count(stmt)
        rows = (
            await self.session.execute(
                stmt.order_by(OrderReport.created_at.desc())
                .limit(min(limit, 200)).offset(offset)
            )
        ).scalars().all()
        return rows, total

    async def get_report(self, report_id: uuid.UUID, *, for_update: bool = False) -> OrderReport:
        report = await self._get_scoped(
            OrderReport, report_id, not_found_key="report.not_found", domain=DOMAIN,
            for_update=for_update,
        )
        faction = await effective_faction(self.session, self.clan_id)
        if faction:
            codes = {line.item_code for line in report.lines if line.item_code}
            visible_codes = await visible_item_codes(self.session, self.clan_id, codes)
            if codes - visible_codes:
                raise NotFoundError(message_key="report.not_found", domain=DOMAIN)
        return report

    async def names_for(self, reports: Sequence[OrderReport]) -> CatalogNames:
        codes = {line.item_code for r in reports for line in r.lines if line.item_code}
        if not codes:
            return {}
        rows = await self.session.execute(
            select(CatalogItem.code, CatalogItem.name, CatalogItem.english_name)
            .where(CatalogItem.code.in_(codes))
        )
        return {code: (name, en) for code, name, en in rows.all()}

    async def icons_for(self, reports: Sequence[OrderReport]) -> dict[str, str | None]:
        """Иконки строк: по коду каталога, а для строк без кода (постройки, часть рецептов
        Factory) — по названию рецепта. Ключи: код и "name:<название>", см. line_icon."""
        lines = [line for r in reports for line in r.lines]
        codes = {line.item_code for line in lines if line.item_code}
        icons: dict[str, str | None] = {}
        if codes:
            rows = await self.session.execute(
                select(CatalogItem.code, CatalogItem.icon_url).where(CatalogItem.code.in_(codes))
            )
            icons.update({code: url for code, url in rows.all() if url})
        names = {line.name for line in lines if not icons.get(line.item_code or "")}
        if names:
            rows = await self.session.execute(
                select(ProductionRecipe.name, ProductionRecipe.name_en, ProductionRecipe.icon_url)
                .where(
                    ProductionRecipe.icon_url.is_not(None),
                    or_(ProductionRecipe.name.in_(names), ProductionRecipe.name_en.in_(names)),
                )
            )
            for name, name_en, url in rows.all():
                for key in (name, name_en):
                    if key in names:
                        icons.setdefault(f"name:{key}", url)
        return icons

    # ---------------- write ------------------------------------------------ #
    async def _build_lines(self, lines: Sequence[ReportLineIn]) -> list[OrderReportLine]:
        """Строки без кода резолвятся по названию на сервере — веб и десктоп получают
        одинаковую привязку к каталогу (иконки, экспорт кодов)."""
        faction = await effective_faction(self.session, self.clan_id)
        need_resolve = any(line.item_code is None for line in lines)
        all_items = (
            await self.session.execute(select(CatalogItem).where(CatalogItem.is_active.is_(True)))
        ).scalars().all() if need_resolve or faction else []
        visible_items = all_items
        if faction:
            allowed = set(item_faction_values(faction)) | {"neutral"}
            visible_items = [item for item in all_items if item.faction in allowed]
            visible_codes = {item.code for item in visible_items}
            all_index = CatalogIndex.build(all_items) if need_resolve else None
            for line in lines:
                if line.item_code and line.item_code not in visible_codes:
                    raise NotFoundError(message_key="item.unknown_code", domain="catalog", params={"code": line.item_code})
                if need_resolve and not line.item_code:
                    resolved = all_index.resolve(line.name) if all_index else None
                    if resolved and resolved not in visible_codes:
                        raise NotFoundError(message_key="item.unknown_code", domain="catalog", params={"code": resolved})
        index = CatalogIndex.build(visible_items) if need_resolve else None
        out: list[OrderReportLine] = []
        for position, line in enumerate(lines):
            code = line.item_code or (index.resolve(line.name) if index else None)
            out.append(OrderReportLine(
                position=position, name=line.name, item_code=code,
                quantity=line.quantity, unit=line.unit,
            ))
        return out

    async def create_report(self, payload: ReportCreate) -> tuple[OrderReport, str]:
        now = datetime.now(UTC)
        title = payload.title or self.t.t(
            "report.default_title", domain=DOMAIN, date=now.strftime("%d.%m %H:%M")
        )
        report = OrderReport(
            title=title,
            note=payload.note,
            meta=payload.meta.model_dump(exclude_none=True),
            created_by=self.principal.user_id,
            created_by_name=self.principal.display_name,
            lines=await self._build_lines(payload.lines),
        )
        self.session.add(report)
        await self.session.commit()
        report = await self.get_report(report.id)
        return report, self.t.t("report.created", domain=DOMAIN, count=len(report.lines))

    async def update_report(
        self, report_id: uuid.UUID, payload: ReportUpdate
    ) -> tuple[OrderReport, str]:
        report = await self.get_report(report_id, for_update=True)
        fields = payload.model_dump(exclude_unset=True)
        if "title" in fields and payload.title:
            report.title = payload.title
        if "note" in fields:
            report.note = payload.note
        if payload.meta is not None:
            report.meta = payload.meta.model_dump(exclude_none=True)
        if payload.lines is not None:
            report.lines = await self._build_lines(payload.lines)
        await self.session.commit()
        report = await self.get_report(report.id)
        return report, self.t.t("report.updated", domain=DOMAIN, title=report.title)

    async def change_status(
        self, report_id: uuid.UUID, payload: ReportStatusUpdate
    ) -> tuple[OrderReport, str]:
        report = await self.get_report(report_id, for_update=True)
        current = ReportStatus(report.status)
        if payload.status != current and payload.status not in REPORT_TRANSITIONS[current]:
            raise ConflictError(
                message_key="report.bad_transition", domain=DOMAIN,
                params={"from": current.value, "to": payload.status.value},
            )
        report.status = payload.status.value
        await self.session.commit()
        report = await self.get_report(report.id)
        status_label = self.t.t(f"report.status.{report.status}", domain=DOMAIN)
        return report, self.t.t("report.status_changed", domain=DOMAIN,
                                title=report.title, status=status_label)

    async def delete_report(self, report_id: uuid.UUID) -> tuple[str | None, str | None]:
        """Удалить заказ из БД (строки, журнал, лента — каскадом) и убрать его из операций.
        Возвращает (канал, сообщение) поста бота в Discord — его удаляют после ответа."""
        from app.models.operation import ClanOperation

        report = await self.get_report(report_id)
        if report.created_by != self.principal.user_id and not self.principal.can(Scopes.REPORTS_DELETE):
            raise PermissionDeniedError(message_key="report.delete_not_yours", domain=DOMAIN, params={})
        post = (report.discord_channel_id, report.discord_message_id)
        rid = str(report.id)
        for op in (await self.session.execute(self._scoped(select(ClanOperation), ClanOperation))).scalars():
            if rid in (op.report_ids or []):
                op.report_ids = [x for x in op.report_ids if x != rid]
        await self.session.delete(report)
        await self.session.commit()
        return post

    # ---------------- discord ---------------------------------------------- #
    async def send_to_discord(
        self, report_id: uuid.UUID, image: tuple[str, bytes] | None = None
    ) -> tuple[OrderReport, str]:
        report = await self.get_report(report_id)
        settings_row = (
            await self.session.execute(self._scoped(select(ClanSettings), ClanSettings))
        ).scalar_one_or_none()
        webhook = settings_row.discord_webhook_url if settings_row else None
        if not webhook:
            raise ConflictError(
                message_key="report.discord_not_configured", domain=DOMAIN,
                code="discord_not_configured",
            )

        # бот — пост с кнопками «Взять себе» / «Привёз»; нет бота или доступа к каналу — вебхук
        # с тем же компактным эмбедом (без кнопок, с картинкой заказа)
        if not await discord_bot.post_order(self.session, report, self.t, webhook, image):
            embed = discord_bot.order_embed(
                report, self.t,
                await discord_bot.delivered_by_line(self.session, report.id),
                await discord_bot.catalog_names(self.session, report),
            )
            await post_webhook(webhook, embed=embed, image=image)

        report.discord_sent_at = datetime.now(UTC)
        await self.session.commit()
        report = await self.get_report(report.id)
        return report, self.t.t("report.discord_sent", domain=DOMAIN, title=report.title)
