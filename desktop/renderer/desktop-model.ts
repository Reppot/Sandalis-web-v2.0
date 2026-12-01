import type { DesktopLocale, DesktopTab, ScanStatus } from './desktop-types';

export const dateLocale: Record<DesktopLocale, string> = { cs: 'cs-CZ', de: 'de-DE', en: 'en-GB', es: 'es-ES', fr: 'fr-FR', pl: 'pl-PL', pt: 'pt-BR', ru: 'ru-RU', uk: 'uk-UA', zh: 'zh-CN' };
export const labelSource: Record<DesktopTab, string> = {
  companion: 'Компаньон', links: 'Разделы Chronum', report: 'Последний отчёт', tools: 'Инструменты', clan: 'Клан', guide: 'Руководство',
  feedback: 'Обратная связь', mail: 'Почта', support: 'Поддержка', cabinet: 'Настройки',
};
const sections = Object.keys(labelSource).filter((key) => !['companion', 'links', 'report'].includes(key)) as Exclude<DesktopTab, 'companion' | 'links' | 'report'>[];
export const sectionGroups: Array<{ id: 'work' | 'help' | 'contact' | 'profile'; label: string; sections: typeof sections }> = [
  { id: 'work', label: 'Работа', sections: ['tools', 'clan'] },
  { id: 'help', label: 'Справка', sections: ['guide'] },
  { id: 'contact', label: 'Связь', sections: ['mail', 'feedback', 'support'] },
  { id: 'profile', label: 'Профиль', sections: ['cabinet'] },
];
export const sectionDetailSource: Record<Exclude<DesktopTab, 'companion' | 'links' | 'report'>, string> = {
  tools: 'Производственные калькуляторы и рабочие инструменты.', clan: 'Склады, заказы и состояние клана.',
  guide: 'Обучение и справочные материалы Chronum.', feedback: 'Обратная связь команде проекта.',
  mail: 'Уведомления и сообщения аккаунта.', support: 'Помощь и контакты поддержки.', cabinet: 'Профиль и параметры аккаунта.',
};
export const statusNameSource: Record<ScanStatus['state'], string> = {
  waiting: 'Поиск файла', processing: 'Сканирование', ready: 'Готово', partial: 'Есть недоступные детали', error: 'Ошибка сканирования', paused: 'Автосканирование выключено',
};
export const fmt = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '—';
export const stockpileNames: Record<string, string> = {
  RelicBase1: 'Реликтовая база', FortBaseT2: 'Бункерная база · тип T2', FortBaseT3: 'Бункерная база · тип T3',
  Seaport: 'Морской порт', TownBase1: 'Ратуша',
};
export const factionNames: Record<string, string> = { Wardens: 'Вардены', Colonials: 'Колониалы' };
export const hexNames: Record<string, string> = {
  WeatheredExpanseHex: 'Weathered Expanse', SableportHex: 'Sableport', FarranacCoastHex: 'Farranac Coast',
  LochMorHex: 'Loch Mor', UmbralWildwoodHex: 'Umbral Wildwood', KalokaiHex: 'Kalokai',
  WestgateHex: 'Westgate', StonecradleHex: 'Stonecradle',
};
export const readableCode = (value: string) => value.replace(/Hex$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
export const localizedScanMessage = (status: ScanStatus, t: (text: string, params?: Record<string, string | number>) => string) => {
  if (status.state === 'processing') return t('Читаю MapData.sav локально…');
  if (status.state === 'partial') return t('Распознано складов: {n}. Ещё {count} закреплённых объектов без доступных деталей — они не считаются пустыми.', { n: status.stockpiles?.length ?? 0, count: status.incompleteCount ?? 0 });
  if (status.state === 'ready') return t('Обработка завершена. Найдено складов: {n}.', { n: status.stockpiles?.length ?? 0 });
  if (status.state === 'paused') return t('Автосканирование выключено. Сохранение и отчёт не изменены.');
  if (status.state === 'error') {
    const errors: Record<string, string> = {
      'file-missing': 'MapData.sav не найден. Выберите файл или откройте руководство.',
      'file-unavailable': 'Выбранный MapData.sav недоступен. Укажите актуальный файл.',
      'processor-missing': 'Не найден компонент сканирования. Скачайте диагностику и сообщите о проблеме.',
      'wrong-file-type': 'Выбран неверный файл. Нужен MapData.sav.',
      'read-failed': 'Не удалось прочитать MapData.sav. Проверьте файл и повторите сканирование.',
    };
    return t(errors[status.errorCode ?? ''] ?? (status.fileName ? 'Не удалось прочитать MapData.sav. Проверьте файл и повторите сканирование.' : 'MapData.sav не найден. Выберите файл или откройте руководство.'));
  }
  if (status.state === 'waiting') return t('Поиск файла MapData.sav в сохранениях Foxhole.');
  return t(status.message);
};
export const localizedSyncMessage = (sync: ScanStatus['sync'], t: (text: string) => string) => {
  if (!sync) return '';
  const stateDefaults: Record<string, string> = {
    uploading: 'Отправляю обработанные данные складов…', synced: 'Данные синхронизированы с выбранным кланом.',
    'no-clan': 'Выберите сервер Discord для синхронизации.',
    'no-named-stocks': 'В сохранении нет складов с игровыми именами для синхронизации.',
    'invalid-payload': 'Скан содержит неполные данные. Предыдущие данные складов сохранены; повторите сканирование.',
    retrying: 'API временно недоступен. Повторю отправку автоматически.',
    rejected: 'Сервер отклонил данные. Обратитесь в поддержку.',
  };
  return t(stateDefaults[sync.state] ?? 'Статус синхронизации обновлён.');
};

export const displayStockpileName = (stockpile: Record<string, unknown>, t: (text: string) => string) => {
  if (typeof stockpile.name === 'string' && stockpile.name.trim()) return stockpile.name.trim();
  const type = typeof stockpile.type === 'string' ? stockpile.type : '';
  return stockpileNames[type] ? t(stockpileNames[type]) : type ? readableCode(type) : '—';
};
