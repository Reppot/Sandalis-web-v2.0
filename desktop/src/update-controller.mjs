import os from 'node:os';
import path from 'node:path';
import { rm } from 'node:fs/promises';
import updaterModule from 'electron-updater';
import { diagnosticErrorDetails } from './diagnostics.mjs';

const { autoUpdater } = updaterModule;
const UPDATE_CHECK_COOLDOWN_MS = 15 * 60 * 1000;
const UPDATE_RETRY_AFTER_ERROR_MS = 60 * 1000;

export function createUpdaterController({ app, diagnostics, isQuitting, setQuitting, onState }) {
  let state = { status: 'idle', currentVersion: app.getVersion() };
  let checkInProgress = false;
  let lastCheckAt = 0;

  const publish = (patch) => {
    state = { ...state, ...patch, currentVersion: app.getVersion() };
    onState?.(state);
    return state;
  };

  function cacheDirectory() {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'chronomancer-desktop-updater');
  }

  function cleanupCompletedDownload() {
    if (!process.argv.includes('--updated')) return;
    const pendingDirectory = path.join(cacheDirectory(), 'pending');
    diagnostics?.info('updater.cache.pending-cleanup.scheduled', { delayMs: 60_000 });
    const timer = setTimeout(() => {
      void rm(pendingDirectory, { recursive: true, force: true }).then(() => {
        diagnostics?.info('updater.cache.pending-cleaned');
      }).catch((failure) => {
        diagnostics?.warn('updater.cache.pending-cleanup.failed', diagnosticErrorDetails(failure));
      });
    }, 60_000);
    timer.unref?.();
  }

  function configure() {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.autoRunAppAfterInstall = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.logger = {
      info: (...args) => diagnostics?.info('updater.log', { level: 'info', message: args.map(String).join(' ').slice(0, 700) }),
      warn: (...args) => diagnostics?.warn('updater.log', { level: 'warn', message: args.map(String).join(' ').slice(0, 700) }),
      error: (...args) => diagnostics?.error('updater.log', { level: 'error', message: args.map(String).join(' ').slice(0, 700) }),
      debug: (...args) => diagnostics?.info('updater.log', { level: 'debug', message: args.map(String).join(' ').slice(0, 700) }),
    };
    autoUpdater.on('checking-for-update', () => {
      diagnostics?.info('update.check.started');
      publish({ status: 'checking' });
    });
    autoUpdater.on('update-available', (info) => {
      diagnostics?.info('update.available', { version: info.version });
      publish({ status: 'available', availableVersion: info.version, releaseDate: info.releaseDate ?? null });
    });
    autoUpdater.on('update-not-available', (info) => {
      diagnostics?.info('update.current', { version: info.version });
      publish({ status: 'current', availableVersion: null });
    });
    autoUpdater.on('download-progress', (progress) => {
      publish({ status: 'downloading', percent: Math.max(0, Math.min(100, Math.round(progress.percent))) });
    });
    autoUpdater.on('update-downloaded', (info) => {
      diagnostics?.info('update.downloaded', { version: info.version });
      publish({ status: 'downloaded', availableVersion: info.version, percent: 100 });
    });
    autoUpdater.on('error', (failure) => {
      diagnostics?.error('update.failed', diagnosticErrorDetails(failure));
      lastCheckAt = Math.max(0, Date.now() - UPDATE_CHECK_COOLDOWN_MS + UPDATE_RETRY_AFTER_ERROR_MS);
      publish({ status: 'error' });
    });
  }

  async function check(force = false) {
    if (!app.isPackaged || checkInProgress || isQuitting()
      || (!force && Date.now() - lastCheckAt < UPDATE_CHECK_COOLDOWN_MS)) return state;
    checkInProgress = true;
    lastCheckAt = Date.now();
    try {
      await autoUpdater.checkForUpdates();
    } catch (failure) {
      diagnostics?.warn('update.check.failed', diagnosticErrorDetails(failure));
      lastCheckAt = Math.max(0, Date.now() - UPDATE_CHECK_COOLDOWN_MS + UPDATE_RETRY_AFTER_ERROR_MS);
      publish({ status: 'error' });
    } finally {
      checkInProgress = false;
    }
    return state;
  }

  async function download() {
    if (state.status !== 'available') return false;
    publish({ status: 'downloading', percent: 0 });
    try {
      await autoUpdater.downloadUpdate();
      return true;
    } catch (failure) {
      diagnostics?.error('update.download.failed', { error: failure?.message ?? 'unknown' });
      publish({ status: 'error' });
      return false;
    }
  }

  function install() {
    if (state.status !== 'downloaded') return false;
    diagnostics?.info('update.install.started', { version: state.availableVersion });
    setQuitting(true);
    autoUpdater.quitAndInstall(false, true);
    return true;
  }

  return {
    get state() { return state; },
    cacheDirectory,
    cleanupCompletedDownload,
    configure,
    check,
    download,
    install,
  };
}
