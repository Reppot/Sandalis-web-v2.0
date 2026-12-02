import { spawnSync } from 'node:child_process';

const WINDOWS_LANGUAGE_IDS = new Map([
  [0x09, 'en'], [0x22, 'uk'], [0x19, 'ru'], [0x07, 'de'], [0x15, 'pl'],
  [0x0c, 'fr'], [0x0a, 'es'], [0x16, 'pt'], [0x05, 'cs'], [0x04, 'zh'],
]);

export const SUPPORTED_LOCALES = new Set(['cs', 'de', 'en', 'es', 'fr', 'pl', 'pt', 'ru', 'uk', 'zh']);

export function localeFromTag(value) {
  const language = String(value ?? '').toLowerCase().split(/[-_]/)[0];
  if (language === 'be') return 'ru';
  if (language === 'sk') return 'cs';
  return SUPPORTED_LOCALES.has(language) ? language : 'en';
}

export function defaultLocaleFromSystem({ platform = process.platform, locale = 'en' } = {}) {
  if (platform === 'win32') {
    // Read, but never change, the current Windows user's primary keyboard layout.
    const result = spawnSync('reg.exe', ['query', 'HKCU\\Keyboard Layout\\Preload'], {
      encoding: 'utf8', windowsHide: true, timeout: 1500,
    });
    const layoutId = String(result.stdout ?? '').match(/REG_SZ\s+([0-9a-f]{8})/i)?.[1];
    if (layoutId) {
      const windowsLanguageId = Number.parseInt(layoutId.slice(-4), 16) & 0x03ff;
      const language = WINDOWS_LANGUAGE_IDS.get(windowsLanguageId);
      if (language) return language;
    }
  }
  return localeFromTag(locale);
}
