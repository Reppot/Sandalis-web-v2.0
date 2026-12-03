"use client";

import * as React from "react";
import { FILTER_ICON, MAP_KINDS, planningApi, regionsIn, type MapKind, type MapRegion, type WorldMap } from "@/features/planning/model/map";
import { keepStaleOverviewItems, selectedKeysForRegions } from "@/features/planning/model/regionSelection";
import { DEFAULTS, STRUCTURES_URL, loadDefaults, loadPlan, loadSnapshots, newId, parsePlanFile, saveDefaults, savePlan, saveSnapshots, type Defaults, type Rect, type Shape, type Snapshot, type StructureCatalog, type StructureDef, type Tool } from "@/features/planning/model/plan";
import { DEFAULT_SHORTCUTS, PlanHistory, actionForShortcut, isTextEntryTarget, parseShortcutMap, rememberShapeDefaults, type ShortcutAction, type ShortcutMap } from "@/features/planning/model/toolInteractions";
import { SnapshotViewer } from "@/features/planning/ui/SnapshotViewer";
import { useClanPlan } from "@/features/planning/model/clanPlan";
import { OperationDialog } from "@/features/operations/ui/OperationDialog";
import { toOperationSnapshot } from "@/features/operations/model/operations";
import { Scopes } from "@/entities/session";
import { MapCanvas, type MapCanvasControls } from "@/features/planning/ui/MapCanvas";
import { RegionSearch } from "@/features/planning/ui/RegionSearch";
import { ShortcutSettingsDialog, ToolRail, ToolsPanel } from "@/features/planning/ui/ToolsPanel";
import { useSession } from "@/features/cabinet";
import { reportApi, type Report } from "@/entities/report";
import { EmptyState, Icon, Loading, assetUrl, cn, errorText, formatDateTime, readStorage, useNotify, useT, writeStorage, type MessageKey } from "@/shared";

const FILTERS_KEY = "sindaris-planning-hidden";
const SIDE_KEY = "sindaris-planning-side";
const MODE_KEY = "sindaris-planning-mode";
const SHORTCUTS_KEY = "sindaris-planning-shortcuts:v1";
const FILTER_PRESETS: Record<string, MapKind[]> = {
  all: [...MAP_KINDS],
  bases: ["town_hall", "relic"],
  logistics: ["storage", "seaport", "runway"],
  defense: ["town_hall", "coastal_gun", "relic"],
};
type PlanMode = "mine" | "clan";

/**
 * «Планирование»: карта текущей войны (гексы War API) с ключевыми постройками — ратуши,
 * реликвии, склады, порты, береговые орудия, аэродромы; каждый вид скрывается фильтром.
 * Слева на карте — панель инструментов с клавишами, справа — настройки, объекты и слои.
 * План — свой (в этом браузере) или общий план клана, который офицеры редактируют вместе.
 * Между войнами (сопротивление) — карта без построек War API; свои планы и инструменты доступны.
 */
export const PlanningWorkspace: React.FC = () => {
  const t = useT();
  const notify = useNotify();
  const { session, can } = useSession();
  const storageScope = session?.subjectType === "user" ? `user:${session.userId}:${session.clanId}` : "guest";
  const [data, setData] = React.useState<WorldMap | null>(null);
  const [mapRefresh, setMapRefresh] = React.useState(0);
  const [mapRetryAfter, setMapRetryAfter] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [hidden, setHidden] = React.useState<Set<MapKind>>(new Set());
  const [selectedSlugs, setSelectedSlugs] = React.useState<Set<string>>(() => new Set());
  const selectionSignature = selectedKeysForRegions(data?.regions ?? [], selectedSlugs).join("|");
  const regionSelection = React.useMemo(() => new Set(selectionSignature ? selectionSignature.split("|") : []), [selectionSignature]);
  const [focusRegion, setFocusRegion] = React.useState<{ key: string; request: number } | null>(null);
  const [detailsLoading, setDetailsLoading] = React.useState(false);
  const [showFrontline, setShowFrontline] = React.useState(false);
  const [frontlinePoints, setFrontlinePoints] = React.useState<Awaited<ReturnType<typeof planningApi.frontline>>["points"] | null>(null);
  const [frontlineInfo, setFrontlineInfo] = React.useState<Awaited<ReturnType<typeof planningApi.frontline>> | null>(null);
  const [frontlineLoading, setFrontlineLoading] = React.useState(false);
  const [selectingRegions, setSelectingRegions] = React.useState(false);
  const [side, setSide] = React.useState(false);
  const [tool, setTool] = React.useState<Tool>("select");
  const [cancelSignal, setCancelSignal] = React.useState(0);
  const [shortcuts, setShortcuts] = React.useState<ShortcutMap>(DEFAULT_SHORTCUTS);
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false);
  const mapControls = React.useRef<MapCanvasControls | null>(null);
  const history = React.useRef(new PlanHistory<Shape[]>());
  const planRef = React.useRef<Shape[]>([]);
  const [personalPlan, setPersonalPlan] = React.useState<{ scope: string; shapes: Shape[] }>({ scope: "", shapes: [] });
  const shapes = personalPlan.scope === storageScope ? personalPlan.shapes : [];
  const [selected, setSelected] = React.useState<string | null>(null);
  const [defaults, setDefaults] = React.useState<Defaults>(DEFAULTS);
  const [catalog, setCatalog] = React.useState<StructureCatalog | null>(null);
  const [snapshotState, setSnapshotState] = React.useState<{ scope: string; items: Snapshot[] }>({ scope: "", items: [] });
  const snapshots = snapshotState.scope === storageScope ? snapshotState.items : [];
  const [viewing, setViewing] = React.useState<Snapshot | null>(null);
  // «Перенести в операции»: снимок уходит в календарь операций клана
  // переносятся все снимки сессии планирования — в одну операцию
  const [moving, setMoving] = React.useState(false);
  React.useEffect(() => setSnapshotState({ scope: storageScope, items: loadSnapshots(storageScope) }), [storageScope]);
  const changeSnapshots = React.useCallback((fn: (prev: Snapshot[]) => Snapshot[]) => {
    setSnapshotState((current) => {
      const prev = current.scope === storageScope ? current.items : [];
      const next = fn(prev);
      saveSnapshots(next, storageScope);
      return { scope: storageScope, items: next };
    });
  }, [storageScope]);
  // активные заказы клана — для меток на карте; у гостя заказов нет
  const member = Boolean(session) && session?.subjectType !== "guest";
  const canMove = member && can(Scopes.OPERATIONS_CREATE);
  const canClan = member && can(Scopes.OPERATIONS_READ);
  const [mode, setMode] = React.useState<PlanMode>("mine");
  React.useEffect(() => setMode(readStorage<PlanMode>(MODE_KEY, "mine")), []);
  const clanMode = canClan && mode === "clan";
  const clan = useClanPlan(clanMode, (err) => notify({ title: t("planning.clanPlan"), message: errorText(err, t("planning.clanSaveFailed")), tone: "danger" }));
  const [orders, setOrders] = React.useState<Report[] | null>(null);
  React.useEffect(() => {
    if (!member) return setOrders([]);
    reportApi.list(["open", "in_progress"]).then(setOrders).catch(() => setOrders([]));
  }, [member]);

  React.useEffect(() => {
    setHidden(new Set(readStorage<MapKind[]>(FILTERS_KEY, []).filter((k) => MAP_KINDS.includes(k))));
    setSide(readStorage<boolean>(SIDE_KEY, !window.matchMedia("(max-width: 1023px)").matches));
    setDefaults(loadDefaults());
    setShortcuts(parseShortcutMap(readStorage<unknown>(SHORTCUTS_KEY, null)));
  }, []);
  const changeShortcuts = React.useCallback((next: ShortcutMap) => {
    setShortcuts(next);
    writeStorage(SHORTCUTS_KEY, next);
  }, []);
  React.useEffect(() => setPersonalPlan({ scope: storageScope, shapes: loadPlan(storageScope) }), [storageScope]);
  React.useEffect(() => {
    planningApi.overview().then(setData).catch((err) => setError(errorText(err, t("planning.loadFailed"))));
  }, [t]);
  React.useEffect(() => {
    setShowFrontline(false);
    setFrontlinePoints(null);
    setFrontlineInfo(null);
  }, [data?.war_number, data?.phase]);
  React.useEffect(() => {
    if (!data) return;
    const refreshFrontline = showFrontline && frontlineInfo !== null && data.phase === "conquest";
    let cancelled = false;
    const retryTimes = [
      Date.parse(data.next_update_at),
      ...(refreshFrontline && frontlineInfo?.next_update_at ? [Date.parse(frontlineInfo.next_update_at)] : []),
    ].filter(Number.isFinite);
    const retryAt = retryTimes.length ? Math.min(...retryTimes) : Date.now() + 600_000;
    const delay = Math.max(60_000, Math.min(3_600_000, retryAt - Date.now()), mapRetryAfter - Date.now());
    const timer = window.setTimeout(() => {
      Promise.all([planningApi.overview(), refreshFrontline ? planningApi.frontline() : Promise.resolve(null)]).then(([overview, frontline]) => {
        if (!cancelled) {
          setData((current) => keepStaleOverviewItems(current, overview));
          if (frontline) {
            setFrontlineInfo(frontline);
            setFrontlinePoints(frontline.points);
          }
          setMapRetryAfter(0);
        }
      }).catch(() => {
        if (!cancelled) setMapRetryAfter(Date.now() + 600_000);
      }).finally(() => {
        if (!cancelled) setMapRefresh((value) => value + 1);
      });
    }, delay);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [data?.availability, data?.next_update_at, data?.phase, frontlineInfo, showFrontline, mapRefresh, mapRetryAfter]);
  const toggleRegion = (key: string) => {
    const region = data?.regions.find((item) => item.key === key);
    if (!region) return;
    setSelectedSlugs((prev) => {
      const next = new Set(prev);
      next.has(region.slug) ? next.delete(region.slug) : next.add(region.slug);
      return next;
    });
  };
  const navigateToRegion = (region: MapRegion) => {
    if (regionSelection.size > 0 && !regionSelection.has(region.key)) setSelectingRegions(true);
    setFocusRegion((prev) => ({ key: region.key, request: (prev?.request ?? 0) + 1 }));
  };
  const toggleFrontline = async () => {
    if (showFrontline) {
      setShowFrontline(false);
      return;
    }
    setShowFrontline(true);
    if (frontlinePoints !== null || frontlineLoading) return;
    setFrontlineLoading(true);
    try {
      const result = await planningApi.frontline();
      setFrontlineInfo(result);
      setFrontlinePoints(result.points);
    } catch (err) {
      setShowFrontline(false);
      notify({ title: t("planning.frontline"), message: errorText(err, t("planning.loadFailed")), tone: "danger" });
    } finally {
      setFrontlineLoading(false);
    }
  };
  const selectedKeys = React.useMemo(() => [...regionSelection].sort(), [regionSelection]);
  React.useEffect(() => {
    if (!data) return;
    if (selectedKeys.length === 0) {
      setDetailsLoading(false);
      setData((current) => current ? { ...current, regions: current.regions.map((region) => ({ ...region, items: [] })) } : current);
      return;
    }
    let cancelled = false;
    setDetailsLoading(selectedKeys.length > 0);
    const timer = window.setTimeout(() => {
      planningApi.regions(selectedKeys).then((details) => {
        if (cancelled) return;
        const byKey = new Map(details.regions.map((region) => [region.key, region.items]));
        setData((current) => current ? {
          ...current,
          war_number: details.war_number,
          phase: details.phase,
          availability: details.availability,
          winner: details.winner,
          updated_at: details.updated_at,
          next_update_at: details.next_update_at,
          source: details.source,
          regions: current.regions.map((region) => ({ ...region, items: byKey.get(region.key) ?? [] })),
        } : current);
      }).catch((err) => {
        if (!cancelled) notify({ title: t("planning.regions", { n: selectedKeys.length }), message: errorText(err, t("planning.loadFailed")), tone: "danger" });
      }).finally(() => {
        if (!cancelled) setDetailsLoading(false);
      });
    }, 180);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [data?.war_number, data?.availability, mapRefresh, regionSelection, selectedKeys, t, notify]);
  // каталог построек нужен и панели, и подписям на карте
  React.useEffect(() => {
    fetch(assetUrl(STRUCTURES_URL) ?? STRUCTURES_URL).then((r) => (r.ok ? r.json() : null)).then(setCatalog).catch(() => setCatalog(null));
  }, []);
  const structures = React.useMemo(() => new Map<string, StructureDef>((catalog?.items ?? []).map((i) => [i.id, i])), [catalog]);

  const commitMine = React.useCallback((fn: (prev: Shape[]) => Shape[]) => {
    setPersonalPlan((current) => {
      if (current.scope !== storageScope) return current;
      const prev = current.shapes;
      const next = fn(prev);
      savePlan(next, storageScope);
      return { scope: storageScope, shapes: next };
    });
  }, [storageScope]);
  // план клана без права правки — только смотреть
  const locked = (clanMode && !clan.canEdit) || (!clanMode && personalPlan.scope !== storageScope);
  const plan = clanMode ? clan.shapes : shapes;
  planRef.current = plan;
  const commitRaw = React.useMemo(() => (clanMode ? (locked ? () => undefined : clan.commit) : commitMine), [clanMode, locked, clan.commit, commitMine]);
  const commit = React.useCallback((fn: (prev: Shape[]) => Shape[]) => {
    const before = planRef.current;
    const after = fn(before);
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    const beforeById = new Map(before.map((shape) => [shape.id, shape]));
    const afterById = new Map(after.map((shape) => [shape.id, shape]));
    const changedIds = [...new Set([...beforeById.keys(), ...afterById.keys()])].filter((id) => JSON.stringify(beforeById.get(id)) !== JSON.stringify(afterById.get(id)));
    const group = before.length === after.length && changedIds.length === 1 ? `shape:${changedIds[0]}` : null;
    history.current.record(before, after, group);
    planRef.current = after;
    commitRaw(fn);
  }, [commitRaw]);
  const applyHistory = React.useCallback((direction: "undo" | "redo") => {
    if (locked) return;
    const current = planRef.current;
    const next = direction === "undo" ? history.current.undo(current) : history.current.redo(current);
    if (!next) return;
    planRef.current = next;
    commitRaw(() => next);
    setSelected((id) => id && next.some((shape) => shape.id === id) ? id : null);
  }, [locked, commitRaw]);
  const undo = React.useCallback(() => applyHistory("undo"), [applyHistory]);
  const redo = React.useCallback(() => applyHistory("redo"), [applyHistory]);
  const canUndo = history.current.canUndo && !locked;
  const canRedo = history.current.canRedo && !locked;
  React.useEffect(() => { history.current.clear(); }, [storageScope, clanMode]);
  const switchMode = React.useCallback((next: PlanMode) => {
    setMode(next);
    writeStorage(MODE_KEY, next);
    setSelected(null);
    setTool("select");
    history.current.clear();
  }, []);
  const pickTool = React.useCallback((next: Tool) => {
    setTool(next);
    setSelected(null);
    setSide(true);
    writeStorage(SIDE_KEY, true);
  }, []);
  const changeDefaults = React.useCallback((d: Defaults) => {
    setDefaults(d);
    saveDefaults(d);
  }, []);
  const exportPlan = () => {
    const content = JSON.stringify({ format: "sandalis-plan", version: 1, exportedAt: new Date().toISOString(), shapes: plan }, null, 2);
    const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `sandalis-plan-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify({ title: t("planning.tools"), message: t("planning.planExported"), tone: "success" });
  };
  const importPlan = (file: File) => {
    if (locked) return;
    if (file.size > 2_000_000) {
      notify({ title: t("planning.tools"), message: t("planning.planImportFailed"), tone: "danger" });
      return;
    }
    void file.text().then((content) => {
      const imported = parsePlanFile(content);
      if (plan.length + imported.length > 2000) {
        notify({ title: t("planning.tools"), message: t("planning.planImportLimit"), tone: "warning" });
        return;
      }
      commit((current) => [...current, ...imported]);
      notify({ title: t("planning.tools"), message: t("planning.planImported", { n: imported.length }), tone: "success" });
    }).catch(() => notify({ title: t("planning.tools"), message: t("planning.planImportFailed"), tone: "danger" }));
  };
  const editor = React.useMemo(
    () => ({
      tool: locked ? ("select" as Tool) : tool,
      shapes: plan,
      selected,
      defaults,
      structures,
      orders: orders ?? [],
      onSelect: setSelected,
      onAdd: (s: Shape) => {
        const shape = s.kind === "point" ? {
          ...s,
          createdBy: session?.subjectType === "guest" ? t("role.guest") : session?.displayName ?? session?.userId ?? t("role.guest"),
          expiresAt: defaults.pointExpiryHours > 0 ? new Date(Date.now() + defaults.pointExpiryHours * 60 * 60 * 1000).toISOString() : null,
        } : s;
        commit((prev) => [...prev, shape]);
        // стрелки и линии после рисования сразу выбраны — угол и размер правятся в панели
        if (shape.kind !== "structure") setSelected(shape.id);
      },
      onUpdate: (s: Shape) => {
        const before = plan.find((item) => item.id === s.id);
        if (before) {
          const nextDefaults = rememberShapeDefaults(defaults, before, s);
          if (nextDefaults !== defaults) changeDefaults(nextDefaults);
        }
        commit((prev) => prev.map((x) => (x.id === s.id ? s : x)));
      },
      onDelete: (id: string) => {
        commit((prev) => prev.filter((x) => x.id !== id));
        setSelected((cur) => (cur === id ? null : cur));
      },
      // снимок: кусок карты (гексы, постройки войны) и копия плана — дальше они не меняются
      onFrame: (rect: Rect) => {
        if (!data) return;
        const snap: Snapshot = {
          id: newId(),
          name: t("planning.snapshotName", { n: snapshots.length + 1 }),
          rect,
          created: new Date().toISOString(),
          war: data.war_number,
          phase: data.phase,
          regions: regionsIn(data.regions, rect),
          frontline: showFrontline && data.phase === "conquest" && frontlineInfo?.war_number === data.war_number ? frontlinePoints ?? [] : [],
          shapes: structuredClone(plan),
        };
        changeSnapshots((prev) => [snap, ...prev]);
        setTool("select");
        setViewing(snap);
      },
    }),
    [tool, locked, plan, selected, defaults, structures, orders, commit, changeDefaults, data, snapshots.length, changeSnapshots, session, t],
  );

  // Горячие клавиши приложения не перехватывают ввод в полях и редакторах текста.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shortcutsOpen) return;
      if (viewing) {
        if (e.key === "Escape") setViewing(null);
        return;
      }
      if (moving) return;
      if (e.defaultPrevented || isTextEntryTarget(e.target as HTMLElement | null)) return;
      let action: ShortcutAction | null = actionForShortcut(e, shortcuts);
      if (!action && e.key === "Backspace") action = "object.delete";
      if (!action || action === "map.pan") return;

      if (action.startsWith("tool.") && action !== "tool.cancel") {
        const nextTool = action.slice(5) as Tool;
        if (!locked || nextTool === "select") pickTool(nextTool);
        e.preventDefault();
      } else if (action === "tool.cancel") {
        setSelected(null);
        setTool("select");
        setCancelSignal((value) => value + 1);
        e.preventDefault();
      } else if (action === "object.delete") {
        if (selected && !locked) editor.onDelete(selected);
        e.preventDefault();
      } else if (action === "history.undo") {
        undo();
        e.preventDefault();
      } else if (action === "history.redo") {
        redo();
        e.preventDefault();
      } else if (action === "faction.wardens" || action === "faction.colonials") {
        if (tool === "structure" && !locked) changeDefaults({ ...defaults, team: action === "faction.wardens" ? "wardens" : "colonials" });
        e.preventDefault();
      } else if (action === "map.zoomIn" || action === "map.zoomOut" || action === "map.fit") {
        const controls = mapControls.current;
        if (controls) {
          if (action === "map.zoomIn") controls.zoomIn();
          else if (action === "map.zoomOut") controls.zoomOut();
          else controls.fit();
          e.preventDefault();
        }
      } else if (action === "help.shortcuts") {
        setShortcutsOpen(true);
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcuts, selected, locked, editor, tool, defaults, undo, redo, pickTool, changeDefaults, shortcutsOpen, viewing, moving]);

  const toggle = (kind: MapKind) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      writeStorage(FILTERS_KEY, [...next]);
      return next;
    });
  const setAll = (hide: boolean) => {
    const next = new Set<MapKind>(hide ? MAP_KINDS : []);
    writeStorage(FILTERS_KEY, [...next]);
    setHidden(next);
  };
  const applyFilterPreset = (preset: keyof typeof FILTER_PRESETS) => {
    const visible = new Set(FILTER_PRESETS[preset]);
    const next = new Set<MapKind>(MAP_KINDS.filter((kind) => !visible.has(kind)));
    writeStorage(FILTERS_KEY, [...next]);
    setHidden(next);
  };
  const toggleSide = React.useCallback(() =>
    setSide((open) => {
      writeStorage(SIDE_KEY, !open);
      return !open;
    }), []);
  const counts = React.useMemo(() => {
    const c = Object.fromEntries(MAP_KINDS.map((k) => [k, 0])) as Record<MapKind, number>;
    for (const r of data?.regions ?? []) for (const it of r.items) c[it.kind] += 1;
    return c;
  }, [data]);
  const resistance = data?.phase === "resistance";
  const mapOffline = data?.availability === "offline";
  const frontlineVisible = Boolean(data && data.phase === "conquest" && showFrontline && frontlineInfo?.war_number === data.war_number);
  const mapStale = data?.availability === "stale" || Boolean(
    data && data.phase === "conquest" && showFrontline && frontlineInfo &&
    (frontlineInfo.war_number !== data.war_number || frontlineInfo.availability !== "live")
  );
  const updatedAt = data && frontlineVisible && frontlineInfo?.updated_at && Date.parse(frontlineInfo.updated_at) < Date.parse(data.updated_at)
    ? frontlineInfo.updated_at : data?.updated_at;
  const selectedShape = locked ? null : plan.find((s) => s.id === selected) ?? null;

  // карта занимает всё место до низа окна (на телефоне — до нижней панели навигации)
  const page = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const fitHeight = () => {
      const el = page.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      const bar = document.querySelector<HTMLElement>(".tabbar");
      // панель навигации на телефоне fixed — у неё нет offsetParent, смотрим display
      const bottom = bar && getComputedStyle(bar).display !== "none" ? bar.getBoundingClientRect().height : 0;
      el.style.height = `${Math.max(352, window.innerHeight - top - bottom - 12)}px`;
    };
    fitHeight();
    window.addEventListener("resize", fitHeight);
    return () => window.removeEventListener("resize", fitHeight);
  }, [resistance]);

  return (
    <div ref={page} className="planning-page tab-fade">
      {resistance ? (
        <div className="planning-alert" role="alert">
          <Icon name="warning" size={18} />
          <div className="min-w-0">
            <div className="font-semibold text-fg">{t("planning.resistanceTitle")}</div>
            <div className="mt-0.5 text-sm text-fg-2 max-sm:line-clamp-2">
              {t("planning.resistanceText", {
                war: data?.war_number ?? "—",
                winner: data?.winner ? t(data.winner === "wardens" ? "world.wardens" : "world.colonials") : "—",
              })}
            </div>
          </div>
        </div>
      ) : null}

      {data && (mapOffline || mapStale) ? (
        <div className={cn("planning-alert", mapOffline && "is-offline")} role={mapOffline ? "alert" : "status"}>
          <Icon name={mapOffline ? "warning" : "refresh"} size={18} />
          <div className="min-w-0">
            <div className="font-semibold text-fg">{t(mapOffline ? "planning.mapOfflineTitle" : "planning.mapStaleTitle")}</div>
            <div className="mt-0.5 text-sm text-fg-2">{t(mapOffline ? "planning.mapOfflineText" : "planning.mapStaleText")}</div>
          </div>
        </div>
      ) : null}

      {data ? (
        <div data-guide="planning-region-actions" className={cn("planning-region-toolbar", selectingRegions && "is-selecting")} aria-label={t("planning.regions", { n: regionSelection.size })}>
          <RegionSearch regions={data.regions} onNavigate={navigateToRegion} />
          <button data-guide="planning-regions" type="button" className={cn("btn planning-side-btn", selectingRegions && "is-active")} onClick={() => setSelectingRegions((v) => !v)} aria-pressed={selectingRegions}>
            <Icon name="map" size={15} /> {t("planning.regions", { n: regionSelection.size })}
          </button>
          {selectingRegions ? (
            <>
              <span>{t("planning.regionsHint")}</span>
              <button type="button" onClick={() => setSelectedSlugs(new Set(data.regions.map((r) => r.slug)))}>{t("planning.regionsAll")}</button>
              <button type="button" onClick={() => setSelectedSlugs(new Set())}>{t("planning.regionsNone")}</button>
              <button type="button" onClick={() => setSelectingRegions(false)}>{t("planning.regionsDone")}</button>
            </>
          ) : null}
        </div>
      ) : null}

      <div className={cn("planning", side && "has-side")}>
        <div data-guide="planning-map" className={cn("planning-map panel", side && "has-side", selectingRegions && "is-selecting-regions")}>
          {error ? (
            <EmptyState icon="map" title={t("planning.loadFailed")} hint={error} />
          ) : !data ? (
            <Loading label={t("planning.loading")} />
          ) : (
            <MapCanvas data={data} hidden={hidden} editor={editor} selectedRegions={regionSelection} onToggleRegion={toggleRegion} selectingRegions={selectingRegions} focusRegion={focusRegion} frontlinePoints={frontlineVisible ? frontlinePoints : null} controlsRef={mapControls} sideOpen={side} cancelSignal={cancelSignal} shortcuts={shortcuts} readOnly={locked} />
          )}

          <div className="planning-overlay is-left">
            <ToolRail tool={tool} onTool={pickTool} shortcuts={shortcuts} locked={locked} onOpenShortcuts={() => setShortcutsOpen(true)} />
          </div>
          <div className="planning-overlay is-right">
            {!resistance && !mapOffline ? <button data-guide="planning-frontline-toggle" type="button" className={cn("btn planning-side-btn", showFrontline && "is-active")} onClick={() => void toggleFrontline()} aria-pressed={showFrontline} disabled={frontlineLoading} title={t("planning.frontline")}>
              <Icon name="map" size={15} /><span>{frontlineLoading ? t("planning.frontlineLoading") : t("planning.frontlineToggle")}</span>
            </button> : null}
            <button data-guide="planning-tools-toggle" type="button" className={cn("btn planning-side-btn", side && "is-active")} onClick={toggleSide} aria-expanded={side} aria-controls={side ? "planning-side" : undefined}>
              <Icon name="grid" size={16} />
              <span className="max-sm:sr-only">{t("planning.tools")}</span>
            </button>
          </div>
          {side ? (
            <aside id="planning-side" data-guide="planning-tools-panel" className="planning-side panel" aria-label={t("planning.tools")}>
              <div className="planning-side-head">
                <h2 className="section-title">{t("planning.tools")}</h2>
                <button type="button" className="icon-btn" onClick={toggleSide} aria-label={t("planning.toolsClose")} title={t("planning.toolsClose")}>
                  <Icon name="close" size={16} />
                </button>
              </div>
              {data && !resistance ? (
                <section className="planning-layers">
                  <FilterPanel counts={counts} hidden={hidden} onToggle={toggle} onAll={setAll} onPreset={applyFilterPreset} collapseOnConfirm={!selectingRegions && regionSelection.size > 0} />
                </section>
              ) : null}
              {canClan ? (
                <div className="mb-3 flex flex-col gap-2">
                  <div className="segmented self-start" role="group" aria-label={t("planning.planMode")}>
                    <button type="button" className={cn("segmented-item", !clanMode && "is-active")} onClick={() => switchMode("mine")}>{t("planning.myPlan")}</button>
                    <button type="button" className={cn("segmented-item", clanMode && "is-active")} onClick={() => switchMode("clan")}>
                      <Icon name="users" size={14} />
                      {t("planning.clanPlan")}
                    </button>
                  </div>
                  {clanMode ? (
                    <p className="text-xs text-fg-3">
                      {!clan.ready ? t("planning.loading")
                        : clan.saving ? t("planning.clanSaving")
                        : clan.updatedAt ? t("planning.clanUpdated", { name: clan.updatedBy || "—", at: formatDateTime(clan.updatedAt) })
                        : t("planning.clanEmpty")}
                      {locked ? ` · ${t("planning.clanReadOnly")}` : ""}
                    </p>
                  ) : null}
                  {clanMode && clan.canEdit && shapes.length ? (
                    <button type="button" className="btn h-8 min-h-0 self-start text-xs" onClick={() => {
                      const have = new Set(clan.shapes.map((s) => s.id));
                      commit((prev) => [...prev, ...shapes.filter((s) => !have.has(s.id))]);
                      notify({ title: t("planning.clanPlan"), message: t("planning.clanCopied", { n: shapes.filter((s) => !have.has(s.id)).length }), tone: "success" });
                    }}>
                      <Icon name="upload" size={14} />
                      {t("planning.copyMine", { n: shapes.length })}
                    </button>
                  ) : null}
                </div>
              ) : null}
              <ToolsPanel
                locked={locked}
                savedLabel={clanMode ? t("planning.savedClan") : t("planning.savedLocal")}
                tool={tool}
                defaults={defaults}
                onDefaults={changeDefaults}
                selected={selectedShape}
                onUpdate={editor.onUpdate}
                onDelete={editor.onDelete}
                onClear={() => {
                  commit(() => []);
                  setSelected(null);
                }}
                count={plan.length}
                catalog={catalog}
                structures={structures}
                orders={orders}
                member={member}
                snapshots={snapshots}
                onOpenSnapshot={setViewing}
                onRenameSnapshot={(id, name) => changeSnapshots((prev) => prev.map((x) => (x.id === id ? { ...x, name } : x)))}
                onDeleteSnapshot={(id) => changeSnapshots((prev) => prev.filter((x) => x.id !== id))}
                onMoveSnapshots={canMove ? () => setMoving(true) : undefined}
                shortcuts={shortcuts}
                onOpenShortcuts={() => setShortcutsOpen(true)}
                canUndo={canUndo}
                canRedo={canRedo}
                onUndo={undo}
                onRedo={redo}
                onExportPlan={exportPlan}
                onImportPlan={importPlan}
              />
            </aside>
          ) : null}
          {data ? (
            <div className="planning-overlay is-bottom">
              <span>{detailsLoading ? t("planning.regionLoading") : mapOffline ? t("planning.mapOfflineTitle") : t("planning.updated", { war: data.war_number ?? "—", at: formatDateTime(updatedAt ?? data.updated_at) })}</span>
              {!mapOffline ? <span className="text-fg-3 max-sm:hidden">{t(resistance ? "planning.hourly" : "planning.daily")}</span> : null}
              {!mapOffline ? <a href="https://github.com/clapfoot/warapi" target="_blank" rel="noreferrer noopener" className="text-fg-3 underline-offset-2 hover:underline max-sm:hidden">{t("planning.source")}</a> : null}
            </div>
          ) : null}
        </div>

      </div>
      <ShortcutSettingsDialog open={shortcutsOpen} shortcuts={shortcuts} onChange={changeShortcuts} onClose={() => setShortcutsOpen(false)} />
      <SnapshotViewer
        snapshot={viewing}
        onClose={() => setViewing(null)}
        structures={structures}
        orders={orders ?? []}
        onMove={canMove ? () => { setViewing(null); setMoving(true); } : undefined}
        moveCount={snapshots.length}
      />
      <OperationDialog open={moving} onClose={() => setMoving(false)} snapshots={moving ? snapshots.map(toOperationSnapshot) : []} initialTitle={snapshots[0]?.name ?? ""} />
    </div>
  );
};

/* ───────────── фильтры ───────────── */

const FilterPanel: React.FC<{
  counts: Record<MapKind, number>;
  hidden: Set<MapKind>;
  onToggle: (kind: MapKind) => void;
  onAll: (hide: boolean) => void;
  onPreset: (preset: keyof typeof FILTER_PRESETS) => void;
  collapseOnConfirm: boolean;
}> = ({ counts, hidden, onToggle, onAll, onPreset, collapseOnConfirm }) => {
  const t = useT();
  const [open, setOpen] = React.useState(true);
  // на телефоне список свёрнут, чтобы не закрывать карту
  React.useEffect(() => setOpen(window.matchMedia("(min-width: 768px)").matches), []);
  React.useEffect(() => {
    if (collapseOnConfirm) setOpen(false);
  }, [collapseOnConfirm]);
  return (
    <div className="planning-filters">
      <button type="button" className="planning-filters-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <Icon name="filter" size={15} />
        <span className="flex-1 text-left">{t("planning.filters")}</span>
        <Icon name="chevronDown" size={15} className={cn("transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <>
          <div className="planning-filter-presets" aria-label={t("planning.filterPresets")}>
            {(Object.keys(FILTER_PRESETS) as (keyof typeof FILTER_PRESETS)[]).map((preset) => {
              const visible = new Set(FILTER_PRESETS[preset]);
              const active = MAP_KINDS.every((kind) => hidden.has(kind) === !visible.has(kind));
              return <button key={preset} type="button" className={cn("planning-filter-preset", active && "is-active")} onClick={() => onPreset(preset)} aria-pressed={active}>{t(`planning.filterPreset.${preset}` as MessageKey)}</button>;
            })}
          </div>
          <div className="planning-filters-list">
            {MAP_KINDS.map((kind) => {
              const on = !hidden.has(kind);
              return (
                <button key={kind} type="button" role="switch" aria-checked={on} className={cn("planning-filter", on && "is-on")} onClick={() => onToggle(kind)}>
                  <span className="planning-filter-icon">
                    {/* eslint-disable-next-line @next/next/no-img-element -- иконка War API 48×48 */}
                    <img src={assetUrl(FILTER_ICON[kind]) ?? ""} alt="" width={18} height={18} />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-left">{t(`planning.kind.${kind}` as MessageKey)}</span>
                  <span className="planning-filter-n">{counts[kind]}</span>
                </button>
              );
            })}
          </div>
          <div className="planning-filters-foot">
            <button type="button" onClick={() => onAll(false)}>{t("planning.showAll")}</button>
            <button type="button" onClick={() => onAll(true)}>{t("planning.hideAll")}</button>
          </div>
        </>
      ) : null}
    </div>
  );
};
