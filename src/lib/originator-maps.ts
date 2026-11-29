/**
 * The Originator's maps, priced from poe.watch (app decision: the Originator map
 * row, owner's report of 2026-11-29).
 *
 * A map "Influenced by the Originator's Memories" drops at Tier 16 with more
 * Atlas drops, and sells for many times a plain one (poe.watch, Covens,
 * 2026-11-29: 35c against 2c). poe.ninja lists no row for it: its one
 * `Map (Tier 16)` row pools both. poe.watch lists it apart as "Map (Tier 16.5)"
 * and "Map (Tier 16.5, 8 mods)". This module turns those entries into
 * ninja_prices rows of poe.ninja's Map feed, which the poe 1 refresh adds to
 * poe.ninja's own answer: the Map feed's delisting then keeps them while
 * poe.watch answers and marks them when it doesn't, so the app falls back to
 * the plain tier's price rather than an old one.
 */

import type { NinjaFetchedItem } from "./ninja-types";

/** The slice of a poe.watch /get map entry read here. */
export interface PoeWatchMapItem {
  name: string;
  icon?: string | null;
  mean?: number | null;
  daily?: number | null;
  change?: number | null;
  divine?: number | null;
  sevenDaysHistory?: (number | null)[] | null;
  lowConfidence?: boolean | null;
}

/** poe.watch's names for an Originator map: its tier plus a half, an 8-mod one apart. */
const ORIGINATOR = /^Map \(Tier (\d+)\.5(, 8 mods)?\)$/;

/** poe.watch's daily means as poe.ninja writes a sparkline: each day's % change
 *  from the first day with a price, two decimals, a day without one kept as
 *  null. Empty without a priced day. */
export function sparkOf(history: readonly (number | null | undefined)[] | null | undefined): (number | null)[] {
  const days = (history ?? []).map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null));
  const base = days.find((v): v is number => v != null && v > 0);
  if (base == null) return [];
  return days.map((v) => (v == null ? null : Math.round((v / base - 1) * 10000) / 100));
}

/**
 * poe.watch's Originator map entries as rows of poe.ninja's Map feed: named as
 * poe.watch names them, lower-cased ("map (tier 16.5)"), a `details_id` of
 * their own that poe.ninja's never takes, poe.watch's mean as the price, its
 * daily count as the listings and its lowConfidence as the row's own verdict
 * (app decision 705: poe.watch has no poe.ninja `count`, so the app grades the
 * row on this flag and the listings). An entry without the flag reads as
 * flagged. An entry without a positive mean is left out.
 */
export function originatorMapRows(
  items: readonly PoeWatchMapItem[],
  league: string,
  divineRate: number,
): NinjaFetchedItem[] {
  const rows: NinjaFetchedItem[] = [];
  for (const item of items) {
    const match = ORIGINATOR.exec(item.name ?? "");
    if (!match) continue;
    const mean = item.mean;
    if (typeof mean !== "number" || !(mean > 0)) continue;
    const eight = Boolean(match[2]);
    const spark = sparkOf(item.sevenDaysHistory);
    rows.push({
      game: "poe1",
      league,
      itemName: item.name.toLowerCase(),
      chaosValue: mean,
      divineValue: divineRate > 0 ? mean / divineRate : (item.divine ?? 0),
      listingCount: typeof item.daily === "number" ? item.daily : 0,
      source: "stash",
      ninjaCategory: "Map",
      icon: item.icon ?? null,
      detailsId: `map-tier-${match[1]}-5${eight ? "-8-mods" : ""}-poewatch`,
      sparklineData: spark.length ? spark : null,
      totalChange: typeof item.change === "number" ? item.change : null,
      lowConfidence: item.lowConfidence !== false,
    });
  }
  return rows;
}

const POE_WATCH_BASE = "https://api.poe.watch";

/**
 * One league's Originator map rows from poe.watch, or [] when poe.watch has no
 * map data for it or can't be reached: never fails the poe.ninja run, the Map
 * feed's delisting retires the rows it held before.
 */
export async function fetchOriginatorMapRows(league: string, divineRate: number): Promise<NinjaFetchedItem[]> {
  const url = `${POE_WATCH_BASE}/get?category=map&league=${encodeURIComponent(league)}`;
  try {
    // Bounded, so a hung poe.watch never holds the poe.ninja run past its job timeout.
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      console.log(`  poe.watch maps: ${res.status} for ${league}, no Originator map rows`);
      return [];
    }
    const body: unknown = await res.json();
    if (!Array.isArray(body)) return [];
    const rows = originatorMapRows(body as PoeWatchMapItem[], league, divineRate);
    console.log(`  poe.watch maps: ${rows.length} Originator map rows`);
    return rows;
  } catch (err) {
    console.log(`  poe.watch maps: ${(err as Error).message} for ${league}, no Originator map rows`);
    return [];
  }
}
