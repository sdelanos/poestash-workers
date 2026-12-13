/* Pins the PoE 2 fetcher's units: a row's hourly volume is stored in divines
   whatever currency poe.ninja picked as the response's primary. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAllPoe2Prices } from "./ninja-fetcher-poe2";

/** One exchange response: Divine Orb and one Exalted Orb row, priced in `primary`. */
function exchange(primary: "divine" | "exalted") {
  // A league where 1 div = 200 ex = 10 chaos.
  const chaosPer = primary === "divine" ? 10 : 10 / 200;
  const exPer = primary === "divine" ? 200 : 1;
  const inPrimary = (div: number) => (primary === "divine" ? div : div * 200);
  return {
    core: { primary, rates: { chaos: chaosPer, exalted: exPer } },
    items: [
      { id: "divine", name: "Divine Orb", detailsId: "divine-orb" },
      { id: "chance", name: "Orb of Chance", detailsId: "orb-of-chance" },
    ],
    lines: [
      { id: "divine", primaryValue: inPrimary(1), volumePrimaryValue: inPrimary(50) },
      { id: "chance", primaryValue: inPrimary(0.01), volumePrimaryValue: inPrimary(3) },
    ],
  };
}

function stub(primary: "divine" | "exalted") {
  vi.stubGlobal("fetch", async (input: string) => {
    const url = String(input);
    const body = url.includes("type=Currency") ? exchange(primary) : { lines: [], items: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("fetchAllPoe2Prices volume", () => {
  for (const primary of ["divine", "exalted"] as const) {
    it(`stores divines per hour on a ${primary}-primary response`, async () => {
      stub(primary);
      const got = await fetchAllPoe2Prices("Fate of the Vaal");
      const chance = got?.rows.find((r) => r.itemName === "orb of chance");
      expect(chance?.volume).toBeCloseTo(3);
      expect(chance?.divineValue).toBeCloseTo(0.01);
    });
  }
});

/** The Currency feed answers `currency`, every other category an empty feed. */
function stubCurrency(currency: unknown) {
  vi.stubGlobal("fetch", async (input: string) => {
    const body = String(input).includes("type=Currency") ? currency : { lines: [], items: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  });
}

describe("fetchAllPoe2Prices rate", () => {
  it("skips a league whose feed is empty", async () => {
    stubCurrency({ core: { primary: "chaos", rates: {} }, lines: [], items: [] });
    expect(await fetchAllPoe2Prices("Standard")).toBeNull();
  });

  // PoE 2's Standard from 1.0's launch (2026-12-11), which poe.ninja doesn't
  // index: a stray line or two, no rates, the primary flipping between
  // exalted and chaos. Both shapes threw, and 13 hourly runs of 18 went red.
  it("skips a league with a few lines and no rates (exalted primary)", async () => {
    stubCurrency({
      core: { primary: "exalted", secondary: "divine", rates: {} },
      items: [
        { id: "exalted", name: "Exalted Orb" },
        { id: "chance-shard", name: "Chance Shard" },
      ],
      lines: [{ id: "exalted" }, { id: "chance-shard", primaryValue: 0.05 }],
    });
    expect(await fetchAllPoe2Prices("Standard")).toBeNull();
  });

  it("skips a league with a few lines and no Divine Orb (chaos primary)", async () => {
    stubCurrency({
      core: { primary: "chaos", rates: {} },
      items: [{ id: "exalted", name: "Exalted Orb" }],
      lines: [{ id: "exalted", primaryValue: 0.1 }],
    });
    expect(await fetchAllPoe2Prices("Standard")).toBeNull();
  });

  // A priced Divine Orb with no chaos rate is a changed answer, not a league
  // waiting for trades: still loud.
  it("fails when the Divine Orb is priced but no chaos rate comes with it", async () => {
    stubCurrency({
      core: { primary: "exalted", rates: {} },
      items: [{ id: "divine", name: "Divine Orb" }],
      lines: [{ id: "divine", primaryValue: 300 }],
    });
    await expect(fetchAllPoe2Prices("Fate of the Vaal")).rejects.toThrow(/No chaos rate/);
  });
});
