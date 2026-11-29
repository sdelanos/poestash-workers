import { describe, expect, it } from "vitest";
import type { DigestRow } from "./exchange-digest";
import { BATCH_SIZE, storeHour } from "./exchange-digest-store";

const row = (n: number): DigestRow => ({
  game: "poe2",
  league: "Forbidden Rites",
  hour: new Date(Date.UTC(2026, 10, 29, 13)),
  item_id: `Item${n}`,
  quote_id: "Metadata/Items/Currency/CurrencyAddModToRare",
  item_volume: 1,
  quote_volume: 1,
  item_stock: 0,
  quote_stock: 0,
});

/* A stand-in for postgres.js: `begin` runs the work on a transaction handle and keeps its statements only when the
   work ends without throwing (a rollback keeps none). The handle is both postgres.js's tagged template (a statement,
   failing as the `failAt`th) and its rows helper (`tx(rows, ...columns)`). */
function fakeSql(failAt?: number) {
  const committed: number[] = [];
  let began = 0;
  const sql = {
    async begin(work: (tx: unknown) => Promise<void>) {
      began++;
      const pending: number[] = [];
      const tx = (first: unknown, ...values: unknown[]) => {
        if (!(Array.isArray(first) && "raw" in first)) return { batch: first as DigestRow[] };
        if (pending.length + 1 === failAt) return Promise.reject(new Error("connection lost"));
        pending.push((values[0] as { batch: DigestRow[] }).batch.length);
        return Promise.resolve();
      };
      await work(tx);
      committed.push(...pending);
    },
  };
  return { sql, committed, began: () => began };
}

describe("storeHour", () => {
  const rows = Array.from({ length: BATCH_SIZE * 2 + 5 }, (_, i) => row(i));

  it("writes the hour's batches in one transaction", async () => {
    const { sql, committed, began } = fakeSql();
    await storeHour(sql as never, rows);
    expect(began()).toBe(1);
    expect(committed).toEqual([BATCH_SIZE, BATCH_SIZE, 5]);
  });

  it("a run that dies mid-hour stores none of it, and the error reaches the walk", async () => {
    const { sql, committed } = fakeSql(2);
    await expect(storeHour(sql as never, rows)).rejects.toThrow("connection lost");
    expect(committed).toEqual([]);
  });
});
