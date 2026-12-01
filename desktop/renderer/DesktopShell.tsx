import * as React from 'react';
import { STORAGE_KEYS } from '@/shared/lib/storage';
import { useDesktopLocale } from './desktop-i18n';
import type { DesktopApi, DesktopTab, ScanReport, ScanStatus, CompanionProfile, UpdateState, DiscordSetup, DiscordChoice } from './desktop-types';
import { dateLocale, displayStockpileName, fmt, labelSource, localizedScanMessage, localizedSyncMessage, readableCode, statusNameSource } from './desktop-model';
import { AsciiFlow, CompanionPage, DesktopSectionFrame, DiscordIcon, FolderIcon, HistoryIcon, InternalLinkBoard, PlusIcon, ProblemIcon, QuestionIcon, RefreshIcon, ScanReportPage, SettingsIcon, WindowActionIcon } from './desktop-views';
import './desktop.css';

const getApi = () => typeof window === 'undefined' ? undefined : (window as Window & { chronomancerDesktop?: DesktopApi }).chronomancerDesktop;

export default function DesktopShell() {
  const { locale, t } = useDesktopLocale();
  const labels = Object.fromEntries(Object.entries(labelSource).map(([key, value]) => [key, t(value)])) as Record<DesktopTab, string>;
  const statusNames = Object.fromEntries(Object.entries(statusNameSource).map(([key, value]) => [key, t(value)])) as Record<ScanStatus['state'], string>;
  const [openTabs, setOpenTabs] = React.useState<DesktopTab[]>(['companion']);
  const [active, setActive] = React.useState<DesktopTab>('companion');
  const tabHistory = React.useRef<DesktopTab[]>(['companion']);
  const historyCursor = React.useRef(0);
  const [historyPosition, setHistoryPosition] = React.useState(0);
  const [frameHistory, setFrameHistory] = React.useState({ canBack: false, canForward: false });
  const [status, setStatus] = React.useState<ScanStatus>({ state: 'waiting', folder: null, fileName: null, message: 'Ищу MapData.sav в папке сохранений Foxhole.' });
  const [continuousScanning, setContinuousScanning] = React.useState(true);
  const [scanToggleBusy, setScanToggleBusy] = React.useState(false);
  const [scanToggleError, setScanToggleError] = React.useState(false);
  const [scanActionBusy, setScanActionBusy] = React.useState(false);
  const [saveFolderError, setSaveFolderError] = React.useState(false);
  const [reloadKey, setReloadKey] = React.useState(0);
  const [authQuery, setAuthQuery] = React.useState('');
  const [windowMaximized, setWindowMaximized] = React.useState(false);
  const [profile, setProfile] = React.useState<CompanionProfile | null>(null);
  const [profileLoading, setProfileLoading] = React.useState(true);
  const [profileUnavailable, setProfileUnavailable] = React.useState(false);
  const [profileSlow, setProfileSlow] = React.useState(false);
  const profileDataRef = React.useRef<CompanionProfile | null>(null);
  const profileRequestInFlight = React.useRef(false);
  const profileRetryQueued = React.useRef(false);
  const profileRetryForceQueued = React.useRef(false);
  const refreshProfileRef = React.useRef<(force?: boolean) => void>(() => {});
  const [lastReport, setLastReport] = React.useState<ScanReport | null>(null);
  const [serverSetup, setServerSetup] = React.useState<DiscordSetup | null>(null);
  const [serverSetupOpen, setServerSetupOpen] = React.useState(false);
  const [serverSetupLoading, setServerSetupLoading] = React.useState(false);
  const [serverSetupBusy, setServerSetupBusy] = React.useState(false);
  const [serverSetupError, setServerSetupError] = React.useState('');
  const [serverChangeError, setServerChangeError] = React.useState(false);
  const [problemPanelOpen, setProblemPanelOpen] = React.useState(false);
  const [diagnosticsExportStatus, setDiagnosticsExportStatus] = React.useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [updateState, setUpdateState] = React.useState<UpdateState>({ status: 'idle' });
  const [updateDismissedVersion, setUpdateDismissedVersion] = React.useState<string | null>(null);

  const refreshFrameHistory = React.useCallback((tab: DesktopTab) => {
    window.requestAnimationFrame(() => {
      const frame = [...document.querySelectorAll<HTMLIFrameElement>('.desktop-section-frame')]
        .find((item) => item.style.display !== 'none' && item.title === labels[tab]);
      const state = frame?.contentWindow?.history.state as { __chronomancerIndex?: number } | null | undefined;
      const index = Number(state?.__chronomancerIndex ?? 0);
      const length = frame?.contentWindow?.history.length ?? 1;
      setFrameHistory({ canBack: index > 0, canForward: index < length - 1 });
    });
  }, []);
  const navigateTab = React.useCallback((tab: DesktopTab) => {
    if (tabHistory.current[historyCursor.current] === tab) return;
    setActive(tab);
    setFrameHistory({ canBack: false, canForward: false });
    const next = tabHistory.current.slice(0, historyCursor.current + 1);
    next.push(tab);
    tabHistory.current = next;
    historyCursor.current = next.length - 1;
    setHistoryPosition(historyCursor.current);
    refreshFrameHistory(tab);
  }, [refreshFrameHistory]);
  const moveTabHistory = React.useCallback((direction: -1 | 1) => {
    const nextPosition = historyCursor.current + direction;
    if (nextPosition < 0 || nextPosition >= tabHistory.current.length) return;
    historyCursor.current = nextPosition;
    setHistoryPosition(nextPosition);
    const tab = tabHistory.current[nextPosition];
    setActive(tab);
    setFrameHistory({ canBack: false, canForward: false });
    refreshFrameHistory(tab);
  }, [refreshFrameHistory]);
  const navigateHistory = React.useCallback((direction: -1 | 1) => {
    const frame = [...document.querySelectorAll<HTMLIFrameElement>('.desktop-section-frame')].find((item) => item.style.display !== 'none');
    try {
      const frameWindow = frame?.contentWindow;
      const index = Number((frameWindow?.history.state as { __chronomancerIndex?: number } | null)?.__chronomancerIndex ?? 0);
      const canMove = direction < 0 ? index > 0 : index < (frameWindow?.history.length ?? 1) - 1;
      if (frameWindow && canMove) {
        frameWindow.history[direction < 0 ? 'back' : 'forward']();
        return;
      }
    } catch { /* cross-origin frames fall back to tab history */ }
    moveTabHistory(direction);
  }, [moveTabHistory]);

  React.useEffect(() => {
    const api = getApi();
    if (!api) return;
    void api.getUpdateState().then((state) => { if (state) setUpdateState(state); }).catch(() => {});
    return api.onUpdateState(setUpdateState);
  }, []);

  React.useEffect(() => {
    const onAuxClick = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      navigateHistory(event.button === 3 ? -1 : 1);
    };
    const onFrameMessage = (event: MessageEvent) => {
      const frames = [...document.querySelectorAll<HTMLIFrameElement>('.desktop-section-frame')];
      const sourceFrame = frames.find((item) => event.source === item.contentWindow);
      if (!sourceFrame) return;
      const frame = frames.find((item) => item.style.display !== 'none');
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; canBack?: boolean; canForward?: boolean; direction?: string; theme?: string; requestId?: string };
      if (data?.type === 'chronomancer:theme-change') {
        const candidate = data.theme === 'dark' ? 'red' : data.theme;
        if (typeof candidate === 'string' && ['red', 'lime', 'light', 'amber', 'contrast', 'noir', 'soft', 'ascii', 'ascii-colonials', 'ascii-wardens', 'ascii-horror', 'ascii-zephyr', 'ascii-pinky'].includes(candidate)) {
          document.querySelector('.desktop-shell')?.setAttribute('data-skin', candidate);
        }
      } else if (sourceFrame === frame && data?.type === 'chronomancer:history-state') {
        setFrameHistory({ canBack: Boolean(data.canBack), canForward: Boolean(data.canForward) });
      } else if (sourceFrame === frame && data?.type === 'chronomancer:history-fallback') {
        moveTabHistory(data.direction === 'forward' ? 1 : -1);
      } else if (sourceFrame === frame && data?.type === 'chronomancer:discord-login') {
        void getApi()?.openDiscordLogin();
      } else if (data?.type === 'chronomancer:open-local-report') {
        setOpenTabs((tabs) => tabs.includes('report') ? tabs : [...tabs, 'report']);
        navigateTab('report');
      } else if (sourceFrame === frame && data?.type === 'chronomancer:get-local-scan' && typeof data.requestId === 'string' && data.requestId.length <= 64) {
        sourceFrame.contentWindow?.postMessage({
          type: 'chronomancer:local-scan-result',
          requestId: data.requestId,
          report: ['ready', 'partial'].includes(status.state) && status.processedAt && status.stockpiles?.length
            ? { processedAt: status.processedAt, fileName: status.fileName, stockpiles: status.stockpiles }
            : null,
          state: status.state,
        }, event.origin);
      }
    };
    document.addEventListener('auxclick', onAuxClick);
    window.addEventListener('message', onFrameMessage);
    return () => {
      document.removeEventListener('auxclick', onAuxClick);
      window.removeEventListener('message', onFrameMessage);
    };
  }, [moveTabHistory, navigateHistory, navigateTab, status]);

  React.useEffect(() => {
    type DesktopSkin = 'red' | 'lime' | 'light' | 'amber' | 'contrast' | 'noir' | 'soft' | 'ascii' | 'ascii-colonials' | 'ascii-wardens' | 'ascii-horror' | 'ascii-zephyr' | 'ascii-pinky';
    const isSkin = (candidate: string): candidate is DesktopSkin => ['red', 'lime', 'light', 'amber', 'contrast', 'noir', 'soft', 'ascii', 'ascii-colonials', 'ascii-wardens', 'ascii-horror', 'ascii-zephyr', 'ascii-pinky'].includes(candidate);
    const syncTheme = (value?: string | null) => {
      let stored = value;
      try {
        if (window.localStorage.getItem(STORAGE_KEYS.themeDefaultMigration) !== 'red-v1') {
          window.localStorage.setItem(STORAGE_KEYS.theme, 'red');
          window.localStorage.setItem(STORAGE_KEYS.themeDefaultMigration, 'red-v1');
          stored = 'red';
        } else if (stored === null || stored === undefined) {
          stored = window.localStorage.getItem(STORAGE_KEYS.theme);
        }
      } catch {
        stored = null;
      }
      const theme: DesktopSkin = stored === 'dark' ? 'red' : stored && isSkin(stored) ? stored : 'red';
      document.querySelector('.desktop-shell')?.setAttribute('data-skin', theme);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEYS.theme || event.key === null) syncTheme(event.newValue);
    };
    syncTheme();
    window.addEventListener('storage', onStorage);
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('chronomancer-theme');
    if (channel) channel.onmessage = (event: MessageEvent<string>) => syncTheme(event.data);
    const onThemeMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; theme?: string };
      if (data?.type === 'chronomancer:theme-change') syncTheme(data.theme);
    };
    window.addEventListener('message', onThemeMessage);
    return () => { window.removeEventListener('storage', onStorage); window.removeEventListener('message', onThemeMessage); channel?.close(); };
  }, []);

  const refreshProfile = React.useCallback((force = false) => {
    const api = getApi();
    if (!api) { setProfileLoading(false); return; }
    if (profileRequestInFlight.current) {
      if (force) {
        profileRetryQueued.current = true;
        profileRetryForceQueued.current = true;
        setProfileLoading(true);
        setProfileUnavailable(false);
      }
      return;
    }
    profileRequestInFlight.current = true;
    if (force || !profileDataRef.current) {
      setProfileLoading(true);
    }
    if (force || !profileDataRef.current) {
      setProfileUnavailable(false);
    }
    setProfileSlow(false);
    const slowTimer = window.setTimeout(() => setProfileSlow(true), 8_000);
    void api.getCompanionProfile().then((next) => {
      if (next === undefined) { setProfileUnavailable(true); return; }
      setProfileUnavailable(false);
      profileDataRef.current = next;
      setProfile(next);
    }).catch(() => { setProfileUnavailable(true); }).finally(() => {
      window.clearTimeout(slowTimer);
      const retryQueued = profileRetryQueued.current;
      const retryForce = profileRetryForceQueued.current;
      if (!retryQueued) setProfileLoading(false);
      setProfileSlow(false);
      profileRequestInFlight.current = false;
      if (retryQueued) {
        profileRetryQueued.current = false;
        profileRetryForceQueued.current = false;
        window.setTimeout(() => refreshProfileRef.current(retryForce), 0);
      }
    });
  }, []);
  refreshProfileRef.current = refreshProfile;

  const loadServerSetup = React.useCallback(async () => {
    const api = getApi();
    if (!api) return;
    setServerSetupOpen(true);
    setServerSetupLoading(true);
    setServerSetupError('');
    const next = await api.getDiscordSetup().catch(() => null);
    setServerSetup(next);
    setServerSetupLoading(false);
    if (!next) setServerSetupError('Список Discord-серверов не получен. Повторите вход через Discord.');
  }, []);

  const startServerChange = async () => {
    setServerChangeError(false);
    const opened = await getApi()?.openDiscordLogin({ selectServer: true }).catch(() => false);
    if (!opened) setServerChangeError(true);
  };

  const chooseDiscordContext = async (choice: DiscordChoice) => {
    const api = getApi();
    if (!api) return;
    setServerSetupBusy(true);
    setServerSetupError('');
    const result = await api.completeDiscordSetup(choice).catch(() => ({ ok: false, error: 'Не удалось применить выбор.' }));
    setServerSetupBusy(false);
    if (!result.ok) { setServerSetupError(result.error ?? 'Не удалось применить выбор.'); return; }
    setServerSetupOpen(false);
    setServerSetup(null);
    // The OAuth callback can return before the user completes the server chooser.
    // Refresh embedded site sections only after setup has issued the authenticated session.
    setReloadKey((n) => n + 1);
    profileDataRef.current = null;
    setProfile(null);
    setProfileLoading(true);
    setProfileUnavailable(false);
    setProfileSlow(false);
    refreshProfile(true);
  };

  React.useEffect(() => {
    const api = getApi();
    if (!api) { refreshProfile(); return; }
    api.getCompanionStatus().then((next) => { if (next?.state) { setStatus(next); setContinuousScanning(typeof next.continuousScanning === 'boolean' ? next.continuousScanning : next.state !== 'paused'); } }).catch(() => {});
    api.getLastScanReport().then(setLastReport).catch(() => {});
    refreshProfile();
    const profileTimer = window.setInterval(refreshProfile, 20000);
    const unlisten = api.onCompanionStatus((next) => {
      if (next?.state) { setStatus(next); setContinuousScanning(typeof next.continuousScanning === 'boolean' ? next.continuousScanning : next.state !== 'paused'); }
      if (next?.processedAt) void api.getLastScanReport().then(setLastReport).catch(() => {});
    });
    return () => { window.clearInterval(profileTimer); unlisten(); };
  }, [refreshProfile]);

  React.useEffect(() => {
    const api = getApi();
    if (!api) return;
    void api.isWindowMaximized().then(setWindowMaximized).catch(() => {});
    return api.onWindowMaximized(setWindowMaximized);
  }, []);

  React.useEffect(() => {
    const api = getApi();
    if (!api) return;
    return api.onAuthComplete((state) => {
      const choosingServer = state.setup === 'guild';
      setServerChangeError(false);
      const next: DesktopTab = choosingServer ? 'companion' : openTabs.includes('tools') ? 'tools' : 'companion';
      setOpenTabs((tabs) => tabs.includes(next) ? tabs : [...tabs, next]);
      navigateTab(next);
      const query = new URLSearchParams();
      if (state.error) query.set('error', state.error);
      setAuthQuery(query.toString());
      setReloadKey((n) => n + 1);
      if (choosingServer) void loadServerSetup();
      else {
        profileDataRef.current = null;
        setProfile(null);
        setProfileLoading(true);
        setProfileUnavailable(false);
        refreshProfile(true);
      }
    });
  }, [openTabs, refreshProfile, loadServerSetup, navigateTab]);

  const openSection = (tab: Exclude<DesktopTab, 'companion' | 'report'>) => {
    setOpenTabs((tabs) => tabs.includes(tab) ? tabs : [...tabs, tab]);
    navigateTab(tab);
  };
  const openReport = () => {
    setOpenTabs((tabs) => tabs.includes('report') ? tabs : [...tabs, 'report']);
    navigateTab('report');
  };
  const closeTab = (tab: DesktopTab) => {
    if (tab === 'companion') return;
    const next = openTabs.filter((item) => item !== tab);
    setOpenTabs(next);
    const pruned = tabHistory.current.filter((item) => item === 'companion' || next.includes(item)).filter((item, index, list) => item !== list[index - 1]);
    tabHistory.current = pruned.length ? pruned : ['companion'];
    const currentPosition = tabHistory.current.lastIndexOf(active === tab ? (tabHistory.current.at(-1) ?? 'companion') : active);
    historyCursor.current = currentPosition >= 0 ? currentPosition : tabHistory.current.length - 1;
    setHistoryPosition(historyCursor.current);
    if (active === tab) {
      const target = tabHistory.current[historyCursor.current] ?? next[Math.max(0, openTabs.indexOf(tab) - 1)] ?? 'companion';
      setActive(target);
      setFrameHistory({ canBack: false, canForward: false });
      refreshFrameHistory(target);
    }
  };
  const chooseFile = React.useCallback(async () => {
    const api = getApi();
    if (!api) return;
    try {
      const next = await api.chooseSaveFile();
      if (next?.state) {
        setStatus(next);
        if (typeof next.continuousScanning === 'boolean') setContinuousScanning(next.continuousScanning);
      }
    } catch { setSaveFolderError(true); }
  }, []);
  const scanSaveNow = React.useCallback(async () => {
    const api = getApi();
    if (!api || scanActionBusy) return;
    setScanActionBusy(true);
    setSaveFolderError(false);
    try {
      const next = await api.scanNow();
      if (next?.state) {
        setStatus(next);
        if (typeof next.continuousScanning === 'boolean') setContinuousScanning(next.continuousScanning);
      }
    } catch { setSaveFolderError(true); }
    finally { setScanActionBusy(false); }
  }, [scanActionBusy]);
  const openSaveFolder = async () => {
    const api = getApi();
    if (!api) return;
    setSaveFolderError(false);
    const result = await api.openSaveFolder().catch(() => ({ ok: false }));
    if (!result?.ok) setSaveFolderError(true);
  };
  const login = async () => { await getApi()?.openDiscordLogin(); };
  const openSettings = () => openSection('cabinet');
  const exportDiagnostics = async () => {
    const api = getApi();
    if (!api || diagnosticsExportStatus === 'saving') return;
    setDiagnosticsExportStatus('saving');
    try {
      const result = await api.exportDiagnostics();
      setDiagnosticsExportStatus(result?.ok ? 'saved' : result?.canceled ? 'idle' : 'error');
    } catch { setDiagnosticsExportStatus('error'); }
  };
  const downloadUpdate = async () => {
    setUpdateDismissedVersion(null);
    const api = getApi();
    if (!api) return;
    try {
      const started = await api.downloadUpdate();
      if (!started) setUpdateState((current) => ({ ...current, status: 'error', errorKind: 'download' }));
    } catch { setUpdateState((current) => ({ ...current, status: 'error', errorKind: 'download' })); }
  };
  const installUpdate = async () => {
    try {
      const installed = await getApi()?.installUpdate();
      if (installed === false) setUpdateState((current) => ({ ...current, status: 'error', errorKind: 'install' }));
    } catch { setUpdateState((current) => ({ ...current, status: 'error', errorKind: 'install' })); }
  };
  const retryUpdate = async () => {
    setUpdateDismissedVersion(null);
    if (updateState.availableVersion) { await downloadUpdate(); return; }
    const next = await getApi()?.checkForUpdates().catch(() => ({ status: 'error' as const }));
    if (next) setUpdateState(next);
  };
  const toggleContinuousScanning = async () => {
    const api = getApi();
    if (!api || scanToggleBusy) return;
    setScanToggleBusy(true);
    setScanToggleError(false);
    try {
      const next = await api.setContinuousScanning(!continuousScanning);
      if (next?.state) {
        setStatus(next);
        setContinuousScanning(typeof next.continuousScanning === 'boolean' ? next.continuousScanning : next.state !== 'paused');
      }
    } catch { setScanToggleError(true); }
    finally { setScanToggleBusy(false); }
  };
  React.useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select, [role="textbox"]'))) return;
      const key = event.key.toLowerCase();
      if (key === 'r') { event.preventDefault(); void scanSaveNow(); }
      else if (key === 'o') { event.preventDefault(); void chooseFile(); }
      else if (key === ',') {
        event.preventDefault();
        setOpenTabs((tabs) => tabs.includes('cabinet') ? tabs : [...tabs, 'cabinet']);
        navigateTab('cabinet');
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [chooseFile, navigateTab, scanSaveNow]);
  const totalStockpiles = (status.stockpiles?.length ?? 0) + (status.incompleteCount ?? 0);

  return <main className="desktop-shell">
    <AsciiFlow active={status.state === 'processing'} scene={active === 'companion' ? 'companion' : active === 'links' ? 'links' : 'other'} />
    <header className="desktop-topbar">
      <div className="desktop-brand"><span className="desktop-mark" title="Chronum"><img src="/chronomancer-icon.png" width={44} height={44} alt="" /></span><span>Chronum</span><i>FOXHOLE LOGI</i><small className="desktop-version">v{process.env.NEXT_PUBLIC_CHRONUM_VERSION}</small></div>
      <div className="desktop-topbar-actions">
        <div className="desktop-problem-menu">
          <button type="button" className="desktop-problem-trigger" onClick={() => { setProblemPanelOpen((open) => !open); setDiagnosticsExportStatus('idle'); }} aria-label={t('Сообщить о проблеме')} aria-expanded={problemPanelOpen} aria-controls="desktop-problem-panel"><ProblemIcon /><span>{t('Сообщить о проблеме')}</span></button>
          {problemPanelOpen && <section className="desktop-problem-panel" id="desktop-problem-panel" aria-labelledby="desktop-problem-title">
            <div className="desktop-problem-heading"><h2 id="desktop-problem-title">{t('Сообщить о проблеме')}</h2><button type="button" onClick={() => setProblemPanelOpen(false)} aria-label={t('Закрыть')}>×</button></div>
            <p>{t('Архив поможет разобраться с ошибкой. Скачайте его и отправьте разработчику.')}</p>
            <p className="desktop-problem-privacy">{t('Архив не содержит сохранение Foxhole и данные входа.')}</p>
            <button type="button" className="desktop-problem-download" onClick={() => void exportDiagnostics()} disabled={diagnosticsExportStatus === 'saving'}>
              {diagnosticsExportStatus === 'saving' ? t('Подготовка архива…') : t('Скачать файл диагностики')}
            </button>
            {diagnosticsExportStatus === 'saved' && <p className="desktop-problem-result is-success" role="status">{t('Диагностический файл сохранён.')}</p>}
            {diagnosticsExportStatus === 'error' && <p className="desktop-problem-result is-error" role="alert">{t('Не удалось сохранить архив.')}</p>}
          </section>}
        </div>
        <button type="button" className="desktop-global-settings" onClick={openSettings} aria-label={t('Настройки')} title={t('Настройки')}><SettingsIcon /></button>
        <div className="desktop-window-controls" aria-label={t('Управление окном')}>
          <button type="button" onClick={() => void getApi()?.minimizeWindow()} aria-label={t('Свернуть окно')} title={t('Свернуть')}><WindowActionIcon kind="minimize" /></button>
          <button type="button" onClick={() => void getApi()?.toggleMaximizeWindow().then(setWindowMaximized)} aria-label={t(windowMaximized ? 'Восстановить окно' : 'Развернуть окно')} title={t(windowMaximized ? 'Восстановить' : 'Развернуть')}><WindowActionIcon kind={windowMaximized ? 'restore' : 'maximize'} /></button>
          <button type="button" className="window-close" onClick={() => void getApi()?.closeWindow()} aria-label={t('Скрыть Chronum в трей')} title={t('Скрыть в трей')}><WindowActionIcon kind="close" /></button>
        </div>
      </div>
    </header>

    {(['available', 'downloading', 'downloaded'].includes(updateState.status) && updateState.availableVersion || updateState.status === 'error') && updateDismissedVersion !== (updateState.availableVersion ?? 'update-error') && <div className="desktop-update-scrim">
      <section className="desktop-update-dialog" role="dialog" aria-modal="true" aria-labelledby="desktop-update-title">
        <h2 id="desktop-update-title">{updateState.status === 'error' ? t(updateState.errorKind === 'install' ? 'Не удалось установить обновление.' : updateState.errorKind === 'download' || updateState.availableVersion ? 'Не удалось скачать обновление.' : 'Не удалось проверить обновления.') : t('Доступна версия {version}', { version: updateState.availableVersion ?? '' })}</h2>
        <p>{updateState.status === 'error' ? t('Проверьте подключение и попробуйте ещё раз.') : t('При запуске приложение проверяет обновления, но не скачивает их без вашего согласия.')}</p>
        {updateState.status === 'downloading' && <div className="desktop-update-progress"><progress max={100} value={updateState.percent ?? 0} /><span>{t('Скачивание: {percent}%', { percent: updateState.percent ?? 0 })}</span></div>}
        {updateState.status === 'downloaded' && <p>{t('Обновление готово к установке.')}</p>}
        <div className="desktop-update-actions">
          {updateState.status === 'available' && <button type="button" className="desktop-update-primary" onClick={() => void downloadUpdate()}>{t('Скачать обновление')}</button>}
          {updateState.status === 'downloaded' && <button type="button" className="desktop-update-primary" onClick={() => void installUpdate()}>{t('Обновить и перезапустить')}</button>}
          {updateState.status === 'error' && <button type="button" className="desktop-update-primary" onClick={() => void (updateState.errorKind === 'install' ? installUpdate() : retryUpdate())}>{t(updateState.errorKind === 'install' ? 'Повторить установку' : updateState.errorKind === 'download' || updateState.availableVersion ? 'Повторить загрузку' : 'Проверить снова')}</button>}
          <button type="button" className="desktop-update-secondary" onClick={() => setUpdateDismissedVersion(updateState.availableVersion ?? 'update-error')}>{t('Позже')}</button>
        </div>
      </section>
    </div>}

    <nav className="desktop-tabs" aria-label={t('Вкладки Chronum')}>
      <div className="desktop-history-controls" aria-label={t('История переходов')}>
        <button type="button" onClick={() => navigateHistory(-1)} disabled={!frameHistory.canBack && historyPosition === 0} aria-label={t('Назад')} title={t('Назад')}><HistoryIcon direction="back" /></button>
        <button type="button" onClick={() => navigateHistory(1)} disabled={!frameHistory.canForward && historyPosition >= tabHistory.current.length - 1} aria-label={t('Вперёд')} title={t('Вперёд')}><HistoryIcon direction="forward" /></button>
      </div>
      <div className="desktop-tab-item">
        <button type="button" className={`desktop-tab ${active === 'companion' ? 'is-active' : ''}`} onClick={() => navigateTab('companion')} aria-current={active === 'companion' ? 'page' : undefined}>
          <span>{labels.companion}</span>
        </button>
        <button type="button" className="desktop-add-tab" onClick={() => openSection('links')} aria-label={t('Добавить вкладку: открыть разделы Chronum')} title={t('Открыть все разделы')}><PlusIcon /></button>
      </div>
      {openTabs.filter((tab) => tab !== 'companion').map((tab) => <div key={tab} className="desktop-tab-item">
        <button type="button" className={`desktop-tab ${active === tab ? 'is-active' : ''}`} onClick={() => navigateTab(tab)} aria-current={active === tab ? 'page' : undefined}>
          <span>{labels[tab]}</span>
        </button>
        <button type="button" className="desktop-tab-close" onClick={() => closeTab(tab)} aria-label={`${t('Закрыть')}: ${labels[tab]}`} title={`${t('Закрыть')} ${labels[tab]}`}>×</button>
      </div>)}
    </nav>

    <section className="desktop-content">
      {openTabs.map((tab) => {
        if (tab === 'links') return <div key={tab} className="native-page link-board-page" style={{ display: active === tab ? 'block' : 'none' }}><InternalLinkBoard onOpen={openSection} /></div>;
        if (tab === 'report') return <div key={tab} className="native-page" style={{ display: active === tab ? 'block' : 'none' }}><ScanReportPage report={lastReport} /></div>;
        if (tab !== 'companion') return <DesktopSectionFrame key={`${tab}-${reloadKey}`} tab={tab} title={labels[tab]} active={active === tab} locale={locale} authQuery={authQuery} />;
        return <CompanionPage key={tab} active={active === tab} locale={locale} t={t}
          scan={{ status, statusNames, continuousScanning, scanToggleBusy, scanToggleError, scanActionBusy, saveFolderError, totalStockpiles }}
          account={{ profile, profileLoading, profileUnavailable, profileSlow, serverSetup, serverSetupOpen, serverSetupLoading, serverSetupBusy, serverSetupError, serverChangeError }}
          actions={{ chooseFile, scanSaveNow, openSaveFolder, openSection, loadServerSetup, chooseDiscordContext, startServerChange, login, openReport, refreshProfile, toggleContinuousScanning, setProblemPanelOpen, setServerSetupOpen, setServerSetupError }} />;
      })}
    </section>
  </main>;
}
