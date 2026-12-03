import type { WorldMap } from "./map";

/** Resolve selected map assets to whichever War API keys are currently available. */
export function selectedKeysForRegions(
  regions: ReadonlyArray<{ key: string; slug: string }>,
  selectedSlugs: ReadonlySet<string>,
): string[] {
  return regions.filter((region) => selectedSlugs.has(region.slug)).map((region) => region.key).sort();
}

/** Preserve already displayed structures while a same-war overview is unavailable. */
export function keepStaleOverviewItems(previous: WorldMap | null, overview: WorldMap): WorldMap {
  if (
    !previous || previous.war_number === null || previous.war_number !== overview.war_number ||
    previous.phase !== "conquest" || overview.phase !== "conquest" || overview.availability !== "stale"
  ) return overview;
  const items = new Map(previous.regions.map((region) => [region.slug, region.items]));
  return {
    ...overview,
    regions: overview.regions.map((region) => ({ ...region, items: items.get(region.slug) ?? region.items })),
  };
}
