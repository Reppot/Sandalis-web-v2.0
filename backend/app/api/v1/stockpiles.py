from __future__ import annotations

import uuid
from typing import Annotated, Sequence

from sqlalchemy import select
from fastapi import APIRouter, Depends, Query, Response, status

from app.api.deps import (
    ClanSession,
    CurrentPrincipal,
    PermissionChecker,
    domain_translator,
)
from app.core.i18n import Translator
from app.core.permissions import Scopes
from app.models.stockpile import Stockpile, StockpileItem
from app.schemas.common import Page
from app.schemas.stockpile import (
    StockpileContentsReplace,
    StockpileContentsSaved,
    StockpileCreate,
    StockpileCreated,
    StockpileDetailRead,
    StockpileItemPatch,
    StockpileItemRead,
    StockpileItemSaved,
    StockpileItemUpsert,
    StockpileRead,
    StockpileUpdate,
    GameScanImport,
    GameScanImportResult,
)
from app.services.stockpiles import StockpileService

router = APIRouter(prefix="/stockpiles", tags=["stockpiles"])

StockpilesTranslator = Annotated[Translator, Depends(domain_translator("stockpiles"))]


async def get_stockpile_service(
    session: ClanSession,
    principal: CurrentPrincipal,
    translator: StockpilesTranslator,
) -> StockpileService:
    return StockpileService(session, principal, translator)


ServiceDep = Annotated[StockpileService, Depends(get_stockpile_service)]


@router.post(
    "/import-scan",
    response_model=GameScanImportResult,
    summary="Пакетный импорт обработанных именованных складов Foxhole",
    dependencies=[Depends(PermissionChecker([Scopes.STOCKPILES_ITEMS]))],
)
async def import_game_scan(
    payload: GameScanImport,
    service: ServiceDep,
) -> GameScanImportResult:
    created, updated, item_rows = await service.import_game_scan(payload)
    return GameScanImportResult(
        created=created, updated=updated, item_rows=item_rows,
        message=service.t.t("scan.synced", domain="stockpiles", created=created, updated=updated),
    )


def _read(
    stockpile: Stockpile, agg: tuple[int, int] | None = None, *, codes: bool = True
) -> StockpileRead:
    read = StockpileRead.model_validate(stockpile)
    if agg is not None:
        read = read.model_copy(update={"items_count": agg[0], "total_quantity": agg[1]})
    if not codes:
        # пароль склада — только с правом stockpiles:codes
        read = read.model_copy(update={"access_code": None})
    return read


async def _detail(
    service: StockpileService, stockpile: Stockpile, items: Sequence[StockpileItem]
) -> StockpileDetailRead:
    brief = await service.catalog_brief(i.item_code for i in items)
    item_reads = [
        StockpileItemRead.model_validate(i).model_copy(update=dict(
            zip(("name", "name_en", "icon_url"), brief.get(i.item_code, (None, None, None)))
        ))
        for i in items
    ]
    read = StockpileDetailRead.model_validate(stockpile)
    return read.model_copy(update={
        **({} if service.principal.can(Scopes.STOCKPILES_CODES) else {"access_code": None}),
        "items": item_reads,
        "items_count": len(item_reads),
        "total_quantity": sum(i.quantity for i in item_reads),
    })


# ---------------- stockpiles ------------------------------------------------- #
@router.get(
    "",
    response_model=Page[StockpileRead],
    summary="Склады текущего клана",
    dependencies=[Depends(PermissionChecker([Scopes.STOCKPILES_READ]))],
)
async def list_stockpiles(
    service: ServiceDep,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> Page[StockpileRead]:
    rows, total, aggs = await service.list_stockpiles(limit=limit, offset=offset)
    return Page[StockpileRead](
        items=[_read(r, aggs.get(r.id), codes=service.principal.can(Scopes.STOCKPILES_CODES)) for r in rows],
        total=total, limit=limit, offset=offset,
    )


@router.post(
    "",
    response_model=StockpileCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Создать склад",
    dependencies=[Depends(PermissionChecker([Scopes.STOCKPILES_CREATE]))],
)
async def create_stockpile(payload: StockpileCreate, service: ServiceDep) -> StockpileCreated:
    stockpile, message = await service.create_stockpile(payload)
    return StockpileCreated(stockpile=_read(stockpile, codes=service.principal.can(Scopes.STOCKPILES_CODES)), message=message)


@router.get(
    "/contents",
    response_model=dict[str, list[StockpileItemRead]],
    summary="Содержимое нескольких складов одним запросом (раскрытые карточки «Складов»)",
    dependencies=[Depends(PermissionChecker([Scopes.STOCKPILES_READ]))],
)
async def stockpile_contents(
    service: ServiceDep, ids: Annotated[str, Query(max_length=8000, description="id складов через запятую")]
) -> dict[str, list[StockpileItemRead]]:
    wanted = []
    for raw in ids.split(","):
        try:
            wanted.append(uuid.UUID(raw.strip()))
        except ValueError:
            continue
    if not wanted:
        return {}
    items = (await service.session.execute(
        service._scoped(select(StockpileItem), StockpileItem)
        .where(StockpileItem.stockpile_id.in_(wanted[:200]))
        .order_by(StockpileItem.item_code)
    )).scalars().all()
    items = await service.visible_items(items)
    brief = await service.catalog_brief(i.item_code for i in items)
    out: dict[str, list[StockpileItemRead]] = {str(w): [] for w in wanted[:200]}
    for i in items:
        out[str(i.stockpile_id)].append(StockpileItemRead.model_validate(i).model_copy(update=dict(
            zip(("name", "name_en", "icon_url"), brief.get(i.item_code, (None, None, None)))
        )))
    return out


@router.get(
    "/{stockpile_id}",
    response_model=StockpileDetailRead,
    summary="Склад с позициями",
    dependencies=[Depends(PermissionChecker([Scopes.STOCKPILES_READ]))],
)
async def get_stockpile(stockpile_id: uuid.UUID, service: ServiceDep) -> StockpileDetailRead:
    stockpile, items = await service.get_detail(stockpile_id)
    return await _detail(service, stockpile, items)


@router.patch(
    "/{stockpile_id}",
    response_model=StockpileCreated,
    dependencies=[Depends(PermissionChecker([Scopes.STOCKPILES_EDIT]))],
)
async def update_stockpile(
    stockpile_id: uuid.UUID, payload: StockpileUpdate, service: ServiceDep
) -> StockpileCreated:
    stockpile, message = await service.update_stockpile(stockpile_id, payload)
    return StockpileCreated(stockpile=_read(stockpile, codes=service.principal.can(Scopes.STOCKPILES_CODES)), message=message)


@router.delete(
    "/{stockpile_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(PermissionChecker([Scopes.STOCKPILES_DELETE]))],
)
async def delete_stockpile(stockpile_id: uuid.UUID, service: ServiceDep) -> Response:
    await service.delete_stockpile(stockpile_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------- stockpile items -------------------------------------------- #
@router.put(
    "/{stockpile_id}/items",
    response_model=StockpileContentsSaved,
    summary="Заменить содержимое склада выгрузкой сканера (монитор склада)",
    dependencies=[Depends(PermissionChecker([Scopes.STOCKPILES_ITEMS]))],
)
async def replace_contents(
    stockpile_id: uuid.UUID, payload: StockpileContentsReplace, service: ServiceDep
) -> StockpileContentsSaved:
    stockpile, items, message = await service.replace_contents(stockpile_id, payload)
    return StockpileContentsSaved(
        stockpile=await _detail(service, stockpile, items), message=message
    )


@router.post(
    "/{stockpile_id}/items",
    response_model=StockpileItemSaved,
    status_code=status.HTTP_201_CREATED,
    summary="Идемпотентный upsert позиции склада",
    dependencies=[Depends(PermissionChecker([Scopes.STOCKPILES_ITEMS]))],
)
async def upsert_item(
    stockpile_id: uuid.UUID, payload: StockpileItemUpsert, service: ServiceDep
) -> StockpileItemSaved:
    row, message = await service.upsert_item(stockpile_id, payload)
    return StockpileItemSaved(item=StockpileItemRead.model_validate(row), message=message)


@router.patch(
    "/{stockpile_id}/items/{item_code}",
    response_model=StockpileItemSaved,
    dependencies=[Depends(PermissionChecker([Scopes.STOCKPILES_ITEMS]))],
)
async def patch_item(
    stockpile_id: uuid.UUID, item_code: str, payload: StockpileItemPatch, service: ServiceDep
) -> StockpileItemSaved:
    row, message = await service.patch_item(stockpile_id, item_code, payload)
    return StockpileItemSaved(item=StockpileItemRead.model_validate(row), message=message)


@router.delete(
    "/{stockpile_id}/items/{item_code}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(PermissionChecker([Scopes.STOCKPILES_ITEMS]))],
)
async def delete_item(stockpile_id: uuid.UUID, item_code: str, service: ServiceDep) -> Response:
    await service.delete_item(stockpile_id, item_code)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
