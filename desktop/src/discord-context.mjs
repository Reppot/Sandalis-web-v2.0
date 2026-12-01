/**
 * Discord account, clan selection, and profile API boundary for the desktop shell.
 * Transport/auth stay injected so the service is easy to replace and reason about.
 */
export function createDiscordContextService({
  serverUrl,
  apiWarmupTimeoutMs,
  retryDelaysMs,
  fetchApi,
  authorizationFor,
  captureAuth,
  persistGuest,
  isOfflineGuest,
  diagnostics,
}) {
  function discordImage(value, directory) {
    if (typeof value !== 'string') return null;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.hostname === 'cdn.discordapp.com' && url.pathname.startsWith(`/${directory}/`) ? url.href : null;
    } catch { return null; }
  }

  async function getProfile(ses) {
    if (isOfflineGuest()) return null;
    try {
      const headers = new Headers();
      const authorization = authorizationFor(serverUrl + '/api/v1/auth/me');
      if (authorization) headers.set('Authorization', authorization);
      const response = await fetchApi(ses, serverUrl + '/api/v1/auth/me', { headers }, {
        timeoutMs: apiWarmupTimeoutMs, retryTransient: true, retries: retryDelaysMs.length,
      });
      if (response.status === 401 || response.status === 403) return null;
      if (!response.ok) return undefined;
      const me = await response.json();
      if (me.subject_type !== 'user') return null;
      const level = me.role === 'owner' ? 'owner'
        : me.role === 'admin' ? 'high'
          : me.role === 'officer' ? 'medium'
            : me.role === 'member' ? 'basic'
              : (Array.isArray(me.scopes) && me.scopes.some((scope) => scope !== 'catalog:read')) ? 'custom' : 'guest';
      let clanName = typeof me.clan_id === 'string' ? me.clan_id : '';
      let clanAvatarUrl = null;
      try {
        const clanHeaders = new Headers();
        if (authorization) clanHeaders.set('Authorization', authorization);
        const clanResponse = await fetchApi(ses, serverUrl + '/api/v1/clan/profile', { headers: clanHeaders }, {
          timeoutMs: apiWarmupTimeoutMs, retryTransient: true, retries: retryDelaysMs.length,
        });
        if (clanResponse.ok) {
          const clan = await clanResponse.json();
          clanName = typeof clan.name === 'string' ? clan.name : clanName;
          clanAvatarUrl = discordImage(clan.icon_url, 'icons');
        }
      } catch { /* Keep the clan ID when the profile endpoint is temporarily offline. */ }
      return {
        displayName: typeof me.display_name === 'string' ? me.display_name : me.user_id,
        avatarUrl: discordImage(me.avatar_url, 'avatars'),
        clanId: typeof me.clan_id === 'string' ? me.clan_id : '',
        clanName,
        clanAvatarUrl,
        level,
      };
    } catch { return undefined; }
  }

  async function getCurrentClanId(ses) {
    if (isOfflineGuest()) return null;
    try {
      const endpoint = serverUrl + '/api/v1/auth/me';
      const headers = new Headers();
      const authorization = authorizationFor(endpoint);
      if (authorization) headers.set('Authorization', authorization);
      const response = await fetchApi(ses, endpoint, { headers }, {
        timeoutMs: apiWarmupTimeoutMs, retryTransient: true, retries: retryDelaysMs.length,
      });
      if (!response.ok) return null;
      const me = await response.json();
      return me.subject_type === 'user' && typeof me.clan_id === 'string' ? me.clan_id : null;
    } catch { return null; }
  }

  async function getSetup(ses) {
    if (isOfflineGuest()) return null;
    try {
      const response = await fetchApi(ses, serverUrl + '/api/v1/auth/discord/setup', {
        headers: { Accept: 'application/json' },
      }, { timeoutMs: apiWarmupTimeoutMs, retryTransient: true, retries: retryDelaysMs.length });
      if (!response.ok) {
        diagnostics?.warn('auth.server-setup.load.failed', { statusCode: response.status });
        return null;
      }
      const setup = await response.json();
      const text = (value, max = 120) => typeof value === 'string' ? value.slice(0, max) : '';
      return {
        displayName: text(setup.display_name),
        guilds: Array.isArray(setup.guilds) ? setup.guilds.slice(0, 100).map((guild) => ({
          id: text(guild.id, 32), name: text(guild.name), iconUrl: discordImage(guild.icon_url, 'icons'),
          clanId: text(guild.clan_id, 64), clanName: text(guild.clan_name),
        })) : [],
        joins: Array.isArray(setup.joins) ? setup.joins.slice(0, 100).map((join) => ({
          clanId: text(join.clan_id, 64), name: text(join.name), iconUrl: discordImage(join.icon_url, 'icons'),
          level: ['basic', 'medium', 'high'].includes(join.level) ? join.level : 'basic',
          roles: Array.isArray(join.roles) ? join.roles.slice(0, 24).map((role) => text(role.name, 64)) : [],
        })) : [],
        memberships: Array.isArray(setup.memberships) ? setup.memberships.slice(0, 100).map((membership) => ({
          clanId: text(membership.clan_id, 64), clanName: text(membership.clan_name), role: text(membership.role, 32),
        })) : [],
      };
    } catch { return null; }
  }

  async function completeSetup(ses, selection) {
    const keys = ['guildId', 'clanId', 'joinClanId'].filter((key) => Object.hasOwn(selection ?? {}, key));
    if (keys.length !== 1) return { ok: false, error: 'Выберите один сервер или клан из списка.' };
    const key = keys[0];
    const value = selection[key];
    if (typeof value !== 'string' || value.length < 1 || value.length > 64 || !/^[A-Za-z0-9_-]+$/.test(value)) {
      return { ok: false, error: 'Вариант выбора сервера некорректен. Обновите список и попробуйте снова.' };
    }
    const fields = { guildId: 'guild_id', clanId: 'clan_id', joinClanId: 'join_clan_id' };
    const endpoint = serverUrl + '/api/v1/auth/discord/setup';
    try {
      const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/json' });
      const authorization = authorizationFor(endpoint);
      if (authorization) headers.set('Authorization', authorization);
      const response = await fetchApi(ses, endpoint, {
        method: 'POST', headers, body: JSON.stringify({ [fields[key]]: value }),
      }, { timeoutMs: apiWarmupTimeoutMs });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        diagnostics?.warn('auth.server-setup.submit.failed', { statusCode: response.status });
        return { ok: false, error: 'Сервер не применил этот выбор. Обновите список и попробуйте ещё раз.' };
      }
      captureAuth('/api/v1/auth/discord/setup', 'POST', response.status, payload);
      await persistGuest(false);
      return { ok: true };
    } catch { return { ok: false, error: 'Не удалось связаться с сервером. Проверьте подключение и повторите выбор.' }; }
  }

  return { getProfile, getCurrentClanId, getSetup, completeSetup };
}
\n