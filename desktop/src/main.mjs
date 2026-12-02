import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, protocol, session, shell, Tray } from 'electron';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import { APP_URL, SERVER_URL, isAppUrl, safeFile, isAuthNavigation, externalUrl, trustedRequest, sessionRequestPolicy, rendererAuthResponse, createNativeAuthSession } from './policy.mjs';
import { createCatalog } from './catalog-client.mjs';
import { guestProfile } from './local-api.mjs';
import { createDiagnosticsLogger, createZip, diagnosticErrorDetails, readDiagnosticLogs } from './diagnostics.mjs';
import { createUpdaterController } from './update-controller.mjs';
import { createScanSynchronizer } from './scan-sync.mjs';
import { createDiscordContextService } from './discord-context.mjs';
import { createSaveScanner } from './save-scanner.mjs';
import { defaultLocaleFromSystem, SUPPORTED_LOCALES } from './system-locale.mjs';
import { API_RETRY_DELAYS_MS, API_WARMUP_TIMEOUT_MS, createApiTransport, diagnosticRoute } from './api-transport.mjs';

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true,
} }]);
app.setName('Chronum');
if (process.platform === 'win32') app.setAppUserModelId('com.sindaris.terminal');
// Keep the existing local profile so auth state, preferences, and scan reports survive the rebrand.
app.setPath('userData', path.join(app.getPath('appData'), 'Sindaris'));
const locked = app.requestSingleInstanceLock();
if (!locked) app.quit();
let mainWindow;
let authWindow;
let catalog;
let tray;
let quitting = false;
let saveFolder = null;
let saveFile = null;
let diagnostics;
let diagnoseApiConnectivity;
let diagnosticUrl;
let fetchServerApi;
let waitForConnectivityProbe;
let updater;
let scanSync;
let saveScanner;
let discordContext;
let desktopSession = null;

const NATIVE_COPY = {
  'choose-save': ['Vyberte soubor Foxhole MapData.sav', 'Foxhole-MapData.sav-Datei auswählen', 'Choose Foxhole MapData.sav file', 'Selecciona el archivo Foxhole MapData.sav', 'Choisir le fichier Foxhole MapData.sav', 'Wybierz plik Foxhole MapData.sav', 'Escolher ficheiro Foxhole MapData.sav', 'Выберите файл Foxhole MapData.sav', 'Виберіть файл Foxhole MapData.sav', '选择 Foxhole MapData.sav 文件'],
  'tray-tip': ['Chronum — Foxhole Logi běží', 'Chronum — Foxhole Logi läuft', 'Chronum — Foxhole Logi is running', 'Chronum — Foxhole Logi está en ejecución', 'Chronum — Foxhole Logi est en cours d’exécution', 'Chronum — Foxhole Logi działa', 'Chronum — Foxhole Logi está em execução', 'Chronum — Foxhole Logi работает', 'Chronum — Foxhole Logi працює', 'Chronum — Foxhole Logi 正在运行'],
  'tray-open': ['Otevřít Chronum', 'Chronum öffnen', 'Open Chronum', 'Abrir Chronum', 'Ouvrir Chronum', 'Otwórz Chronum', 'Abrir Chronum', 'Открыть Chronum', 'Відкрити Chronum', '打开 Chronum'],
  'tray-exit': ['Ukončit', 'Beenden', 'Quit', 'Salir', 'Quitter', 'Zakończ', 'Sair', 'Выход', 'Вийти', '退出'],
  'login-title': ['Přihlásit se přes Discord — Chronum', 'Bei Discord anmelden — Chronum', 'Sign in with Discord — Chronum', 'Iniciar sesión con Discord — Chronum', 'Se connecter avec Discord — Chronum', 'Zaloguj się przez Discord — Chronum', 'Iniciar sessão com Discord — Chronum', 'Chronum — вход через Discord', 'Chronum — вхід через Discord', '通过 Discord 登录 — Chronum'],
  'login-save-error': ['Nepodařilo se uložit stav přihlášení.', 'Anmeldestatus konnte nicht gespeichert werden.', 'Could not save sign-in state.', 'No se pudo guardar el estado de inicio de sesión.', 'Impossible d’enregistrer l’état de connexion.', 'Nie udało się zapisać stanu logowania.', 'Não foi possível guardar o estado da sessão.', 'Не удалось сохранить состояние входа.', 'Не вдалося зберегти стан входу.', '无法保存登录状态。'],
  'login-open-error': ['Discord se nepodařilo otevřít. Zkontrolujte připojení k internetu.', 'Discord konnte nicht geöffnet werden. Prüfe deine Internetverbindung.', 'Could not open Discord. Check your internet connection.', 'No se pudo abrir Discord. Comprueba la conexión a internet.', 'Impossible d’ouvrir Discord. Vérifiez votre connexion Internet.', 'Nie udało się otworzyć Discorda. Sprawdź połączenie z internetem.', 'Não foi possível abrir o Discord. Verifique a ligação à Internet.', 'Не удалось открыть Discord. Проверьте подключение к интернету.', 'Не вдалося відкрити Discord. Перевірте підключення до інтернету.', '无法打开 Discord。请检查网络连接。'],
  'diagnostics-title': ['Uložit diagnostiku Chronum', 'Chronum-Diagnose speichern', 'Save Chronum diagnostics', 'Guardar diagnóstico de Chronum', 'Enregistrer le diagnostic Chronum', 'Zapisz diagnostykę Chronum', 'Guardar diagnóstico do Chronum', 'Сохранить диагностику Chronum', 'Зберегти діагностику Chronum', '保存 Chronum 诊断信息'],
};
let activeLocale = 'en';
function nativeText(key) {
  const index = ['cs', 'de', 'en', 'es', 'fr', 'pl', 'pt', 'ru', 'uk', 'zh'].indexOf(activeLocale);
  return NATIVE_COPY[key]?.[index] ?? NATIVE_COPY[key]?.[2] ?? key;
}

let continuousScanning = true;
let companionStatus = { state: 'waiting', folder: null, fileName: null, stockpiles: [], incompleteCount: 0, message: 'Ищу MapData.sav в папке сохранений Foxhole…' };
let lastScanReport = null;
let reportFile = null;
let offlineGuest = false;
const nativeAuth = createNativeAuthSession();
let preferencesFile;
const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
const error = (message, status = 503) => json({ error: { message, code: 'desktop' } }, status);
const persistGuest = async (value) => {
  offlineGuest = value;
  await persistPreferences({ offlineGuest: value, saveFolder, saveFile });
};
async function readPreferences() {
  try { return JSON.parse(await readFile(preferencesFile, 'utf8')); } catch { return {}; }
}
async function persistPreferences(patch) {
  const existing = await readPreferences();
  await writeFile(preferencesFile, JSON.stringify({ ...existing, ...patch }), 'utf8');
}
function publishCompanionStatus(patch) {
  companionStatus = { ...companionStatus, ...patch, continuousScanning };
  mainWindow?.webContents.send('companion:status', companionStatus);
  return companionStatus;
}

async function exportDiagnostics(event) {
  if (!trustedIpc(event) || !mainWindow || !diagnostics) return { ok: false };
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const selected = await dialog.showSaveDialog(mainWindow, {
    title: nativeText('diagnostics-title'),
    defaultPath: `Chronum-Diagnostics-${stamp}.zip`,
    filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
  });
  if (selected.canceled || !selected.filePath) return { canceled: true };
  await waitForConnectivityProbe?.();
  await diagnostics.info('diagnostics.export.requested');
  await diagnostics.flush();
  const helper = app.isPackaged ? path.join(process.resourcesPath, 'fs.exe') : path.join(app.getAppPath(), 'resources', 'fs.exe');
  let scannerHelperAvailable = false;
  try { scannerHelperAvailable = (await stat(helper)).isFile(); } catch { scannerHelperAvailable = false; }
  const environment = {
    createdAt: now.toISOString(),
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    platform: process.platform,
    architecture: process.arch,
    windowsVersion: process.platform === 'win32' ? os.release() : null,
    locale: activeLocale,
    continuousScanning,
    scanState: companionStatus.state,
    lastScanAt: lastScanReport?.processedAt ?? null,
    saveFileConfigured: Boolean(saveFile || saveFolder),
    scannerHelperAvailable,
    updateState: updater?.state.status ?? 'idle',
  };
  const logText = await readDiagnosticLogs(path.join(app.getPath('userData'), 'client-diagnostics.jsonl'));
  const archive = createZip([
    ['environment.json', JSON.stringify(environment, null, 2)],
    ['client.log', logText || 'No diagnostic events have been recorded yet.\n'],
    ['README.txt', 'Chronum diagnostic bundle. It excludes MapData.sav, stockpile contents, Discord tokens, cookies, and passwords.\n'],
  ]);
  await writeFile(selected.filePath, archive);
  await diagnostics.info('diagnostics.export.completed', { bytes: archive.length });
  return { ok: true };
}

async function persistScanSync(report, sync) {
  return saveScanner?.persistSync(report, sync);
}
function trustedIpc(event) {
  return isAppUrl(event.senderFrame.url);
}

function openExternal(value) {
  const safe = externalUrl(value);
  if (safe) void shell.openExternal(safe).catch(() => {});
}

function brandIcon() {
  const root = app.getAppPath();
  const iconPath = path.join(root, 'resources', 'chronomancer.ico');
  const icon = nativeImage.createFromPath(iconPath);
  if (!icon.isEmpty()) return icon;
  return nativeImage.createFromPath(app.isPackaged
    ? path.join(process.resourcesPath, 'chronomancer-icon.png')
    : path.join(root, 'resources', 'chronomancer-icon.png'));
}

function openLogin(ses, { selectServer = false } = {}) {
  nativeAuth.clear();
  if (authWindow && !authWindow.isDestroyed()) { authWindow.focus(); return; }
  const loginUrl = new URL('/api/v1/auth/discord/login', SERVER_URL);
  loginUrl.searchParams.set('return_to', '/');
  if (selectServer) loginUrl.searchParams.set('select_server', 'true');
  diagnostics?.info('auth.login.window.opened', {
    target: diagnosticUrl(loginUrl.href), purpose: selectServer ? 'server-selection' : 'sign-in',
  });
  authWindow = new BrowserWindow({
    title: nativeText('login-title'), width: 760, height: 840, autoHideMenuBar: true,
    icon: brandIcon(),
    parent: mainWindow,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const auth = authWindow;
  auth.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  auth.webContents.on('did-start-navigation', (_event, url, _isInPlace, isMainFrame) => {
    diagnostics?.info('auth.login.navigation.started', { target: diagnosticUrl(url), isMainFrame });
  });
  auth.webContents.on('did-redirect-navigation', (_event, url, _isInPlace, isMainFrame) => {
    diagnostics?.info('auth.login.navigation.redirected', { target: diagnosticUrl(url), isMainFrame });
  });
  auth.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    diagnostics?.warn('auth.login.navigation.failed', {
      errorCode, errorDescription, target: diagnosticUrl(validatedURL), isMainFrame,
    });
  });
  const guard = (event, url) => { if (!isAuthNavigation(url)) event.preventDefault(); };
  auth.webContents.on('will-navigate', guard);
  auth.webContents.on('will-redirect', guard);
  const returned = (_event, value) => {
    const u = new URL(value);
    if (u.origin !== SERVER_URL || u.pathname !== '/') return;
    diagnostics?.info('auth.login.callback', {
      hasSetupSelection: u.searchParams.get('setup') === 'guild',
      errorCode: u.searchParams.get('error')?.slice(0, 80) ?? null,
    });
    // Cookies stay in the persistent session; only the non-secret UI state returns.
    const query = new URLSearchParams();
    if (u.searchParams.get('setup') === 'guild') query.set('setup', 'guild');
    if (u.searchParams.has('error')) query.set('error', u.searchParams.get('error').slice(0, 100));
    void persistGuest(false).then(() => mainWindow?.webContents.send('auth:complete', Object.fromEntries(query)))
      .catch(() => dialog.showErrorBox('Chronum', nativeText('login-save-error')));
    auth.close();
  };
  auth.webContents.on('did-navigate', returned);
  auth.on('closed', () => { if (authWindow === auth) authWindow = null; });
  const loadLogin = async (attempt = 0) => {
    if (auth.isDestroyed() || auth.webContents.isDestroyed()) return;
    try {
      diagnostics?.info('auth.login.navigation.starting', { attempt: attempt + 1, maxAttempts: 4 });
      await auth.loadURL(loginUrl.href);
    } catch (failure) {
      const aborted = /ERR_ABORTED|ERR_FAILED -3/i.test(`${failure?.code ?? ''} ${failure?.message ?? ''}`);
      if (aborted || auth.isDestroyed() || auth.webContents.isDestroyed()) return;
      if (isTransientApiFailure(failure) && attempt < 3) {
        const delayMs = [5_000, 15_000, 30_000][attempt];
        diagnostics?.warn('auth.login.navigation.retry', {
          attempt: attempt + 1, nextAttemptInMs: delayMs, ...diagnosticErrorDetails(failure),
        });
        setTimeout(() => { void loadLogin(attempt + 1); }, delayMs);
        return;
      }
      diagnostics?.error('auth.login.navigation.start.failed', {
        attempt: attempt + 1, ...diagnosticErrorDetails(failure),
      });
      if (!auth.isDestroyed()) dialog.showErrorBox('Chronum', nativeText('login-open-error'));
    }
  };
  void loadLogin();
}

async function fileResponse(ses, root, pathname) {
  const file = safeFile(root, pathname);
  // Bundled directories only, never user-provided filesystem paths.
  if (!(await stat(file)).isFile()) return new Response('Not found', { status: 404 });
  return ses.fetch(pathToFileURL(file).href);
}

async function createWindow(ses) {
  mainWindow = new BrowserWindow({
    title: 'Chronum — Foxhole Logi', width: 1440, height: 960, minWidth: 900, minHeight: 640,
    icon: brandIcon(), frame: false, backgroundColor: '#0b090a', autoHideMenuBar: true, show: false,
    webPreferences: { session: ses, preload: path.join(app.getAppPath(), 'src', 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
  });
  const win = mainWindow;
  win.once('ready-to-show', () => win.show());
  const publishWindowState = () => win.webContents.send('window:maximized', win.isMaximized());
  win.on('maximize', publishWindowState);
  win.on('unmaximize', publishWindowState);
  win.on('focus', () => { void updater?.check(); });
  win.on('close', (event) => {
    if (!quitting) { event.preventDefault(); win.hide(); }
  });
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, value) => {
    if (isAppUrl(value)) {
      if (new URL(value).pathname === '/api/v1/auth/discord/login') {
        event.preventDefault(); openLogin(ses);
      } else if (new URL(value).pathname.startsWith('/api/')) event.preventDefault();
      return;
    }
    event.preventDefault(); openExternal(value);
  });
  await win.loadURL(APP_URL);
}

if (locked) app.whenReady().then(async () => {
  preferencesFile = path.join(app.getPath('userData'), 'desktop-preferences.json');
  diagnostics = createDiagnosticsLogger(path.join(app.getPath('userData'), 'client-diagnostics.jsonl'));
  ({ diagnoseApiConnectivity, diagnosticUrl, fetchServerApi, waitForConnectivityProbe } = createApiTransport({
    serverUrl: SERVER_URL,
    diagnostics,
    diagnosticErrorDetails,
    network: net,
  }));
  await diagnostics.info('app.started', {
    appVersion: app.getVersion(), electronVersion: process.versions.electron,
    platform: process.platform,
    architecture: process.arch,
    locale: defaultLocaleFromSystem({ platform: process.platform, locale: app.getLocale() }),
  });
  updater = createUpdaterController({
    app,
    diagnostics,
    isQuitting: () => quitting,
    setQuitting: (value) => { quitting = value; },
    onState: (state) => mainWindow?.webContents.send('updates:state', state),
  });
  const updaterCache = updater.cacheDirectory();
  const cachedInstaller = await stat(path.join(updaterCache, 'installer.exe')).catch(() => null);
  const cachedBlockMap = await stat(path.join(updaterCache, 'current.blockmap')).catch(() => null);
  const pendingUpdate = await stat(path.join(updaterCache, 'pending')).catch(() => null);
  diagnostics?.info('updater.cache.state', {
    installerPresent: Boolean(cachedInstaller?.isFile()),
    installerBytes: cachedInstaller?.isFile() ? cachedInstaller.size : 0,
    blockMapPresent: Boolean(cachedBlockMap?.isFile()),
    pendingDirectoryPresent: Boolean(pendingUpdate?.isDirectory()),
  });
  updater.cleanupCompletedDownload();
  updater.configure();
  const preferences = await readPreferences();
  offlineGuest = preferences.offlineGuest === true;
  continuousScanning = preferences.continuousScanning !== false;
  saveFile = typeof preferences.saveFile === 'string' ? preferences.saveFile : null;
  saveFolder = typeof preferences.saveFolder === 'string'
    ? preferences.saveFolder
    : path.join(process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'), 'Foxhole', 'Saved', 'SaveGames');
  if (saveFile) saveFolder = path.dirname(saveFile);
  const root = app.getAppPath();
  const resources = path.join(root, 'resources');
  catalog = createCatalog(path.join(resources, 'snapshot.json'));
  const ses = session.fromPartition('persist:sindaris-desktop');
  desktopSession = ses;
  discordContext = createDiscordContextService({
    serverUrl: SERVER_URL,
    apiWarmupTimeoutMs: API_WARMUP_TIMEOUT_MS,
    retryDelaysMs: API_RETRY_DELAYS_MS,
    fetchApi: fetchServerApi,
    authorizationFor: (endpoint) => nativeAuth.authorization(endpoint),
    captureAuth: (...args) => nativeAuth.capture(...args),
    persistGuest,
    isOfflineGuest: () => offlineGuest,
    diagnostics,
  });
  scanSync = createScanSynchronizer({
    serverUrl: SERVER_URL,
    getCurrentClanId: (ses) => discordContext.getCurrentClanId(ses),
    readPreferences,
    writePreferences: (value) => writeFile(preferencesFile, JSON.stringify(value), 'utf8'),
    fetchApi: fetchServerApi,
    authorizationFor: (endpoint) => nativeAuth.authorization(endpoint),
    persistSync: persistScanSync,
    diagnostics,
    isOfflineGuest: () => offlineGuest,
    isQuitting: () => quitting,
  });
  reportFile = path.join(app.getPath('userData'), 'last-scan-report.json');
  try {
    const report = JSON.parse(await readFile(reportFile, 'utf8'));
    lastScanReport = typeof report?.processedAt === 'string' && typeof report?.fileName === 'string'
      && Array.isArray(report?.stockpiles) && Number.isInteger(report?.incompleteCount) && Number.isInteger(report?.total)
      ? { ...report, incomplete: Array.isArray(report.incomplete) ? report.incomplete.filter((item) => typeof item?.type === 'string' && typeof item?.hex === 'string').slice(0, 500) : [] }
      : null;
  } catch { lastScanReport = null; }
  saveScanner = createSaveScanner({
    getHelperPath: () => app.isPackaged
      ? path.join(process.resourcesPath, 'fs.exe')
      : path.join(app.getAppPath(), 'resources', 'fs.exe'),
    getTempRoot: () => app.getPath('temp'),
    getSaveFolder: () => saveFolder,
    setSaveFolder: (value) => { saveFolder = value; },
    getSaveFile: () => saveFile,
    setSaveFile: (value) => { saveFile = value; },
    getLastScanReport: () => lastScanReport,
    setLastScanReport: (value) => { lastScanReport = value; },
    getContinuousScanning: () => continuousScanning,
    setContinuousScanningValue: (value) => { continuousScanning = value; },
    getQuitting: () => quitting,
    getDesktopSession: () => desktopSession,
    getStatus: () => companionStatus,
    queueSync: (session, report) => scanSync?.queue(session, report),
    persistPreferences,
    diagnostics,
    reportFile,
    publishStatus: publishCompanionStatus,
  });
  await saveScanner.clearAbandonedTemps();
  ipcMain.handle('companion:choose-save-file', async (event) => {
    if (!trustedIpc(event)) return companionStatus;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: nativeText('choose-save'), properties: ['openFile'],
      filters: [{ name: 'Foxhole MapData', extensions: ['sav'] }],
    });
    if (result.canceled || !result.filePaths[0]) return companionStatus;
    return saveScanner.chooseSaveFile(result.filePaths[0]);
  });
  ipcMain.handle('companion:open-save-folder', async (event) => {
    if (!trustedIpc(event) || !saveFolder) return { ok: false };
    const failure = await shell.openPath(path.resolve(saveFolder));
    return { ok: failure.length === 0, error: failure || undefined };
  });
  ipcMain.handle('companion:scan-now', (event) => trustedIpc(event) ? saveScanner.scanNow() : null);
  ipcMain.handle('companion:get-status', (event) => trustedIpc(event) ? companionStatus : null);
  ipcMain.handle('diagnostics:export', (event) => exportDiagnostics(event));
  ipcMain.handle('updates:get-state', (event) => trustedIpc(event) ? updater.state : null);
  ipcMain.handle('updates:check', async (event) => {
    if (!trustedIpc(event)) return null;
    await updater.check(true);
    return updater.state;
  });
  ipcMain.handle('updates:download', (event) => trustedIpc(event) ? updater.download() : false);
  ipcMain.handle('updates:install', (event) => trustedIpc(event) ? updater.install() : false);
  ipcMain.handle('app:get-default-locale', (event) => trustedIpc(event)
    ? defaultLocaleFromSystem({ platform: process.platform, locale: app.getLocale() })
    : 'en');
  ipcMain.handle('app:set-locale', (event, value) => {
    if (!trustedIpc(event) || !SUPPORTED_LOCALES.has(value)) return false;
    activeLocale = value;
    if (tray && !tray.isDestroyed()) {
      tray.setToolTip(nativeText('tray-tip'));
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: nativeText('tray-open'), click: () => { if (mainWindow?.isMinimized()) mainWindow.restore(); mainWindow?.show(); mainWindow?.focus(); } },
        { type: 'separator' },
        { label: nativeText('tray-exit'), click: () => { quitting = true; app.quit(); } },
      ]));
    }
    return true;
  });
  ipcMain.handle('companion:set-continuous-scanning', (event, enabled) => trustedIpc(event) && typeof enabled === 'boolean'
    ? saveScanner.setContinuousScanning(enabled)
    : companionStatus);
  ipcMain.handle('companion:get-profile', (event) => trustedIpc(event) ? discordContext.getProfile(ses) : null);
  ipcMain.handle('companion:get-last-report', (event) => trustedIpc(event) ? lastScanReport : null);
  ipcMain.handle('companion:get-discord-setup', (event) => trustedIpc(event) ? discordContext.getSetup(ses) : null);
  ipcMain.handle('companion:complete-discord-setup', (event, selection) => trustedIpc(event) ? discordContext.completeSetup(ses, selection) : { ok: false, error: 'Недопустимый источник запроса.' });
  ipcMain.handle('companion:discord-login', (event, options) => {
    if (!trustedIpc(event)) return false;
    openLogin(ses, { selectServer: options?.selectServer === true });
    return true;
  });
  ipcMain.handle('window:minimize', (event) => {
    if (!trustedIpc(event) || !mainWindow) return false;
    mainWindow.minimize();
    return true;
  });
  ipcMain.handle('window:toggle-maximize', (event) => {
    if (!trustedIpc(event) || !mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('window:close', (event) => {
    if (!trustedIpc(event) || !mainWindow) return false;
    mainWindow.close();
    return true;
  });
  ipcMain.handle('window:is-maximized', (event) => trustedIpc(event) ? Boolean(mainWindow?.isMaximized()) : false);
  // Closing the window keeps the local companion process alive. Quit is explicit in the tray.
  const trayImage = brandIcon();
  tray = new Tray(trayImage);
  tray.setToolTip(nativeText('tray-tip'));
  const trayMenu = Menu.buildFromTemplate([
    { label: nativeText('tray-open'), click: () => { if (mainWindow?.isMinimized()) mainWindow.restore(); mainWindow?.show(); mainWindow?.focus(); } },
    { type: 'separator' },
    { label: nativeText('tray-exit'), click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(trayMenu);
  tray.on('double-click', () => { if (mainWindow?.isMinimized()) mainWindow.restore(); mainWindow?.show(); mainWindow?.focus(); });
  ses.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'clipboard-sanitized-write'));
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
  ses.protocol.handle('app', async (request) => {
    if (!trustedRequest(request)) return error('Недопустимый источник запроса', 403);
    const u = new URL(request.url);
    const apiRequestId = randomUUID();
    try {
      if (u.pathname.startsWith('/api/v1/assets/')) {
        if (!['GET', 'HEAD'].includes(request.method)) return error('Метод не поддерживается', 405);
        return await fileResponse(ses, path.join(resources, 'static'), u.pathname.slice('/api/v1/assets'.length));
      }
      if (!u.pathname.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(request.method)) return error('Метод не поддерживается', 405);
        if (u.pathname === '/') return await fileResponse(ses, path.join(root, 'dist'), '/index.html');
        try { return await fileResponse(ses, path.join(root, 'dist'), u.pathname); }
        catch (e) { if (e.code !== 'ENOENT') throw e; }
        return await fileResponse(ses, path.join(resources, 'public'), u.pathname);
      }
      if (request.method === 'POST' && u.pathname === '/api/v1/auth/guest') {
        nativeAuth.clear();
        await persistGuest(true);
        return json({ me: guestProfile, message: 'Локальный гостевой доступ' });
      }
      if (u.pathname === '/api/v1/auth/me' && offlineGuest && request.method === 'GET') return json(guestProfile);
      if (request.method === 'POST' && u.pathname === '/api/v1/auth/logout') {
        nativeAuth.clear();
        await persistGuest(false);
        for (const cookie of await ses.cookies.get({ url: SERVER_URL })) {
          await ses.cookies.remove(SERVER_URL + cookie.path, cookie.name);
        }
        return new Response(null, { status: 204 });
      }
      if (request.method === 'GET') {
        const local = await catalog.query(u.pathname + u.search);
        if (local !== undefined) return json(local);
      }
      // Local guest is deliberately incapable of sending privileged server requests.
      if (offlineGuest) return error('Для данных клана войдите через Discord и подключитесь к интернету.', 403);
      const headers = new Headers();
      const policy = sessionRequestPolicy(u.pathname);
      for (const name of ['accept', 'content-type', 'x-locale', 'accept-language', 'range']) {
        const value = request.headers.get(name); if (value) headers.set(name, value);
      }
      const body = ['GET', 'HEAD'].includes(request.method) ? undefined : new Uint8Array(await request.arrayBuffer());
      if (body && body.byteLength > 65 * 1024 * 1024) return error('Слишком большой файл', 413);
      const authorization = nativeAuth.authorization(SERVER_URL + u.pathname + u.search);
      if (authorization) headers.set('Authorization', authorization);
      const canRetryRead = ['GET', 'HEAD'].includes(request.method);
      const upstream = await fetchServerApi(ses, SERVER_URL + u.pathname + u.search, {
        method: request.method, headers, body, credentials: 'include', redirect: 'manual',
      }, {
        timeoutMs: policy.timeout,
        retryTransient: canRetryRead,
        retries: canRetryRead ? API_RETRY_DELAYS_MS.length : 0,
        requestId: apiRequestId,
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        diagnostics?.warn('api.redirect.blocked', {
          requestId: apiRequestId,
          method: request.method,
          route: diagnosticRoute(u.pathname),
          statusCode: upstream.status,
          target: diagnosticUrl(upstream.headers.get('location') ?? '', SERVER_URL),
        });
        return error('Неожиданное перенаправление сервера', 502);
      }
      const responseHeaders = new Headers();
      for (const name of ['content-type', 'content-language', 'content-disposition', 'x-chronum-request-id']) {
        const value = upstream.headers.get(name); if (value) responseHeaders.set(name, value);
      }
      responseHeaders.set('Cache-Control', 'no-store');
      if (upstream.headers.get('content-type')?.includes('application/json') &&
          ['/api/v1/auth/discord/setup', '/api/v1/auth/developer/enter', '/api/v1/auth/dev-token'].includes(u.pathname)) {
        const payload = await upstream.json();
        nativeAuth.capture(u.pathname, request.method, upstream.status, payload);
        return json(rendererAuthResponse(u.pathname, payload), upstream.status);
      }
      return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
    } catch (e) {
      if (u.pathname.startsWith('/api/')) void diagnoseApiConnectivity(ses, apiRequestId);
      if ([400, 404].includes(e.status)) return error(e.message, e.status);
      if (e instanceof URIError || e.message === 'Invalid asset path') return error('Недопустимый путь', 400);
      if (e.code === 'ENOENT') return new Response('Not found', { status: 404 });
      return error('Сайт временно не ответил. Повторите запрос через минуту. Локальные справочники доступны в гостевом режиме.');
    }
  });
  await createWindow(ses);
  void updater.check();
  await saveScanner.watchFolder(saveFolder);
  app.on('activate', () => {
    if (!mainWindow) void createWindow(ses);
    void updater.check();
  });
}).catch(() => { dialog.showErrorBox('Chronum', 'Не удалось запустить приложение. Выполните сборку desktop заново.'); app.quit(); });
app.on('second-instance', () => {
  if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
  void updater?.check(true);
});
app.on('window-all-closed', () => { /* tray keeps the companion and local collection alive */ });
app.on('before-quit', () => {
  quitting = true;
  scanSync?.dispose();
  tray?.destroy();
  saveScanner?.dispose();
  void catalog?.close();
});
