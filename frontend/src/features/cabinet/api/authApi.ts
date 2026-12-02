import { apiClient, env } from "@/shared";

export interface DeveloperClan {
  id: string;
  name: string;
  icon_url: string | null;
  members: number;
  discord_linked: boolean;
}
import {
  toUserSession,
  type ClanRole,
  type MeReadDto,
  type TokenResponseDto,
  type UserSession,
} from "@/entities/session";

// Сессия целиком в HttpOnly-куке, которую ставит API (Discord callback,
// выбор сервера, гостевой вход, dev-token). Фронт токен не хранит и Bearer не шлёт.

/** Сервер Discord, которым владеет пользователь (выбор сервера клана). */
export interface SetupGuild {
  id: string;
  name: string;
  iconUrl: string | null;
  /** Сервер уже привязан к клану терминала. */
  clanId: string | null;
  clanName: string | null;
}

export interface SetupMembership {
  clanId: string;
  clanName: string;
  role: ClanRole;
}

export type AccessLevel = "basic" | "medium" | "high";

/** Клан сервера, где пользователь участник и командир уже добавил бота. */
export interface SetupJoin {
  clanId: string;
  name: string;
  iconUrl: string | null;
  level: AccessLevel;
  roles: { name: string; color: number; level: AccessLevel }[];
}

export interface DiscordSetup {
  displayName: string;
  avatarUrl: string | null;
  guilds: SetupGuild[];
  joins: SetupJoin[];
  memberships: SetupMembership[];
}

interface DiscordSetupDto {
  display_name: string;
  avatar_url: string | null;
  guilds: { id: string; name: string; icon_url: string | null; clan_id: string | null; clan_name: string | null }[];
  joins: { clan_id: string; name: string; icon_url: string | null; level: AccessLevel; roles: SetupJoin["roles"] }[];
  memberships: { clan_id: string; clan_name: string; role: ClanRole }[];
}

export type ClanFaction = "wardens" | "colonials";
export type SetupChoice = { guildId: string; faction?: ClanFaction } | { clanId: string } | { joinClanId: string };

export const authApi = {
  discordLoginUrl(options: { returnTo?: string } = {}): string {
    const params = new URLSearchParams({ return_to: options.returnTo ?? "/" });
    return `${env.apiUrl}/api/v1/auth/discord/login?${params.toString()}`;
  },

  /** Незавершённый Discord-вход владельца серверов (кука живёт ~15 минут). */
  async getSetup(): Promise<DiscordSetup> {
    const dto = await apiClient.get<DiscordSetupDto>("/api/v1/auth/discord/setup");
    return {
      displayName: dto.display_name,
      avatarUrl: dto.avatar_url,
      guilds: dto.guilds.map((g) => ({ id: g.id, name: g.name, iconUrl: g.icon_url, clanId: g.clan_id, clanName: g.clan_name })),
      joins: (dto.joins ?? []).map((j) => ({ clanId: j.clan_id, name: j.name, iconUrl: j.icon_url, level: j.level, roles: j.roles })),
      memberships: dto.memberships.map((m) => ({ clanId: m.clan_id, clanName: m.clan_name, role: m.role })),
    };
  },

  /** Свой сервер (станете командиром), вступление в клан с ботом или вход в свой клан. */
  async completeSetup(choice: SetupChoice): Promise<UserSession> {
    await apiClient.post<TokenResponseDto>(
      "/api/v1/auth/discord/setup",
      "guildId" in choice ? { guild_id: choice.guildId, ...(choice.faction ? { faction: choice.faction } : {}) } : "joinClanId" in choice ? { join_clan_id: choice.joinClanId } : { clan_id: choice.clanId },
    );
    return this.getMe();
  },

  /** One-time PKCE code used by the separate Chronum Light Windows client. */
  async createDesktopLightHandoff(codeChallenge: string): Promise<{ code: string; expires_in: number }> {
    return apiClient.post<{ code: string; expires_in: number }>("/api/v1/auth/desktop-light/handoff", { code_challenge: codeChallenge });
  },

  async loginAsGuest(): Promise<UserSession> {
    await apiClient.post<TokenResponseDto>("/api/v1/auth/guest");
    return this.getMe();
  },

  async getMe(): Promise<UserSession> {
    const dto = await apiClient.get<MeReadDto>("/api/v1/auth/me");
    return toUserSession(dto);
  },

  /** Язык интерфейса в профиле — тот же выбор на других устройствах и в десктоп-клиенте. */
  async setLocale(locale: string): Promise<void> {
    await apiClient.put<MeReadDto>("/api/v1/auth/me/locale", { locale });
  },

  /** Разработчик сайта: все кланы и вход в любой с правами командира. */
  factionVisibility(): Promise<{ show_both_factions: boolean }> {
    return apiClient.get("/api/v1/content/faction-settings");
  },
  setFactionVisibility(showBothFactions: boolean): Promise<{ show_both_factions: boolean }> {
    return apiClient.put("/api/v1/content/faction-settings", { show_both_factions: showBothFactions });
  },

  /** Разработчик сайта: все кланы и вход в любой с правами командира. */
  developerClans(): Promise<DeveloperClan[]> {
    return apiClient.get<DeveloperClan[]>("/api/v1/auth/developer/clans");
  },
  async enterClan(clanId: string): Promise<void> {
    await apiClient.post<TokenResponseDto>("/api/v1/auth/developer/enter", { clan_id: clanId });
  },
  async logout(): Promise<void> {
    await apiClient.post<void>("/api/v1/auth/logout");
  },

  async loginWithDevToken(input: {
    userId: string;
    clanId: string;
    role?: UserSession["role"];
    displayName?: string;
  }): Promise<UserSession> {
    await apiClient.post<TokenResponseDto>("/api/v1/auth/dev-token", {
      user_id: input.userId,
      clan_id: input.clanId,
      role: input.role ?? "member",
      display_name: input.displayName ?? input.userId,
      upsert: true,
    });
    return this.getMe();
  },
};
