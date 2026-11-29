/**
 * Fetches poe.ninja prices for one game/league and stores them in the database.
 *
 * Usage:
 *   npx tsx src/refresh-ninja-prices.ts <league> [game]
 *
 *   <league>  League name (e.g. "Mirage", "Fate of the Vaal").
 *             For game=poe2, pass "auto" to discover the current softcore
 *             challenge PoE 2 leagues via poe.ninja's index-state endpoint and refresh
 *             each one in series. Zero-touch across league rollovers.
 *   [game]    "poe1" (default) or "poe2".
 *
 * Examples:
 *   npx tsx src/refresh-ninja-prices.ts "Mirage"
 *   npx tsx src/refresh-ninja-prices.ts "Fate of the Vaal" poe2
 *   npx tsx src/refresh-ninja-prices.ts auto poe2
 *
 * Fired every hour by the poestash vercel.json cron (ADR 0063): PoE 1 on the
 * hour, PoE 2 at half past (decision 643).
 * Each run does a full refresh: fetch all categories, batch upsert.
 *
 * Rows are never deleted by this worker. A row poe.ninja's full answer for
 * its feed left out is marked `delisted_at` instead (lib/ninja-delisting.ts),
 * which the app reads as no longer priced, and the upsert clears the mark
 * when the row comes back. League-level staleness is tracked in
 * ninja_price_meta.last_refreshed_at.
 *
 * A row is only rewritten when its data changed (see UPSERT_CLAUSE), so
 * ninja_prices.updated_at means "last time this row's data changed", not
 * "last seen in the feed": `delisted_at` is the "no longer listed" signal.
 * Freshness comes from ninja_price_meta.last_refreshed_at, which is still
 * bumped on every run.
 *
 * NINJA_DELIST_MIN_RATIO (optional, 0 to 1, default 0.5): below this share of
 * a type's listed rows, an answer marks nothing. 0 for the one-off backfill
 * (README).
 *
 * After a run that wrote at least one league, tells the app the game's prices
 * changed (lib/revalidate-app.ts): a failed call logs and never fails the run.
 *
 * Requires DATABASE_URL environment variable. POESTASH_APP_URL and CRON_SECRET
 * for the app call (optional: unset skips it).
 */

import "dotenv/config";
import postgres from "postgres";
import { fetchAllNinjaPrices } from "./lib/ninja-fetcher";
import { fetchOriginatorMapRows } from "./lib/originator-maps";
import { fetchAllPoe2Prices } from "./lib/ninja-fetcher-poe2";
import { delistMinRatio, markDelisted, type NinjaFeed } from "./lib/ninja-delisting";
import { discoverPoe1Leagues, discoverPoe2Leagues } from "./lib/ninja-leagues";
import type { NinjaFetchedItem } from "./lib/ninja-types";
import { COLUMNS, UPSERT_CLAUSE } from "./lib/ninja-upsert";
import { type Game, revalidateAppPrices } from "./lib/revalidate-app";

function isGame(value: string): value is Game {
  return value === "poe1" || value === "poe2";
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const BATCH_SIZE = 500;

// ---------------------------------------------------------------------------
// Row mapping
// ---------------------------------------------------------------------------

/** Maps a fetcher result (camelCase) to a DB row (snake_case).
 *
 *  JSONB columns receive their plain JS array / object values directly.
 *  postgres.js v3 serializes JSONB-typed parameters with `JSON.stringify`
 *  internally — pre-stringifying here would cause it to stringify a
 *  string a second time, storing a JSON string scalar (e.g. `"[{...}]"`)
 *  instead of a JSON array (`[{...}]`). That broke `jsonb_typeof = 'array'`
 *  filtering on the read side and forced a defensive multi-pass parser
 *  in `lib/prices/index.ts`. */
function toDbRow(row: NinjaFetchedItem, now: Date) {
  return {
    game: row.game,
    league: row.league,
    item_name: row.itemName,
    chaos_value: row.chaosValue,
    divine_value: row.divineValue,
    listing_count: row.listingCount ?? 0,
    source: row.source,
    ninja_category: row.ninjaCategory,
    icon: row.icon,
    details_id: row.detailsId,
    sparkline_data: row.sparklineData ?? null,
    total_change: row.totalChange ?? null,
    stack_size: row.stackSize ?? null,
    explicit_modifiers: row.explicitModifiers ?? null,
    variant: row.variant ?? null,
    base_type: row.baseType ?? null,
    links: row.links ?? null,
    item_class: row.itemClass ?? null,
    item_type: row.itemType ?? null,
    corrupted: row.corrupted ?? null,
    gem_level: row.gemLevel ?? null,
    gem_quality: row.gemQuality ?? null,
    level_required: row.levelRequired ?? null,
    exalted_value: row.exaltedValue ?? null,
    count: row.count ?? null,
    volume: row.volume ?? null,
    mutated_modifiers: row.mutatedModifiers ?? null,
    flavour_text: row.flavourText ?? null,
    implicit_modifiers: row.implicitModifiers ?? null,
    property_modifiers: row.propertyModifiers ?? null,
    requirement_modifiers: row.requirementModifiers ?? null,
    // Two-sided quote, chaos per unit, already de-inverted at the ingestion
    // boundary. Only the stash Currency/Fragment feed produces these; every
    // other row writes four nulls.
    pay_value: row.payValue ?? null,
    receive_value: row.receiveValue ?? null,
    pay_listing_count: row.payListingCount ?? null,
    receive_listing_count: row.receiveListingCount ?? null,
    low_confidence: row.lowConfidence ?? null,
    // Listed again: clears a mark (lib/ninja-delisting.ts).
    delisted_at: null,
    updated_at: now,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function refreshOneLeague(
  sql: postgres.Sql,
  game: Game,
  league: string,
): Promise<{ upserted: number; divineRate: number; failedCategories: string[] }> {
  const start = Date.now();

  console.log(`Fetching ${game}/${league} prices from poe.ninja...`);
  let rows: NinjaFetchedItem[];
  let divineRate: number;
  let failedCategories: string[] = [];
  let answered: NinjaFeed[] = [];
  if (game === "poe2") {
    const result = await fetchAllPoe2Prices(league);
    if (result == null) {
      // poe.ninja lists the league but has not priced it yet: the
      // pre-launch gap between announcement and first trades.
      // Skip cleanly so the run stays green; it self-heals once the feed
      // populates, with no code change.
      console.log(
        `${game}/${league}: listed on poe.ninja but not priced yet (pre-launch) — skipping.`,
      );
      return { upserted: 0, divineRate: 0, failedCategories: [] };
    }
    ({ rows, divineRate, failedCategories, answered } = result);
  } else {
    const [previous] = await sql<{ divine_rate: number }[]>`
      SELECT divine_rate FROM ninja_price_meta WHERE game = ${game} AND league = ${league}
    `;
    ({ rows, divineRate, failedCategories, answered } = await fetchAllNinjaPrices(
      game,
      league,
      previous?.divine_rate ?? 0,
    ));
    // The Originator's maps, which poe.ninja pools into the plain tier: rows of
    // its Map feed from poe.watch (lib/originator-maps.ts), kept or delisted
    // with that feed.
    if (rows.length > 0) rows = [...rows, ...(await fetchOriginatorMapRows(league, divineRate))];
  }

  if (rows.length === 0) {
    throw new Error(`No items fetched for ${game}/${league} — poe.ninja may be down`);
  }

  // Deduplicate by composite PK (game, league, detailsId, source).
  // poe.ninja can return the same detailsId from multiple categories.
  // PostgreSQL rejects duplicate PK rows within a single INSERT ... ON CONFLICT.
  const seen = new Set<string>();
  const deduped: NinjaFetchedItem[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const key = `${rows[i].detailsId}:${rows[i].source}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(rows[i]);
    }
  }
  deduped.reverse();

  // Drop items with null chaosValue (PoE 1's reference currency Chaos Orb
  // arrives with primaryValue=null on the exchange feed). PoE 2 currently
  // emits a concrete value for every reference currency, but the filter
  // is harmless either way.
  const valid = deduped.filter((r) => r.chaosValue != null);

  const fetchMs = Date.now() - start;
  console.log(
    `  ${rows.length} fetched, ${valid.length} valid (divine=${divineRate.toFixed(1)}c) in ${fetchMs}ms`,
  );

  const now = new Date();
  const totalBatches = Math.ceil(valid.length / BATCH_SIZE);
  let written = 0;

  for (let i = 0; i < valid.length; i += BATCH_SIZE) {
    const batch = valid.slice(i, i + BATCH_SIZE);
    const dbRows = batch.map((row) => toDbRow(row, now));

    const result = await sql`
      INSERT INTO ninja_prices ${sql(dbRows, ...COLUMNS)}
      ${sql.unsafe(UPSERT_CLAUSE)}
    `;
    written += result.count;

    const batchNum = Math.floor(i / BATCH_SIZE) + 1;
    if (batchNum % 20 === 0 || batchNum === totalBatches) {
      console.log(`    upserted batch ${batchNum}/${totalBatches}`);
    }
  }

  // After the upsert, so a row that came back is already unmarked and counted.
  await markDelisted(
    sql,
    game,
    league,
    answered,
    rows,
    now,
    delistMinRatio(process.env.NINJA_DELIST_MIN_RATIO),
  );

  await sql`
    INSERT INTO ninja_price_meta (game, league, divine_rate, item_count, last_refreshed_at)
    VALUES (${game}, ${league}, ${divineRate}, ${valid.length}, ${now})
    ON CONFLICT (game, league) DO UPDATE SET
      divine_rate = EXCLUDED.divine_rate,
      item_count = EXCLUDED.item_count,
      last_refreshed_at = EXCLUDED.last_refreshed_at
  `;

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(
    `  done in ${elapsed}s — ${written} of ${valid.length} rows written (rest unchanged)`,
  );

  return { upserted: valid.length, divineRate, failedCategories };
}

async function resolveLeagues(game: Game, league: string): Promise<string[]> {
  // Explicit league name — refresh exactly that one (manual / ad-hoc runs).
  if (league !== "auto") return [league];

  // "auto": follow poe.ninja's current league set so rollovers need no code
  // change. PoE 1 always includes the permanent leagues, so it's never empty;
  // PoE 2 is empty between leagues.
  const leagues =
    game === "poe2" ? await discoverPoe2Leagues() : await discoverPoe1Leagues();

  if (leagues.length === 0) {
    // Not an error: no challenge league is listed right now — the expected gap between
    // one league ending and the next launching. Returning [] makes main()
    // skip the refresh and exit 0, so the hourly cron stays green instead of
    // emailing a failure every hour until the new league is listed. A
    // genuine outage throws from discovery (non-OK HTTP) and still fails loud.
    console.log(
      `No ${game} leagues to price on poe.ninja right now (between leagues) — nothing to refresh.`,
    );
    return [];
  }

  console.log(`Discovered ${leagues.length} ${game} leagues: ${leagues.join(", ")}`);
  return leagues;
}

async function main() {
  const league = process.argv[2] ?? "Mirage";
  const gameArg = process.argv[3] ?? "poe1";

  if (!isGame(gameArg)) {
    console.error(`Invalid game "${gameArg}". Expected "poe1" or "poe2".`);
    process.exit(1);
  }
  const game: Game = gameArg;

  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set");
    process.exit(1);
  }

  const sql = postgres(process.env.DATABASE_URL, {
    idle_timeout: 30,
    max_lifetime: 300,
    prepare: false,
    connect_timeout: 10,
    transform: { undefined: null },
  });

  const overallStart = Date.now();
  let firstError: unknown = null;
  let leaguesWritten = 0;

  try {
    const leagues = await resolveLeagues(game, league);

    for (const l of leagues) {
      try {
        const { upserted, failedCategories } = await refreshOneLeague(sql, game, l);
        if (upserted > 0) leaguesWritten++;
        // Failed only after the write: what did arrive is still worth keeping
        // (and showing), but a run that lost categories must not end green.
        if (failedCategories.length > 0) {
          throw new Error(`${failedCategories.length} categories failed: ${failedCategories.join(", ")}`);
        }
      } catch (err) {
        console.error(`Failed ${game}/${l}:`, err);
        // Remember the first failure but keep going so one bad league does
        // not abort the rest of the refresh.
        if (firstError == null) firstError = err;
      }
    }
  } finally {
    await sql.end();
  }

  const elapsed = ((Date.now() - overallStart) / 1000).toFixed(1);
  console.log(`All done in ${elapsed}s`);

  // Even when another league failed: the ones written are worth showing now.
  if (leaguesWritten > 0) await revalidateAppPrices(game);

  if (firstError != null) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
