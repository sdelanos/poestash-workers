/**
 * PoE 2 prices fetcher. Hits poe.ninja's PoE 2 economy feeds for each
 * category in ./poe2-categories.ts and emits `NinjaFetchedItem` rows ready
 * for the same upsert path PoE 1 uses.
 *
 * Two feeds, dispatched by each category's `view`:
 *   - "exchange" (the 13 GENERAL categories): the Currency-Exchange
 *     `exchange/current/overview` feed. Stackable currency-like items.
 *   - "item" (the 8 EQUIPMENT/unique categories): the named-item
 *     `stash/current/item/overview` feed. Carries baseType, level,
 *     corruption, and explicit mods; source is "stash" like PoE 1 uniques.
 *
 * Differences from PoE 1 worth knowing:
 *   - URL base is `/poe2/api/economy` (vs `/poe1/`).
 *   - `primaryValue` denomination is NOT fixed: poe.ninja flip-flops PoE 2's
 *     `core.primary` between "divine" and "exalted" (and could pick "chaos").
 *     We read `core.rates.chaos` (chaos per primary unit) to convert every
 *     row's `primaryValue` into the canonical `chaosValue` schema column, then
 *     derive `divineValue` from chaos. See `getRateInfo` for the full math.
 *     The exchange feed's hourly `volumePrimaryValue` converts the same way and
 *     is stored in divines, whatever the primary.
 *     Both feeds share the one rate fetched up front from Currency.
 */

import type { NinjaExchangeResponse, NinjaFetchedItem } from "./ninja-types";
import { notOnFeed } from "./ninja-fetcher";
import type { NinjaFeed } from "./ninja-delisting";
import { POE2_CATEGORIES } from "./poe2-categories";
import { ninjaFetch } from "./ninja-http";

const NINJA_BASE = "https://poe.ninja/poe2/api/economy";
const POECDN_BASE = "https://web.poecdn.com";

interface RateInfo {
  /** Chaos per divine. The canonical "divineRate" used across the app. */
  divineRate: number;
  /** Chaos per one unit of whatever currency poe.ninja denominated
   *  `primaryValue` in. Multiply any row's `primaryValue` by this to get its
   *  chaos value. Denomination-agnostic: it is `rates.chaos` for a divine- or
   *  exalted-primary response, and `1` when primary already is chaos. */
  chaosRatio: number;
  /** Exalted per one primary unit. Multiply any row's `primaryValue` by this
   *  to get its price in Exalted Orbs (the PoE 2 economy's Exalted column).
   *  `rates.exalted` straight from poe.ninja's `core` block for a divine- or
   *  chaos-primary response, `1` when primary is already exalted, and `0` when
   *  poe.ninja omits the exalted rate (the column then renders blank). */
  exaltedRatio: number;
}

/** Fetch the divine→chaos rate for a PoE 2 league. Throws if poe.ninja
 *  is down or the response is malformed. Returns `null` when poe.ninja
 *  lists the league but has not priced it yet (the pre-launch window — see
 *  below); the caller treats that as a clean skip.
 *  Critical because every PoE 2 chaos value depends on this rate — unlike
 *  PoE 1 where chaos values come straight from the response. */
async function getRateInfo(league: string): Promise<RateInfo | null> {
  const url = `${NINJA_BASE}/exchange/current/overview?league=${encodeURIComponent(league)}&type=Currency`;
  const res = await ninjaFetch(url);
  if (!res.ok) {
    throw new Error(`poe.ninja Currency fetch ${res.status}: ${res.statusText}`);
  }
  const data = (await res.json()) as NinjaExchangeResponse;

  // poe.ninja flags a new league `indexed: true` in index-state the moment
  // it is announced, but the economy feed stays empty until the first trades
  // land. That pre-launch window returns primary "chaos", empty rates, and
  // zero items — no divine rate exists yet because nothing has been sold.
  // Treat it as "not priced yet" (null) rather than a malformed response: it
  // self-heals the instant real trades populate the feed, with no code change.
  // A league poe.ninja lists but doesn't index answers the same way with a
  // stray line or two (PoE 2's Standard from 1.0's launch on 2026-12-11:
  // Exalted Orb and Chance Shard, `rates: {}`, primary flipping between
  // "exalted" and "chaos"), so no rate at all and no priced Divine Orb reads
  // as not priced yet too. Either one present and the math below fails loud.
  const hasItems = (data.items?.length ?? 0) > 0;
  const hasRate = Object.values(data.core?.rates ?? {}).some((r) => r > 0);
  const hasDivine = findPrimaryValue(data, "Divine Orb") > 0;
  if (!hasRate && (!hasItems || !hasDivine)) {
    return null;
  }

  // Denomination-agnostic. poe.ninja flip-flops PoE 2's `core.primary` between
  // "divine" and "exalted" (and could pick "chaos" to match PoE 1), so we never
  // hardcode which currency `primaryValue` is in. Two facts cover every case:
  //   - chaos per 1 primary unit  -> `rates.chaos` (1 when primary is chaos)
  //   - chaos per divine          -> Divine Orb's price-in-primary * the above
  // When primary is "divine", Divine's price-in-primary is 1, so divineRate
  // collapses back to `rates.chaos` exactly as before. No new league denom can
  // throw here as long as a chaos rate exists.
  const primary = data.core?.primary;
  const rates = data.core?.rates ?? {};

  const chaosRatio = primary === "chaos" ? 1 : rates.chaos ?? 0;
  if (chaosRatio <= 0) {
    throw new Error(
      `No chaos rate in poe.ninja response for ${league} (primary="${primary ?? "(missing)"}")`,
    );
  }

  const divineInPrimary =
    primary === "divine" ? 1 : findPrimaryValue(data, "Divine Orb");
  const divineRate = divineInPrimary * chaosRatio;
  if (divineRate <= 0) {
    throw new Error(
      `Could not derive divine rate for ${league} (primary="${primary ?? "(missing)"}")`,
    );
  }

  // Exalted per primary unit, straight from poe.ninja's `core.rates` table
  // (e.g. `{ exalted: 183.7, chaos: 11.23 }` for a divine-primary response).
  // Missing rate -> 0, which leaves each row's exaltedValue null. Not fatal:
  // the Exalted column simply renders blank, unlike the load-bearing divine
  // rate above.
  const exaltedRatio = primary === "exalted" ? 1 : rates.exalted ?? 0;

  return { divineRate, chaosRatio, exaltedRatio };
}

/** Look up one item's `primaryValue` by display name. `lines` and `items` are
 *  index-aligned in poe.ninja's exchange feed, so we match the item then read
 *  the line at the same index. Returns 0 when the item is absent. */
function findPrimaryValue(data: NinjaExchangeResponse, name: string): number {
  const idx = data.items?.findIndex((i) => i.name === name) ?? -1;
  return idx >= 0 ? data.lines?.[idx]?.primaryValue ?? 0 : 0;
}

/** Fetch one PoE 2 category. A 404 or empty body is []; any other failure
 *  throws, and fetchAllPoe2Prices records it without aborting the other
 *  categories. A bad rate fetch upstream still aborts the whole refresh. */
async function fetchCategory(
  league: string,
  apiType: string,
  rate: RateInfo,
): Promise<NinjaFetchedItem[]> {
  const url = `${NINJA_BASE}/exchange/current/overview?league=${encodeURIComponent(league)}&type=${apiType}`;
  const res = await ninjaFetch(url);
  if (!res.ok) return notOnFeed(res, url);

  const data = (await res.json()) as NinjaExchangeResponse;
  if (!data.lines?.length || !data.items?.length) return [];

  const chaosRatio = rate.chaosRatio;
  const out: NinjaFetchedItem[] = [];

  for (let i = 0; i < data.lines.length; i++) {
    const line = data.lines[i];
    const item = data.items[i];
    if (!item) continue;

    // Defensive: a future schema change could reintroduce null prices.
    if (line.primaryValue == null) continue;

    const icon = item.image
      ? item.image.startsWith("http")
        ? item.image
        : `${POECDN_BASE}${item.image}`
      : null;

    const chaosValue = line.primaryValue * chaosRatio;
    const divineValue = chaosValue / rate.divineRate;
    const exaltedValue =
      rate.exaltedRatio > 0 ? line.primaryValue * rate.exaltedRatio : null;

    out.push({
      game: "poe2",
      league,
      itemName: item.name.toLowerCase(),
      chaosValue,
      divineValue,
      exaltedValue,
      listingCount: 0,
      source: "exchange",
      ninjaCategory: apiType,
      icon,
      detailsId: item.detailsId,
      sparklineData: line.sparkline?.data ?? null,
      totalChange: line.sparkline?.totalChange ?? null,
      // Divines traded per hour, the unit the app reads (its data.md "hourly
      // volume"): poe.ninja gives it in the primary unit, which flip-flops.
      volume:
        line.volumePrimaryValue == null
          ? null
          : (line.volumePrimaryValue * chaosRatio) / rate.divineRate,
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// Named-item feed (uniques): stash/current/item/overview
// ---------------------------------------------------------------------------

/** One row from the PoE 2 named-item feed. Same `primaryValue` + shared
 *  `core` rates as the exchange feed, plus item identity fields. */
interface Poe2ItemLine {
  detailsId: string;
  name: string;
  baseType?: string;
  icon?: string;
  levelRequired?: number;
  primaryValue: number | null;
  listingCount?: number;
  corrupted?: boolean;
  sparkLine?: { totalChange: number; data: (number | null)[] };
  explicitModifiers?: { text: string; optional: boolean }[];
  implicitModifiers?: { text: string; optional: boolean }[];
  propertyModifiers?: { text: string; optional?: boolean }[];
  requirementModifiers?: { text: string; optional?: boolean }[];
  flavourText?: string | string[];
}

interface Poe2ItemResponse {
  lines?: Poe2ItemLine[];
}

/** poe.ninja wraps mod text in wiki markup: `[Display]` and `[Key|Display]`.
 *  Strip it to the plain text players read so the stored data is clean for
 *  any consumer. `[ElementalDamage|Elemental Damage]` → "Elemental Damage",
 *  `[Gain]` → "Gain". */
function cleanModText(text: string): string {
  return text
    .replace(/\[[^\]|]+\|([^\]]+)\]/g, "$1")
    .replace(/\[([^\]]+)\]/g, "$1");
}

/** Clean wiki markup off flavour text and normalize to non-empty lines. */
function cleanFlavour(raw: string | string[] | null | undefined): string[] | null {
  if (!raw) return null;
  const text = Array.isArray(raw) ? raw.join("\n") : raw;
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((s) => cleanModText(s).trim())
    .filter(Boolean);
  return lines.length ? lines : null;
}

/** Fetch one PoE 2 named-item category (uniques). Same per-category
 *  fault tolerance as `fetchCategory`. */
async function fetchItemCategory(
  league: string,
  apiType: string,
  rate: RateInfo,
): Promise<NinjaFetchedItem[]> {
  const url = `${NINJA_BASE}/stash/current/item/overview?league=${encodeURIComponent(league)}&type=${apiType}`;
  const res = await ninjaFetch(url);
  if (!res.ok) return notOnFeed(res, url);

  const data = (await res.json()) as Poe2ItemResponse;
  if (!data.lines?.length) return [];

  const chaosRatio = rate.chaosRatio;
  const out: NinjaFetchedItem[] = [];

  for (const line of data.lines) {
    if (line.primaryValue == null) continue;

    const chaosValue = line.primaryValue * chaosRatio;
    const divineValue = chaosValue / rate.divineRate;
    const exaltedValue =
      rate.exaltedRatio > 0 ? line.primaryValue * rate.exaltedRatio : null;

    out.push({
      game: "poe2",
      league,
      itemName: line.name.toLowerCase(),
      chaosValue,
      divineValue,
      exaltedValue,
      listingCount: line.listingCount ?? 0,
      // PoE 2 uniques have a single source on poe.ninja (the named-item
      // feed), so "stash" is their canonical source — same as PoE 1 uniques.
      source: "stash",
      ninjaCategory: apiType,
      icon: line.icon ?? null,
      detailsId: line.detailsId,
      sparklineData: line.sparkLine?.data ?? null,
      totalChange: line.sparkLine?.totalChange ?? null,
      baseType: line.baseType ?? null,
      corrupted: line.corrupted ?? null,
      levelRequired: line.levelRequired ?? null,
      explicitModifiers:
        line.explicitModifiers?.map((m) => ({
          text: cleanModText(m.text),
          optional: m.optional,
        })) ?? null,
      implicitModifiers:
        line.implicitModifiers?.map((m) => ({
          text: cleanModText(m.text),
          optional: m.optional,
        })) ?? null,
      flavourText: cleanFlavour(line.flavourText),
      propertyModifiers:
        line.propertyModifiers?.map((m) => ({ text: cleanModText(m.text) })) ?? null,
      requirementModifiers:
        line.requirementModifiers?.map((m) => ({ text: cleanModText(m.text) })) ?? null,
    });
  }

  return out;
}

export async function fetchAllPoe2Prices(
  league: string,
): Promise<{
  rows: NinjaFetchedItem[];
  divineRate: number;
  failedCategories: string[];
  /** The feeds poe.ninja answered, as ./ninja-fetcher's. */
  answered: NinjaFeed[];
} | null> {
  // Rate must succeed before we touch categories — every chaos value
  // depends on it, unlike PoE 1 where chaos values are independent.
  // `null` means poe.ninja lists the league but has not priced it yet
  // (pre-launch); propagate that so the caller skips it cleanly.
  const rate = await getRateInfo(league);
  if (rate == null) return null;

  const failedCategories: string[] = [];
  const answered: NinjaFeed[] = [];
  const results = await Promise.all(
    POE2_CATEGORIES.map((cat) =>
      (cat.view === "item"
        ? fetchItemCategory(league, cat.apiType, rate)
        : fetchCategory(league, cat.apiType, rate)
      ).then(
        (rows) => {
          // The named-item feed's rows are stored as "stash", the others as "exchange".
          answered.push({ source: cat.view === "item" ? "stash" : "exchange", category: cat.apiType });
          return rows;
        },
        (err: unknown) => {
          console.error(`  ${cat.apiType} failed: ${err instanceof Error ? err.message : err}`);
          failedCategories.push(cat.apiType);
          return [] as NinjaFetchedItem[];
        },
      ),
    ),
  );

  return { rows: results.flat(), divineRate: rate.divineRate, failedCategories, answered };
}
