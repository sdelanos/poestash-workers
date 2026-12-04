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
