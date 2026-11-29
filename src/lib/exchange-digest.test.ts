import { describe, expect, it } from "vitest";
import {
  BACKFILL_HOURS,
  type Digest,
  DIGEST_URL,
  firstHour,
  isPublicLeague,
  KEEP_DAYS,
  orient,
  QUOTES,
  shapeHour,
  walkDigest,
} from "./exchange-digest";

const [DIV, CHAOS, EX] = QUOTES;
const OMEN = "Metadata/Items/Currency/CurrencyOmenOfChaoticQuantity";
const RUNE = "Metadata/Items/SoulCores/IronRune";
const H = 1795957200; // 2026-11-29 13:00 UTC

const market = (league: string, a: string, b: string, va: number, vb: number, sa: number, sb: number) => ({
  league,
  market_pair: [a, b] as [string, string],
  volume_traded: { [a]: va, [b]: vb },
  highest_stock: { [a]: sa, [b]: sb },
});

describe("orient", () => {
  it("files the item against the currency it is priced in, whichever side GGG lists first", () => {
    expect(orient([OMEN, EX])).toEqual({ item: OMEN, quote: EX });
    expect(orient([DIV, OMEN])).toEqual({ item: OMEN, quote: DIV });
  });
  it("a pair of two currencies files the dearer as the item", () => {
    expect(orient([EX, DIV])).toEqual({ item: DIV, quote: EX });
    expect(orient([CHAOS, DIV])).toEqual({ item: DIV, quote: CHAOS });
    expect(orient([EX, CHAOS])).toEqual({ item: CHAOS, quote: EX });
  });
  it("drops a market priced in none of the three", () => {
    expect(orient([OMEN, RUNE])).toBeNull();
    expect(orient([OMEN])).toBeNull();
  });
});

describe("shapeHour", () => {
  const digest: Digest = {
    next_change_id: H + 3600,
    markets: [
      market("Forbidden Rites", OMEN, DIV, 210, 103, 11600, 40),
      market("Forbidden Rites", EX, OMEN, 61000, 1180, 90000, 5200),
      market("Forbidden Rites", OMEN, RUNE, 5, 9, 10, 10),
      market("Full Release Stallathon (PL88398)", OMEN, EX, 3, 150, 4, 300),
      market("HC Forbidden Rites", DIV, EX, 12, 4900, 30, 8000),
    ],
  };
  const rows = shapeHour(digest, H);

  it("one row per public league and priced market, with both volumes and both highest stocks", () => {
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({
      game: "poe2",
      league: "Forbidden Rites",
      hour: new Date(H * 1000),
      item_id: OMEN,
      quote_id: DIV,
      item_volume: 210,
      quote_volume: 103,
      item_stock: 11600,
      quote_stock: 40,
    });
    expect(rows[1]).toMatchObject({ item_id: OMEN, quote_id: EX, item_volume: 1180, quote_volume: 61000 });
    expect(rows[2]).toMatchObject({ league: "HC Forbidden Rites", item_id: DIV, quote_id: EX, item_volume: 12 });
  });

  it("never writes a private league, a market in no priced currency, or a row without its game", () => {
    expect(rows.some((r) => r.league.includes("(PL"))).toBe(false);
    expect(rows.some((r) => r.item_id === RUNE || r.quote_id === RUNE)).toBe(false);
    expect(rows.every((r) => r.game === "poe2")).toBe(true);
  });

  it("reads a missing or odd figure as 0 and keeps a market that traded nothing (its queue still counts)", () => {
    const odd = shapeHour(
      {
        next_change_id: H + 3600,
        markets: [
          {
            league: "Standard",
            market_pair: [OMEN, EX],
            volume_traded: { [OMEN]: 0 },
            highest_stock: { [OMEN]: -4, [EX]: 12.6 },
          },
        ],
      },
      H,
    );
    expect(odd[0]).toMatchObject({ item_volume: 0, quote_volume: 0, item_stock: 0, quote_stock: 13 });
  });
});

describe("isPublicLeague", () => {
  it("leaves out private leagues", () => {
    expect(isPublicLeague("Forbidden Rites")).toBe(true);
    expect(isPublicLeague("HC Forbidden Rites")).toBe(true);
    expect(isPublicLeague("Worlds End Dance Hall suikunlea (PL87432)")).toBe(false);
  });
});

describe("firstHour", () => {
  const now = H + 3600 + 600; // 14:10
  it("starts after the newest stored hour", () => {
    expect(firstHour(H - 3600, now)).toBe(H);
  });
  it("a first run reads a day back", () => {
    expect(firstHour(null, now)).toBe(H + 3600 - BACKFILL_HOURS * 3600);
  });
  it("never reaches past the window the table keeps", () => {
    expect(firstHour(H - 30 * 86400, now)).toBe(H + 3600 - KEEP_DAYS * 86400);
  });
});

describe("walkDigest", () => {
  /* A CDN that has closed hours up to `last`, the next one still open. */
  const cdn = (last: number) => {
    const asked: string[] = [];
    const fetchImpl = (async (url: string) => {
      asked.push(url);
      const hour = Number(url.split("/").pop());
      const body = hour <= last ? { next_change_id: hour + 3600, markets: [] } : { next_change_id: hour, markets: [] };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    return { asked, fetchImpl };
  };

  it("reads each closed hour once, in order, from next_change_id, and stops at the open one", async () => {
    const { asked, fetchImpl } = cdn(H + 3600);
    const seen: number[] = [];
    const read = await walkDigest(H - 3600, async (h) => void seen.push(h), { fetch: fetchImpl });
    expect(read).toEqual([H - 3600, H, H + 3600]);
    expect(seen).toEqual(read);
    expect(asked).toEqual([0, 1, 2, 3].map((i) => `${DIGEST_URL}/${H - 3600 + i * 3600}`));
  });

  it("stops at an open hour the CDN answers 404", async () => {
    const fetchImpl = (async (url: string) =>
      Number(url.split("/").pop()) === H
        ? new Response(JSON.stringify({ next_change_id: H + 3600, markets: [] }))
        : new Response("not found", { status: 404 })) as unknown as typeof fetch;
    expect(await walkDigest(H, async () => {}, { fetch: fetchImpl })).toEqual([H]);
  });

  it("stops at its cap", async () => {
    const { fetchImpl } = cdn(H + 100 * 3600);
    expect(await walkDigest(H, async () => {}, { fetch: fetchImpl, max: 2 })).toEqual([H, H + 3600]);
  });

  it("throws on a failed request, keeping what it handed over", async () => {
    const seen: number[] = [];
    const fetchImpl = (async (url: string) =>
      Number(url.split("/").pop()) === H
        ? new Response(JSON.stringify({ next_change_id: H + 3600, markets: [] }))
        : new Response("down", { status: 503 })) as unknown as typeof fetch;
    await expect(walkDigest(H, async (h) => void seen.push(h), { fetch: fetchImpl })).rejects.toThrow("HTTP 503");
    expect(seen).toEqual([H]);
  });
});
