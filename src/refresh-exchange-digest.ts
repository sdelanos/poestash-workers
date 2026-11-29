/**
 * Reads GGG's hourly Currency Exchange digest for PoE 2 into `exchange_digest`:
 * each closed hour once, from the hour after the newest stored, every public
 * league's markets priced in exalts, chaos or divines (lib/exchange-digest).
 * Then prunes the hours older than 8 days. Feeds Flips' Exchange on PoE 2 in
 * the app (its decision 9220).
 *
 * Usage:
 *   npx tsx src/refresh-exchange-digest.ts [--dry-run]
 *
 * Inert until the app ships its table: with no `exchange_digest` (the app's
 * migration 0057 not applied yet) the run logs and exits clean, writing
 * nothing. It writes no other table, so nothing 1.x or the app's other pages
 * read changes. --dry-run walks the digest and counts the rows without a
 * database.
 *
 * The CDN answers each closed hour with a year's cache and no rate-limit
 * headers: one request per hour of data, one at a time.
 *
 * Requires DATABASE_URL (not for --dry-run). POESTASH_APP_URL and CRON_SECRET
 * for the app call after a write (lib/revalidate-app.ts): it names its feed,
 * `exchange`, so it expires nothing and the routes show with the next poe.ninja
 * refresh of PoE 2, at half past (the app's decision 576).
 */

import "dotenv/config";
import postgres from "postgres";
import { type DigestRow, firstHour, GAME, KEEP_DAYS, shapeHour, walkDigest } from "./lib/exchange-digest";
import { revalidateAppPrices } from "./lib/revalidate-app";

const BATCH_SIZE = 1000;
const COLUMNS = [
  "game",
  "league",
  "hour",
  "item_id",
  "quote_id",
  "item_volume",
  "quote_volume",
  "item_stock",
  "quote_stock",
] as const;

async function insert(sql: postgres.Sql, rows: DigestRow[]) {
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    // Each hour is read once; a rerun over a stored hour changes nothing.
    await sql`INSERT INTO exchange_digest ${sql(batch, ...COLUMNS)} ON CONFLICT DO NOTHING`;
  }
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const now = Math.floor(Date.now() / 1000);

  if (dryRun) {
    let rows = 0;
    const hours = await walkDigest(firstHour(null, now), async (hour, digest) => {
      rows += shapeHour(digest, hour).length;
    });
    console.log(`dry run: ${hours.length} hours, ${rows} rows`);
    return;
  }

  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const sql = postgres(process.env.DATABASE_URL, { max: 1, idle_timeout: 20, connect_timeout: 30 });
  try {
    const [{ table }] = await sql<{ table: string | null }[]>`SELECT to_regclass('public.exchange_digest')::text AS table`;
    if (!table) {
      console.log("exchange_digest doesn't exist yet (the app's migration 0057 hasn't shipped): nothing to do");
      return;
    }

    const [{ newest }] = await sql<{ newest: Date | null }[]>`
      SELECT max(hour) AS newest FROM exchange_digest WHERE game = ${GAME}`;
    const from = firstHour(newest ? Math.floor(newest.getTime() / 1000) : null, now);
    let written = 0;
    const hours = await walkDigest(from, async (hour, digest) => {
      const rows = shapeHour(digest, hour);
      await insert(sql, rows);
      written += rows.length;
      console.log(`  ${new Date(hour * 1000).toISOString()}: ${rows.length} rows`);
    });
    console.log(`read ${hours.length} hours from ${new Date(from * 1000).toISOString()}, ${written} rows`);

    const pruned = await sql`
      DELETE FROM exchange_digest WHERE game = ${GAME} AND hour < now() - make_interval(days => ${KEEP_DAYS})`;
    console.log(`pruned ${pruned.count} rows older than ${KEEP_DAYS} days`);

    if (hours.length) await revalidateAppPrices(GAME, { feed: "exchange" });
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
