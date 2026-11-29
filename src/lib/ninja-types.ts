// poe.ninja types — extracted from poestash main app (lib/poe-ninja/api-types.ts + types.ts)
// Only includes types needed by the fetcher and refresh script.

// ---------------------------------------------------------------------------
// Source types
// ---------------------------------------------------------------------------

export type NinjaSource = "stash" | "exchange";

// ---------------------------------------------------------------------------
// poe.ninja type categories
// ---------------------------------------------------------------------------

export const ALL_NINJA_TYPES = [
  "Currency",
  "Fragment",
  "DivinationCard",
  "SkillGem",
  "ImbuedGem",
  "UniqueWeapon",
  "UniqueArmour",
  "UniqueAccessory",
  "UniqueFlask",
  "UniqueJewel",
  "UniqueRelic",
  "UniqueTincture",
  "UniqueMap",
  "Map",
  "BlightedMap",
  "BlightRavagedMap",
  "ValdoMap",
  "Scarab",
  "Essence",
  "Fossil",
  "Oil",
  "Incubator",
  "DeliriumOrb",
  "Omen",
  "Invitation",
  "Resonator",
  "Beast",
  "Vial",
  "ClusterJewel",
  "ForbiddenJewel",
  "BaseType",
  "Tattoo",
  "AllflameEmber",
  "Artifact",
  "DjinnCoin",
  "Runegraft",
  "ShrineBelt",
  "Wombgift",
  "Memory",
  "Astrolabe",
  // poe.ninja's temple type is IncursionTemple: "Temple" answered 404 on every run.
  "IncursionTemple",
  // 3.30 (Covens): the categories poe.ninja added. Ducat, EnshroudingCrystal and Thread are exchange-only.
  "Thread",
  "Corpse",
  "Viscera",
  "Ducat",
  "EnshroudingCrystal",
  "ScryingOrb",
  "Flask",
] as const;

export type NinjaType = (typeof ALL_NINJA_TYPES)[number];

/** Types that use the currency-format stash endpoint (pay/receive structure).
 *  All other types use the item-format stash endpoint. */
export const STASH_CURRENCY_FORMAT = new Set<NinjaType>(["Currency", "Fragment"]);

/**
 * Types where poe.ninja's public UI consumes the Currency Exchange feed.
 * Verified 2026-05-03 by capturing the network requests poe.ninja makes
 * for each category page. For these types, exchange data is canonical
 * (and the only data the public site shows). Stash data still gets ingested
 * so the app can flag stash-only items as low-confidence (the dim-and-don't
 * -count UI in the personal/guild stash view); see
 * `lib/poe-ninja/types.ts:EXCHANGE_CANONICAL_TYPES` in the main repo.
 */
export const EXCHANGE_CANONICAL_TYPES = new Set<NinjaType>([
  "Currency",
  "Fragment",
  "DivinationCard",
  "Scarab",
  "Essence",
  "Fossil",
  "Oil",
  "DeliriumOrb",
  "Omen",
  "Resonator",
  "Tattoo",
  "AllflameEmber",
  "Artifact",
  "DjinnCoin",
  "Runegraft",
  "Astrolabe",
  "Ducat",
  "EnshroudingCrystal",
  "Thread",
]);

// ---------------------------------------------------------------------------
// Stash endpoint response types
// ---------------------------------------------------------------------------

export interface NinjaCurrencyLine {
  currencyTypeName: string;
  chaosEquivalent: number;
  /** A side the feed has no quote for is **omitted**, not sent as null — 2 of
   *  the 7 lines in the committed capture have no `pay` key at all. Optional
   *  rather than required-and-nullable so the captured fixture typechecks as
   *  what it is. */
  pay?: { value: number; listing_count: number } | null;
  receive?: { value: number; listing_count: number } | null;
  paySparkLine: { totalChange: number; data: (number | null)[] };
  receiveSparkLine: { totalChange: number; data: (number | null)[] };
  lowConfidencePaySparkLine: { totalChange: number; data: (number | null)[] };
  lowConfidenceReceiveSparkLine: { totalChange: number; data: (number | null)[] };
  detailsId: string;
}

export interface NinjaCurrencyDetail {
  id: number;
  icon: string;
  name: string;
  /** Absent on some currencies — Scrying Orb carries no tradeId in the
   *  committed capture. Nothing here reads it; only `icon` is used. */
  tradeId?: string;
}

export interface NinjaCurrencyResponse {
  lines: NinjaCurrencyLine[];
  currencyDetails: NinjaCurrencyDetail[];
}

export interface NinjaItemLine {
  id: number;
  name: string;
  baseType: string;
  icon: string;
  chaosValue: number;
  divineValue: number;
  exaltedValue: number;
  count: number;
  listingCount: number;
  detailsId: string;
  sparkLine: { totalChange: number; data: (number | null)[] };
  lowConfidenceSparkLine: { totalChange: number; data: (number | null)[] };
  implicitModifiers?: { text: string; optional: boolean }[];
  explicitModifiers?: { text: string; optional: boolean }[];
  flavourText?: string;
  itemType?: string;
  itemClass?: number;
  levelRequired?: number;
  variant?: string;
  links?: number;
  gemLevel?: number;
  gemQuality?: number;
  corrupted?: boolean;
  stackSize?: number;
  mutatedModifiers?: { text: string; optional: boolean }[];
  // PoE 2 uniques carry these extra blocks on the named-item feed.
  propertyModifiers?: { text: string; optional?: boolean }[];
  requirementModifiers?: { text: string; optional?: boolean }[];
  tradeInfo?: { mod: string; min: number; max: number }[];
}

export interface NinjaItemResponse {
  lines: NinjaItemLine[];
}

// ---------------------------------------------------------------------------
// Exchange endpoint response types
// ---------------------------------------------------------------------------

export interface NinjaExchangeItem {
  id: string;
  name: string;
  image: string;
  category: string;
  detailsId: string;
}

export interface NinjaExchangeLine {
  id: string;
  primaryValue: number;
  volumePrimaryValue: number;
  maxVolumeCurrency: string;
  maxVolumeRate: number;
  sparkline: { totalChange: number; data: (number | null)[] };
}

export interface NinjaExchangeResponse {
  core: {
    items: NinjaExchangeItem[];
    rates: Record<string, number>;
    primary: string;
    secondary: string;
  };
  lines: NinjaExchangeLine[];
  items: NinjaExchangeItem[];
}

// ---------------------------------------------------------------------------
// Enriched row for DB insertion (returned by fetcher)
// ---------------------------------------------------------------------------

export interface NinjaFetchedItem {
  game: string;
  league: string;
  itemName: string;
  chaosValue: number;
  divineValue: number;
  listingCount: number;
  source: NinjaSource;
  ninjaCategory: string;
  icon: string | null;
  detailsId: string;
  sparklineData: (number | null)[] | null;
  totalChange: number | null;
  stackSize?: number | null;
  explicitModifiers?: { text: string; optional: boolean }[] | null;
  variant?: string | null;
  baseType?: string | null;
  links?: number | null;
  itemClass?: number | null;
  itemType?: string | null;
  corrupted?: boolean | null;
  gemLevel?: number | null;
  gemQuality?: number | null;
  levelRequired?: number | null;
  exaltedValue?: number | null;
  count?: number | null;
  volume?: number | null;
  mutatedModifiers?: { text: string; optional: boolean; statId?: string }[] | null;
  /** The two sides of the stash currency feed's quote, both in chaos per unit
   *  and both already de-inverted (see `stash-currency-rows.ts`). Only the
   *  stash Currency/Fragment feed is two-sided, so these are absent on every
   *  item-feed and exchange-feed row, and either side may be absent on a
   *  currency row quoted in one direction only. */
  payValue?: number | null;
  receiveValue?: number | null;
  payListingCount?: number | null;
  receiveListingCount?: number | null;
  /** poe.watch's own verdict on a row it prices (./originator-maps.ts); absent
   *  on poe.ninja's rows, which carry `count`. */
  lowConfidence?: boolean | null;
  // Tooltip source fields (uniques only). flavourText is normalized to lines.
  implicitModifiers?: { text: string; optional?: boolean }[] | null;
  flavourText?: string[] | null;
  propertyModifiers?: { text: string }[] | null;
  requirementModifiers?: { text: string }[] | null;
}
