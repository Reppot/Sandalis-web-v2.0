"use client";

import * as React from "react";
import { setApiLocale } from "@/shared/api/client";
import { en } from "@/shared/i18n/messages/en";
import { ru, type MessageKey } from "@/shared/i18n/messages/ru";
import { STORAGE_KEYS } from "@/shared/lib/storage";
import type { TimeUnits } from "@/shared/lib/time";

export type Locale = "ru" | "en" | "uk" | "de" | "pl" | "fr" | "es" | "pt" | "cs" | "zh";
export type { MessageKey };

/** Языки интерфейса: самоназвание и короткий код для переключателя. */
export const LOCALES: { code: Locale; label: string; flag: string }[] = [
  { code: "ru", label: "Русский", flag: "RU" },
  { code: "en", label: "English", flag: "EN" },
  { code: "uk", label: "Українська", flag: "UA" },
  { code: "de", label: "Deutsch", flag: "DE" },
  { code: "pl", label: "Polski", flag: "PL" },
  { code: "fr", label: "Français", flag: "FR" },
  { code: "es", label: "Español", flag: "ES" },
  { code: "pt", label: "Português (Brasil)", flag: "BR" },
  { code: "cs", label: "Čeština", flag: "CZ" },
  { code: "zh", label: "简体中文", flag: "中文" },
];

type Dictionary = Partial<Record<MessageKey, string>>;
type LazyLocale = Exclude<Locale, "ru" | "en">;

const LOAD_DICTIONARY: Record<LazyLocale, () => Promise<Dictionary>> = {
  uk: async () => (await import("@/shared/i18n/messages/uk")).uk,
  de: async () => (await import("@/shared/i18n/messages/de")).de,
  pl: async () => (await import("@/shared/i18n/messages/pl")).pl,
  fr: async () => (await import("@/shared/i18n/messages/fr")).fr,
  es: async () => (await import("@/shared/i18n/messages/es")).es,
  pt: async () => (await import("@/shared/i18n/messages/pt")).pt,
  cs: async () => (await import("@/shared/i18n/messages/cs")).cs,
  zh: async () => (await import("@/shared/i18n/messages/zh")).zh,
};
const DATE_LOCALE: Record<Locale, string> = {
  ru: "ru-RU", en: "en-GB", uk: "uk-UA", de: "de-DE", pl: "pl-PL", fr: "fr-FR", es: "es-ES", pt: "pt-BR", cs: "cs-CZ", zh: "zh-CN",
};
const CODES = new Set<string>(LOCALES.map((l) => l.code));

export type Params = Record<string, string | number>;
export type Translate = (key: MessageKey, params?: Params) => string;

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && CODES.has(value);
}

function format(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
}

/** Язык браузера → язык интерфейса: белорусский → ru, словацкий → cs, португальский → pt-BR; неизвестный → en. */
function browserLocale(): Locale {
  const tag = (typeof navigator !== "undefined" ? navigator.language : "ru").toLowerCase();
  const primary = tag.split("-")[0];
  if (primary === "be") return "ru";
  if (primary === "sk") return "cs";
  return isLocale(primary) ? primary : "en";
}

function storedLocale(): Locale | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEYS.locale);
    return isLocale(value) ? value : null;
  } catch {
    return null;
  }
}

/** The desktop shell passes its chosen locale to the embedded website section. */
function desktopSectionLocale(): Locale | null {
  if (typeof window === "undefined") return null;
  const path = window.location.pathname.toLowerCase();
  if (path !== "/section.html" && !path.startsWith("/desktop-section")) return null;
  const value = new URLSearchParams(window.location.search).get("chronumLocale");
  return isLocale(value) ? value : null;
}

interface I18nContextValue {
  locale: Locale;
  t: Translate;
  /** Явный выбор пользователя: запоминается в браузере (и, если передан onPersist, в профиле). */
  setLocale: (locale: Locale) => void;
  /** Язык из профиля сервера применяется, только если в браузере нет явного выбора. */
  adoptProfileLocale: (locale: string | null | undefined) => void;
  dateLocale: string;
}

const fallbackT: Translate = (key, params) => format(ru[key] ?? key, params);
const I18nContext = React.createContext<I18nContextValue>({
  locale: "ru",
  t: fallbackT,
  setLocale: () => {},
  adoptProfileLocale: () => {},
  dateLocale: DATE_LOCALE.ru,
});

export const I18nProvider: React.FC<React.PropsWithChildren> = ({ children }) => {
  const [locale, setLocaleState] = React.useState<Locale>("ru");
  const [dictionary, setDictionary] = React.useState<Dictionary>(ru);
  const [dictionaryLocale, setDictionaryLocale] = React.useState<Locale>("ru");

  React.useEffect(() => {
    setLocaleState(desktopSectionLocale() ?? storedLocale() ?? browserLocale());
  }, []);

  React.useEffect(() => {
    let active = true;
    const fallback = locale === "ru" ? ru : en;
    setDictionary(fallback);
    setDictionaryLocale(locale === "ru" ? "ru" : "en");

    if (locale === "ru" || locale === "en") return () => { active = false; };

    void LOAD_DICTIONARY[locale]().then((loaded) => {
      if (!active) return;
      setDictionary(loaded);
      setDictionaryLocale(locale);
    }).catch(() => {
      // Keep English as the stable fallback if a locale chunk cannot be loaded.
    });
    return () => { active = false; };
  }, [locale]);

  React.useEffect(() => {
    const syncLocale = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEYS.locale) return;
      setLocaleState(isLocale(event.newValue) ? event.newValue : browserLocale());
    };
    window.addEventListener("storage", syncLocale);
    return () => window.removeEventListener("storage", syncLocale);
  }, []);

  React.useEffect(() => {
    setApiLocale(locale);
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = React.useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(STORAGE_KEYS.locale, next);
    } catch {
      // приватный режим — выбор живёт до перезагрузки
    }
  }, []);

  const adoptProfileLocale = React.useCallback((value: string | null | undefined) => {
    if (isLocale(value) && !storedLocale()) setLocaleState(value);
  }, []);

  const value = React.useMemo<I18nContextValue>(() => {
    const dict = dictionaryLocale === locale ? dictionary : locale === "ru" ? ru : en;
    return {
      locale,
      // нет перевода — английский, а для него — русский оригинал
      t: (key, params) => format(dict[key] ?? en[key] ?? ru[key] ?? key, params),
      setLocale,
      adoptProfileLocale,
      dateLocale: DATE_LOCALE[locale],
    };
  }, [locale, dictionary, dictionaryLocale, setLocale, adoptProfileLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  return React.useContext(I18nContext);
}

/** Сокращение для компонентов, которым нужен только перевод. */
export function useT(): Translate {
  return React.useContext(I18nContext).t;
}

/**
 * Выбор перевода записи контента из БД: payload.i18n[locale] поверх русского оригинала;
 * нет перевода на этот язык — английский. Нужен и вне React (экспорт PNG), поэтому — чистая функция.
 */
export function localized<P extends object>(payload: P, locale: Locale): P {
  if (locale === "ru") return payload;
  const i18n = (payload as { i18n?: Partial<Record<Locale, Partial<P>>> }).i18n;
  const tr = i18n?.[locale] ?? i18n?.en;
  return tr ? { ...payload, ...tr } : payload;
}

/** Буквы единиц времени на текущем языке — для formatCountdown/formatDuration. */
export function timeUnits(t: Translate): TimeUnits {
  return { d: t("time.d"), h: t("time.h"), m: t("time.m"), s: t("time.s") };
}
