import { createHash } from 'node:crypto';

const MAX_STOCKPILES = 200;
const MAX_ITEMS_PER_STOCKPILE = 2_000;
const MAX_TEXT_LENGTHS = { name: 80, type: 64, faction: 32, hex: 64, town: 80, code: 64 };

export class InvalidScanPayloadError extends Error {
  constructor(path, reason) {
    super(`Invalid processed scan at ${path}: ${reason}`);
    this.name = 'InvalidScanPayloadError';
    this.path = path;
    this.reason = reason;
  }
}

function reject(path, reason) {
  throw new InvalidScanPayloadError(path, reason);
}

function text(value, path, maxLength, { allowNull = false } = {}) {
  if (value === null && allowNull) return null;
  if (typeof value !== 'string' || value.trim().length === 0) reject(path, 'required-text');
  if (Array.from(value).length > maxLength) reject(path, 'text-too-long');
  return value;
}

function optionalText(value, path, maxLength) {
  if (value == null) return null;
  if (typeof value !== 'string') reject(path, 'invalid-text');
  if (Array.from(value).length > maxLength) reject(path, 'text-too-long');
  return value;
}

function coordinate(value, path) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    reject(path, 'coordinate-out-of-range');
  }
  return value;
}

function normalizeStockpile(stockpile, index) {
  const path = `stockpiles[${index}]`;
  if (!stockpile || typeof stockpile !== 'object' || Array.isArray(stockpile)) reject(path, 'invalid-object');

  const name = text(stockpile.name, `${path}.name`, MAX_TEXT_LENGTHS.name);
  const type = text(stockpile.type, `${path}.type`, MAX_TEXT_LENGTHS.type);
  const hex = text(stockpile.hex, `${path}.hex`, MAX_TEXT_LENGTHS.hex);
  const town = optionalText(stockpile.town, `${path}.town`, MAX_TEXT_LENGTHS.town);
  const faction = optionalText(stockpile.faction, `${path}.faction`, MAX_TEXT_LENGTHS.faction);
  const coords = stockpile.coords;
  if (!coords || typeof coords !== 'object' || Array.isArray(coords)) reject(`${path}.coords`, 'invalid-object');
  if (!Array.isArray(stockpile.items)) reject(`${path}.items`, 'missing-array');
  if (stockpile.items.length > MAX_ITEMS_PER_STOCKPILE) reject(`${path}.items`, 'too-many-items');

  const items = stockpile.items.map((item, itemIndex) => {
    const itemPath = `${path}.items[${itemIndex}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) reject(itemPath, 'invalid-object');
    const code = text(item.code, `${itemPath}.code`, MAX_TEXT_LENGTHS.code).trim();
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 1_000_000) {
      reject(`${itemPath}.quantity`, 'quantity-out-of-range');
    }
    if (typeof item.crated !== 'boolean') reject(`${itemPath}.crated`, 'invalid-boolean');
    return { item_code: code, quantity: item.quantity, crated: item.crated };
  }).sort((left, right) => left.item_code.localeCompare(right.item_code)
    || Number(left.crated) - Number(right.crated));

  return {
    name,
    type,
    faction,
    hex,
    town,
    coords: {
      x: coordinate(coords.x, `${path}.coords.x`),
      y: coordinate(coords.y, `${path}.coords.y`),
    },
    items,
  };
}

/**
 * Convert the local parser report into the complete API replacement payload.
 * This deliberately rejects malformed rows instead of filtering them: the API
 * replaces the item list for every included stockpile atomically.
 */
export function prepareScanUpload(report) {
  if (!Array.isArray(report?.stockpiles)) reject('stockpiles', 'missing-array');
  if (report.stockpiles.length > MAX_STOCKPILES) reject('stockpiles', 'too-many-stockpiles');
  if (typeof report.processedAt !== 'string' || !Number.isFinite(Date.parse(report.processedAt))) {
    reject('processedAt', 'invalid-timestamp');
  }

  const stockpiles = report.stockpiles.map(normalizeStockpile)
    .sort((left, right) => left.hex.localeCompare(right.hex)
      || left.type.localeCompare(right.type)
      || left.coords.x - right.coords.x
      || left.coords.y - right.coords.y);
  const identities = new Set();
  for (const stockpile of stockpiles) {
    const identity = [stockpile.type.trim().toLowerCase(), stockpile.hex.trim().toLowerCase(),
      stockpile.coords.x.toFixed(4), stockpile.coords.y.toFixed(4)].join('|');
    if (identities.has(identity)) reject('stockpiles', 'duplicate-stockpile-identity');
    identities.add(identity);
  }
  const canonical = JSON.stringify({ version: 1, stockpiles });
  const hash = createHash('sha256').update(canonical).digest('hex');
  const body = JSON.stringify({ version: 1, scanned_at: report.processedAt, stockpiles });
  return { stockpiles, hash, body };
}
