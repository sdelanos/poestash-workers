/**
 * GGG's Currency Exchange digest for PoE 2, shaped into `exchange_digest` rows
 * (the app's migration `db/migrations/0057_exchange_digest.sql`, decision 9220
 * there). Pure, but for the walk, which takes its fetch.
 *
 * The digest (`GET https://web.poecdn.com/api/currency-exchange/poe2/<hour>`)
 * is one hour of every league's markets, public, cached on a CDN for a year.
 * Each market is a pair of item ids (GGG's metadata paths) with five objects
 * keyed by each id: `volume_traded`, `lowest_stock`, `highest_stock`,
 * `lowest_ratio`, `highest_ratio`. `next_change_id` is the next hour; when it
 * equals the hour asked, that hour hasn't closed yet (the walk's end).
 *
 * Kept: the public leagues (a private league's name ends "(PL<number>)"), and
 * the markets where one side is an Exalted Orb, a Chaos Orb or a Divine Orb.
 * Each row files its pair as the item traded and the currency it is priced in;
 * a pair of two of those currencies files the dearer as the item (divine over
 * chaos over exalted), so it is one row, never two.
 */

export const DIGEST_URL = "https://web.poecdn.com/api/currency-exchange/poe2";

/** The three currencies a route prices in, dearest first. */
export const QUOTES = [
  "Metadata/Items/Currency/CurrencyModValues", // Divine Orb
  "Metadata/Items/Currency/CurrencyRerollRare", // Chaos Orb
  "Metadata/Items/Currency/CurrencyAddModToRare", // Exalted Orb
] as const;

/** The game every row is written for (the table's `game` has no default). */
export const GAME = "poe2";

/** How long rows are kept: the app's chart reads 7 days, its routes 24 hours. */
export const KEEP_DAYS = 8;
/** A first run (an empty table) reads this many closed hours back, so routes show at once. */
export const BACKFILL_HOURS = 24;
/** At most this many hours a run: one after an outage catches up over a few runs. */
export const MAX_HOURS_PER_RUN = 48;

const HOUR_S = 3600;
/** Postgres `integer`: a figure past it is clamped (none came close: 4.5 million at most in 48 hours read). */
const INT_MAX = 2_147_483_647;

export interface DigestMarket {
  league: string;
  market_pair: [string, string];
  volume_traded: Record<string, number>;
  highest_stock: Record<string, number>;
}

export interface Digest {
  next_change_id: number;
  markets: DigestMarket[];
}

export interface DigestRow {
  game: typeof GAME;
  league: string;
  hour: Date;
  item_id: string;
  quote_id: string;
  item_volume: number;
  quote_volume: number;
  item_stock: number;
  quote_stock: number;
}

/** A league anyone can trade in: not a private one ("… (PL88398)"). */
export const isPublicLeague = (league: string) => !/\(PL\d+\)\s*$/.test(league);

const count = (v: unknown) => {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0;
  return Math.min(INT_MAX, Math.max(0, n));
};

/** The pair as item and quote, or null when neither side is one of the three currencies (or a side is missing). */
export function orient(pair: readonly string[]): { item: string; quote: string } | null {
  const [a, b] = pair;
  if (!a || !b || a === b) return null;
  const qa = (QUOTES as readonly string[]).indexOf(a);
  const qb = (QUOTES as readonly string[]).indexOf(b);
  if (qa < 0 && qb < 0) return null;
  if (qa >= 0 && qb >= 0) return qa < qb ? { item: a, quote: b } : { item: b, quote: a };
  return qa >= 0 ? { item: b, quote: a } : { item: a, quote: b };
}

/** One hour's rows: every public league's markets priced in the three currencies. */
export function shapeHour(digest: Digest, hour: number): DigestRow[] {
  const at = new Date(hour * 1000);
  const rows: DigestRow[] = [];
  const seen = new Set<string>();
  for (const m of digest.markets ?? []) {
    if (!m || typeof m.league !== "string" || !isPublicLeague(m.league)) continue;
    const side = orient(m.market_pair ?? []);
    if (!side) continue;
    const key = `${m.league}|${side.item}|${side.quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      game: GAME,
      league: m.league,
      hour: at,
      item_id: side.item,
      quote_id: side.quote,
      item_volume: count(m.volume_traded?.[side.item]),
      quote_volume: count(m.volume_traded?.[side.quote]),
      item_stock: count(m.highest_stock?.[side.item]),
      quote_stock: count(m.highest_stock?.[side.quote]),
    });
  }
  return rows;
}

/** The first hour a run reads: the one after the newest stored, else `BACKFILL_HOURS` closed hours back from `now`
 *  (unix seconds), never before the window the table keeps. */
export function firstHour(newest: number | null, now: number): number {
  const current = Math.floor(now / HOUR_S) * HOUR_S;
  const floor = current - KEEP_DAYS * 24 * HOUR_S;
  const start = newest === null ? current - BACKFILL_HOURS * HOUR_S : newest + HOUR_S;
  return Math.max(start, floor);
}

/** Walks the digest from `from`, one closed hour at a time, handing each to `onHour`, until the hour that hasn't
 *  closed (its `next_change_id` is itself) or `max` hours. Returns the hours read. A failed request throws: the
 *  hours handed over are kept, the next run starts after them. */
export async function walkDigest(
  from: number,
  onHour: (hour: number, digest: Digest) => Promise<void>,
  { fetch: fetchImpl = fetch, max = MAX_HOURS_PER_RUN }: { fetch?: typeof fetch; max?: number } = {},
): Promise<number[]> {
  const read: number[] = [];
  let hour = from;
  while (read.length < max) {
    const res = await fetchImpl(`${DIGEST_URL}/${hour}`, {
      headers: { "User-Agent": "poestash-workers/1.0 (+https://www.poestash.com)" },
      signal: AbortSignal.timeout(60_000),
    });
    /* The open hour answers either itself as its next hour or a 404, depending on the CDN's edge: both end the walk. */
    if (res.status === 404) break;
    if (!res.ok) throw new Error(`exchange digest ${hour}: HTTP ${res.status}`);
    const digest = (await res.json()) as Digest;
    const next = Number(digest.next_change_id);
    if (!Number.isFinite(next) || next <= hour) break;
    await onHour(hour, digest);
    read.push(hour);
    hour = next;
  }
  return read;
}
