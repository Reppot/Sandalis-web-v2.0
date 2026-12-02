import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const DEFAULT_TIMEOUT_MS = 90_000;
const LOG_LIMIT_CHARS = 512_000;
const STDERR_LIMIT_CHARS = 16_000;

/** Local save discovery and parsing. All persistent state and host services enter through callbacks. */
export function createSaveScanner({
  getHelperPath,
  getTempRoot,
  getSaveFolder,
  setSaveFolder,
  getSaveFile,
  setSaveFile,
  getLastScanReport,
  setLastScanReport,
  getContinuousScanning,
  setContinuousScanningValue,
  getQuitting,
  getDesktopSession,
  getStatus,
  queueSync,
  persistPreferences,
  diagnostics,
  reportFile,
  publishStatus,
  dependencies = {},
}) {
  const fileSystem = {
    mkdir, readFile, readdir, rm, stat, writeFile,
    watch,
    spawn,
    randomUUID,
    path,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    ...dependencies,
  };
  let watcher = null;
  let timer = null;
  let childProcess = null;
  let scanInProgress = false;
  let lastSaveSignature = null;

  async function findLatestSave(folder) {
    const names = await fileSystem.readdir(folder);
    const candidates = await Promise.all(names
      .filter((name) => /_MapData\.sav$/i.test(name))
      .map(async (name) => {
        const file = fileSystem.path.join(folder, name);
        try { return { file, info: await fileSystem.stat(file) }; } catch { return null; }
      }));
    return candidates.filter((candidate) => candidate?.info.isFile())
      .sort((left, right) => right.info.mtimeMs - left.info.mtimeMs)[0] ?? null;
  }

  async function processSaveFile(file, signature, force = false) {
    if (scanInProgress || !file || getQuitting() || (!getContinuousScanning() && !force)) return;
    scanInProgress = true;
    const startedAt = Date.now();
    let fileSize = null;
    try { fileSize = (await fileSystem.stat(file)).size; } catch { /* The parser reports the useful read error. */ }
    diagnostics?.info('scan.started', { fileSize, scannerTimeoutMs: DEFAULT_TIMEOUT_MS });
    publishStatus({
      state: 'processing', folder: getSaveFolder(), fileName: fileSystem.path.basename(file),
      message: 'Читаю MapData.sav локально…',
    });

    const helper = getHelperPath();
    const tempDir = fileSystem.path.join(getTempRoot(), `chronum-scan-${fileSystem.randomUUID()}`);
    const output = fileSystem.path.join(tempDir, 'processed-scan.json');
    let logs = '';
    let stderr = '';
    try {
      await fileSystem.mkdir(tempDir, { recursive: true });
      await fileSystem.stat(helper);
      await new Promise((resolve, reject) => {
        const child = fileSystem.spawn(helper, ['sav', '--file', file, '--once', '--output', output], {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          // Keep the parser's temporary extraction and JSON output in one app-owned folder.
          env: {
            ...process.env,
            TEMP: tempDir,
            TMP: tempDir,
            TMPDIR: tempDir,
            FS_OUTPUT__HANDLERS: '[]',
          },
        });
        childProcess = child;
        child.stdout.on('data', (chunk) => {
          if (logs.length < LOG_LIMIT_CHARS) logs += chunk.toString().slice(0, LOG_LIMIT_CHARS - logs.length);
        });
        child.stderr.on('data', (chunk) => {
          const text = chunk.toString();
          if (logs.length < LOG_LIMIT_CHARS) logs += text.slice(0, LOG_LIMIT_CHARS - logs.length);
          if (stderr.length < STDERR_LIMIT_CHARS) stderr += text.slice(0, STDERR_LIMIT_CHARS - stderr.length);
        });
        child.once('error', reject);
        child.once('close', (code) => {
          if (childProcess === child) childProcess = null;
          fileSystem.clearTimeout(timeout);
          diagnostics?.info('scan.helper.closed', { exitCode: code, durationMs: Date.now() - startedAt });
          code === 0 ? resolve() : reject(new Error(`fs-sav завершился с кодом ${code}`));
        });
        const timeout = fileSystem.setTimeout(() => {
          diagnostics?.error('scan.helper.timeout', {
            timeoutMs: DEFAULT_TIMEOUT_MS,
            durationMs: Date.now() - startedAt,
          });
          child.kill();
          reject(new Error('Сканер не завершился за 90 секунд.'));
        }, DEFAULT_TIMEOUT_MS);
      });

      if (stderr.trim()) {
        diagnostics?.warn('scan.helper.stderr', {
          stderrBytes: Buffer.byteLength(stderr),
          stderrLineCount: stderr.trim().split(/\r?\n/).length,
          containsError: /error|exception|failed|ошибка|сбой/i.test(stderr),
        });
      }
      if ((!getContinuousScanning() && !force) || getQuitting()) return;

      let stockpiles = [];
      try {
        const payload = JSON.parse(await fileSystem.readFile(output, 'utf8'));
        stockpiles = Array.isArray(payload) ? payload : (payload.stockpiles ?? []);
      } catch (failure) {
        if (failure.code !== 'ENOENT' && !(failure instanceof SyntaxError)) throw failure;
      }
      const incomplete = [...new Map([...logs.matchAll(
        /fs-sav:\s+([A-Za-z0-9_-]{1,100})\s+at\s+([A-Za-z0-9_-]{1,100})\s+skipped: the game had no details for it/gi,
      )].map((match) => [`${match[1]}:${match[2]}`, { type: match[1], hex: match[2] }])).values()];
      const incompleteCount = [...logs.matchAll(/skipped: the game had no details for it/gi)].length;
      lastSaveSignature = signature;
      const report = {
        processedAt: new Date().toISOString(),
        fileName: fileSystem.path.basename(file),
        stockpiles,
        incomplete,
        incompleteCount,
        total: stockpiles.length + incompleteCount,
      };
      setLastScanReport(report);
      await fileSystem.writeFile(reportFile, JSON.stringify(report), 'utf8');
      diagnostics?.info('scan.completed', {
        stockpileCount: stockpiles.length,
        incompleteCount,
        durationMs: Date.now() - startedAt,
      });
      publishStatus({
        state: incompleteCount ? 'partial' : 'ready',
        folder: getSaveFolder(),
        fileName: fileSystem.path.basename(file),
        stockpiles,
        incomplete,
        incompleteCount,
        message: incompleteCount
          ? `Распознано складов: ${stockpiles.length}. Ещё ${incompleteCount} закреплённых объектов без доступных деталей — они не считаются пустыми.`
          : `Обработка завершена. Найдено складов: ${stockpiles.length}.`,
        processedAt: report.processedAt,
      });
      void queueSync(getDesktopSession(), report);
    } catch (failure) {
      diagnostics?.error('scan.failed', {
        code: failure.code ?? null,
        error: failure.message,
        durationMs: Date.now() - startedAt,
      });
      if ((!getContinuousScanning() && !force) || getQuitting()) return;
      const helperAvailable = await fileSystem.stat(helper).then((info) => info.isFile()).catch(() => false);
      const fileAvailable = await fileSystem.stat(file).then((info) => info.isFile()).catch(() => false);
      const errorCode = !helperAvailable ? 'processor-missing' : !fileAvailable ? 'file-unavailable' : 'read-failed';
      publishStatus({
        state: 'error', folder: getSaveFolder(), fileName: fileSystem.path.basename(file), errorCode,
        message: errorCode === 'processor-missing' ? 'Локальный обработчик fs.exe не найден.'
          : errorCode === 'file-unavailable' ? 'Выбранный MapData.sav недоступен.'
            : `Не удалось прочитать сохранение: ${failure.message}`,
      });
    } finally {
      await fileSystem.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      scanInProgress = false;
    }
  }

  async function poll() {
    const folder = getSaveFolder();
    const selectedFile = getSaveFile();
    if (!getContinuousScanning() || !folder || getQuitting() || scanInProgress) return;
    try {
      const candidate = selectedFile
        ? { file: selectedFile, info: await fileSystem.stat(selectedFile) }
        : await findLatestSave(folder);
      if (!candidate) {
        publishStatus({
          state: 'error', folder, fileName: null, errorCode: 'file-missing',
          stockpiles: [], incompleteCount: 0, processedAt: null, message: 'MapData.sav не найден.',
        });
        return;
      }
      const signature = `${candidate.file}:${candidate.info.size}:${candidate.info.mtimeMs}`;
      if (signature !== lastSaveSignature) await processSaveFile(candidate.file, signature);
    } catch (failure) {
      const missing = failure.code === 'ENOENT';
      const errorCode = missing ? (selectedFile ? 'file-unavailable' : 'file-missing') : 'read-failed';
      publishStatus({
        state: 'error', folder, fileName: null, stockpiles: [], incompleteCount: 0,
        processedAt: null, errorCode,
        message: missing
          ? selectedFile
            ? 'Выбранный MapData.sav недоступен. Нажмите «Найти файл» и укажите актуальное сохранение.'
            : 'Автопоиск не нашёл MapData.sav. Нажмите «Найти файл», чтобы указать его вручную.'
          : `Не удалось прочитать сохранение: ${failure.message}. Выберите файл вручную.`,
      });
    }
  }

  async function watchFolder(folder) {
    lastSaveSignature = null;
    watcher?.close();
    watcher = null;
    if (timer) fileSystem.clearInterval(timer);
    timer = null;
    publishStatus({
      state: 'waiting', folder, fileName: null, stockpiles: [], incompleteCount: 0,
      message: 'Ищу последнее сохранение Foxhole…',
    });
    if (!getContinuousScanning()) {
      publishStatus({ state: 'paused', message: 'Постоянное сканирование выключено. Включите его, чтобы следить за обновлениями MapData.sav.' });
    } else if (folder) {
      try { watcher = fileSystem.watch(folder, () => { void poll(); }); } catch { watcher = null; }
      timer = fileSystem.setInterval(() => { void poll(); }, 2500);
      await poll();
    }
    return getStatus();
  }

  async function clearAbandonedTemps() {
    const tempRoot = getTempRoot();
    for (const entry of await fileSystem.readdir(tempRoot, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || !entry.name.startsWith('chronum-scan-')) continue;
      await fileSystem.rm(fileSystem.path.join(tempRoot, entry.name), { recursive: true, force: true }).catch(() => {});
    }
  }

  async function setContinuousScanning(enabled) {
    setContinuousScanningValue(enabled);
    await persistPreferences({ continuousScanning: enabled });
    if (!enabled) {
      watcher?.close();
      watcher = null;
      if (timer) fileSystem.clearInterval(timer);
      timer = null;
      publishStatus({ state: 'paused', message: 'Автосканирование выключено. Сохранение и предыдущий отчёт не изменены.' });
      return getStatus();
    }
    return watchFolder(getSaveFolder());
  }

  async function scanNow() {
    const folder = getSaveFolder();
    const selectedFile = getSaveFile();
    if (getQuitting() || scanInProgress || !folder) return getStatus();
    try {
      const candidate = selectedFile
        ? { file: selectedFile, info: await fileSystem.stat(selectedFile) }
        : await findLatestSave(folder);
      if (!candidate) {
        publishStatus({ state: 'error', folder, fileName: null, errorCode: 'file-missing', message: 'MapData.sav не найден.' });
        return getStatus();
      }
      const signature = `${candidate.file}:${candidate.info.size}:${candidate.info.mtimeMs}`;
      await processSaveFile(candidate.file, signature, true);
    } catch (failure) {
      const missing = failure.code === 'ENOENT';
      publishStatus({
        state: 'error', folder, fileName: selectedFile ? fileSystem.path.basename(selectedFile) : null,
        errorCode: missing ? (selectedFile ? 'file-unavailable' : 'file-missing') : 'read-failed',
        message: missing ? 'Выбранный MapData.sav недоступен.' : `Не удалось прочитать сохранение: ${failure.message}`,
      });
    }
    return getStatus();
  }

  async function chooseSaveFile(file) {
    if (!/_MapData\.sav$/i.test(fileSystem.path.basename(file))) {
      publishStatus({
        state: 'error', folder: fileSystem.path.dirname(file), fileName: fileSystem.path.basename(file),
        errorCode: 'wrong-file-type', message: 'Выберите файл Foxhole с именем *_MapData.sav.',
      });
      return getStatus();
    }
    setSaveFile(file);
    setSaveFolder(fileSystem.path.dirname(file));
    await persistPreferences({ saveFolder: getSaveFolder(), saveFile: getSaveFile() });
    return watchFolder(getSaveFolder());
  }

  async function persistSync(report, sync) {
    const current = getLastScanReport();
    if (current?.processedAt === report.processedAt) {
      const updated = { ...current, sync };
      setLastScanReport(updated);
      await fileSystem.writeFile(reportFile, JSON.stringify(updated), 'utf8').catch(() => {});
    }
    publishStatus({ sync });
  }

  function dispose() {
    watcher?.close();
    watcher = null;
    if (timer) fileSystem.clearInterval(timer);
    timer = null;
    childProcess?.kill();
    childProcess = null;
  }

  return {
    clearAbandonedTemps,
    chooseSaveFile,
    dispose,
    get inProgress() { return scanInProgress; },
    persistSync,
    poll,
    scanNow,
    setContinuousScanning,
    watchFolder,
  };
}
