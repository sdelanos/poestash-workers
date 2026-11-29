import { describe, it, expect } from "vitest";
import { originatorMapRows, sparkOf, type PoeWatchMapItem } from "./originator-maps";

/** poe.watch's map answer for Covens on 2026-11-29, the fields read, cut to the T16 rows. */
const COVENS: PoeWatchMapItem[] = [
  { name: "Map (Tier 16)", icon: "https://web.poecdn.com/tropical.png", mean: 2, daily: 531777, change: -11 },
  {
    name: "Map (Tier 16.5)",
    icon: "https://web.poecdn.com/originator16.png",
    mean: 35,
    daily: 103584,
    change: -15,
    divine: 0.29,
    sevenDaysHistory: [36.625, 45.25, 46.91, 47.21, 44.33, 35.58, 33.79],
    lowConfidence: false,
  },
  { name: "Map (Tier 16.5, 8 mods)", icon: "https://web.poecdn.com/originator16.png", mean: 40, daily: 74510, change: -8 },
  { name: "Map (Tier 16, 8 mods)", mean: 2, daily: 32826 },
];

describe("originatorMapRows", () => {
  it("keeps the Tier N.5 entries as rows of poe.ninja's Map feed, an 8-mod one apart", () => {
    const rows = originatorMapRows(COVENS, "Covens", 120);
    expect(rows.map((r) => [r.itemName, r.detailsId, r.chaosValue])).toEqual([
      ["map (tier 16.5)", "map-tier-16-5-poewatch", 35],
      ["map (tier 16.5, 8 mods)", "map-tier-16-5-8-mods-poewatch", 40],
    ]);
    const [plain] = rows;
    expect(plain).toMatchObject({
      game: "poe1",
      league: "Covens",
      source: "stash",
      ninjaCategory: "Map",
      icon: "https://web.poecdn.com/originator16.png",
      listingCount: 103584,
      totalChange: -15,
      lowConfidence: false,
    });
    expect(plain?.divineValue).toBeCloseTo(35 / 120);
    expect(plain?.sparklineData?.[0]).toBe(0);
  });

  it("leaves out an entry without a positive mean, and falls back to poe.watch's divine price without a rate", () => {
    const rows = originatorMapRows(
      [
        { name: "Map (Tier 16.5)", mean: 0 },
        { name: "Map (Tier 16.5, 8 mods)", mean: 40, divine: 0.33 },
      ],
      "Covens",
      0,
    );
    expect(rows.map((r) => [r.itemName, r.divineValue])).toEqual([["map (tier 16.5, 8 mods)", 0.33]]);
  });
});

describe("poe.watch's own verdict (app decision 705)", () => {
  it("carries lowConfidence as it is, and reads a missing flag as flagged", () => {
    const rows = originatorMapRows(
      [
        { name: "Map (Tier 16.5)", mean: 9, daily: 0, lowConfidence: false },
        { name: "Map (Tier 16.5, 8 mods)", mean: 10, daily: 0, lowConfidence: true },
        { name: "Map (Tier 15.5)", mean: 5, daily: 12 },
      ],
      "Hardcore",
      200,
    );
    expect(rows.map((r) => [r.itemName, r.lowConfidence])).toEqual([
      ["map (tier 16.5)", false],
      ["map (tier 16.5, 8 mods)", true],
      ["map (tier 15.5)", true],
    ]);
  });
});

describe("sparkOf", () => {
  it("writes the daily means as % change from the first priced day, gaps kept", () => {
    expect(sparkOf([null, 100, 110, null, 95])).toEqual([null, 0, 10, null, -5]);
    expect(sparkOf([null, null])).toEqual([]);
    expect(sparkOf(undefined)).toEqual([]);
  });
});
