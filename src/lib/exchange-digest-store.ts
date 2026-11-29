/**
 * Writing one digest hour into `exchange_digest`: every batch of the hour in
 * one transaction, so a run that dies mid-hour stores none of it. The next run
 * starts after the newest stored hour (`firstHour`), so a half-stored hour
 * would never be read again.
 */
import type postgres from "postgres";
import type { DigestRow } from "./exchange-digest";

export const BATCH_SIZE = 1000;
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

/** The hour's rows, all or none. A rerun over a stored hour changes nothing (each hour is read once). */
export async function storeHour(sql: Pick<postgres.Sql, "begin">, rows: readonly DigestRow[]): Promise<void> {
  await sql.begin(async (t) => {
    /* postgres.js's TransactionSql type drops the call signatures its object has (porsager/postgres#829). */
    const tx = t as unknown as postgres.Sql;
    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
      const batch = rows.slice(i, i + BATCH_SIZE);
      await tx`INSERT INTO exchange_digest ${tx(batch, ...COLUMNS)} ON CONFLICT DO NOTHING`;
    }
  });
}
