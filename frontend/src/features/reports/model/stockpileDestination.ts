export interface StockpileOption {
  id: string;
  name: string;
}

export interface StockpileDestination {
  stockpile?: string | null;
  stockpile_id?: string | null;
}

/** Resolve a report destination without guessing when display names are duplicated. */
export function defaultStockpileSelection(
  stockpiles: readonly StockpileOption[],
  destination: StockpileDestination,
): string {
  if (destination.stockpile_id) {
    return stockpiles.find((stockpile) => stockpile.id === destination.stockpile_id)?.id ?? "";
  }

  if (destination.stockpile) {
    const matches = stockpiles.filter((stockpile) => stockpile.name === destination.stockpile);
    if (matches.length === 1) return matches[0].id;
  }

  return stockpiles.length === 0 ? "other" : "";
}
