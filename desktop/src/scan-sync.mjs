import { InvalidScanPayloadError, prepareScanUpload } from './scan-contract.mjs';

const API_WARMUP_TIMEOUT_MS = 75_000;

export function createScanSynchronizer({
  serverUrl,
  getCurrentClanId,
  readPreferences,
  writePreferences,
  fetchApi,
  authorizationFor,
  persistSync,
  diagnostics,
  isOfflineGuest,
  isQuitting,
}) {
  let timer = null;
  let attempts = 0;
  let inProgress = false;
  let pending = null;

  function clearPending(scan) {
    if (pending === scan) pending = null;
  }

  async function queue(session, report) {
    if (!Array.isArray(report?.stockpiles)) return;
    if (!session || isOfflineGuest()) {
      await persistSync(report, { state: 'no-clan', message: 'Войдите через Discord и выберите сервер для синхронизации.' });
      return;
    }

    let payload;
    try {
      payload = prepareScanUpload(report);
    } catch (failure) {
      diagnostics?.warn('scan.upload.payload.rejected', {
        invalidPath: failure instanceof InvalidScanPayloadError ? failure.path : 'unknown',
        reason: failure instanceof InvalidScanPayloadError ? failure.reason : 'unexpected-validation-error',
        stockpileCount: report.stockpiles.length,
      });
      await persistSync(report, {
        state: 'invalid-payload',
        message: 'Скан содержит неполные данные. Предыдущие данные складов сохранены; повторите сканирование.',
      });
      return;
    }

    const { stockpiles, hash, body } = payload;
    if (stockpiles.length === 0) {
      await persistSync(report, { state: 'no-named-stocks', message: 'Нет складов с именем из игры для синхронизации.' });
      return;
    }
    diagnostics?.info('scan.upload.prepared', {
      stockpileCount: stockpiles.length,
      itemCount: stockpiles.reduce((total, stockpile) => total + stockpile.items.length, 0),
      payloadBytes: Buffer.byteLength(body),
    });

    const clanId = await getCurrentClanId(session);
    if (!clanId) {
      await persistSync(report, { state: 'no-clan', message: 'Выберите сервер Discord и войдите, чтобы синхронизировать скан.' });
      return;
    }

    const preferences = await readPreferences();
    const hashes = preferences.scanUploadHashes && typeof preferences.scanUploadHashes === 'object'
      ? preferences.scanUploadHashes : {};
    if (hashes[clanId] === hash) {
      await persistSync(report, { state: 'synced', message: 'Изменений нет — данные уже синхронизированы.', clanId });
      return;
    }

    pending = { report, hash, clanId, startedAt: Date.now(), body, session };
    attempts = 0;
    if (timer) clearTimeout(timer);
    timer = null;
    void run(pending);
  }

  async function run(scan) {
    if (!scan || inProgress || isQuitting()) return;
    inProgress = true;
    try {
      await persistSync(scan.report, { state: 'uploading', message: 'Отправляю обработанные склады в API…', clanId: scan.clanId });
      const activeClanId = await getCurrentClanId(scan.session);
      if (activeClanId !== scan.clanId) {
        clearPending(scan);
        await persistSync(scan.report, {
          state: 'no-clan',
          message: 'Активный сервер изменился. Новый скан будет отправлен в выбранный клан.',
          clanId: activeClanId ?? undefined,
        });
        return;
      }

      const endpoint = `${serverUrl}/api/v1/stockpiles/import-scan`;
      const headers = new Headers({ Accept: 'application/json', 'Content-Type': 'application/json' });
      const authorization = authorizationFor(endpoint);
      if (authorization) headers.set('Authorization', authorization);
      const response = await fetchApi(scan.session, endpoint, {
        method: 'POST', headers, body: scan.body,
      }, { timeoutMs: API_WARMUP_TIMEOUT_MS });
      diagnostics?.info('scan.upload.response', {
        statusCode: response.status,
        durationMs: Date.now() - scan.startedAt,
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok) {
        const preferences = await readPreferences();
        const hashes = preferences.scanUploadHashes && typeof preferences.scanUploadHashes === 'object'
          ? preferences.scanUploadHashes : {};
        hashes[scan.clanId] = scan.hash;
        await writePreferences({ ...preferences, scanUploadHashes: hashes });
        clearPending(scan);
        attempts = 0;
        await persistSync(scan.report, {
          state: 'synced', message: result.message || 'Скан синхронизирован с базой клана.',
          clanId: scan.clanId, created: result.created, updated: result.updated,
        });
      } else if ([401, 403, 409, 422].includes(response.status)) {
        clearPending(scan);
        await persistSync(scan.report, {
          state: 'rejected', message: response.status === 401 ? 'Войдите через Discord для синхронизации.'
            : response.status === 403 ? 'У вашей роли нет права загружать содержимое складов.'
              : typeof result?.error?.message === 'string' ? result.error.message : 'Сервер отклонил данные скана.',
          clanId: scan.clanId,
        });
      } else {
        throw new Error(`API returned ${response.status}`);
      }
    } catch (failure) {
      attempts += 1;
      diagnostics?.warn('scan.upload.retry', { attempt: attempts, failure: failure?.message ?? 'unknown' });
      await persistSync(scan.report, {
        state: 'retrying', message: 'API временно недоступен. Повторю отправку позже.', clanId: scan.clanId,
      });
      if (pending === scan && !isQuitting()) {
        const delay = Math.min(300_000, 5_000 * (2 ** Math.min(attempts - 1, 6)));
        timer = setTimeout(() => { timer = null; void run(scan); }, delay);
        timer.unref?.();
      }
    } finally {
      inProgress = false;
      if (pending && pending !== scan && !isQuitting()) void run(pending);
    }
  }

  function dispose() {
    if (timer) clearTimeout(timer);
    timer = null;
    pending = null;
  }

  return { queue, dispose };
}
