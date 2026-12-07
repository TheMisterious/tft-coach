// Shop odds and the shared champion pool, per set (data/sets/set{N}/shop.json,
// product plan FND-004). Moved out of rolling.ts, whose hardcoded table was
// labelled Set 17 and silently applied to every later set.

import type { MetaData, ShopData } from '../shared/types';

// The Set 17/18 table, used only when a set has no shop.json.
const FALLBACK_ODDS: Record<string, number[]> = {
  '1': [100, 0, 0, 0, 0], '2': [100, 0, 0, 0, 0], '3': [75, 25, 0, 0, 0], '4': [55, 30, 15, 0, 0], '5': [45, 33, 20, 2, 0],
  '6': [30, 40, 25, 5, 0], '7': [19, 30, 40, 10, 1], '8': [15, 20, 32, 30, 3], '9': [10, 17, 25, 33, 15], '10': [5, 10, 20, 40, 25],
};

function oddsTable(meta?: MetaData): Record<string, number[]> {
  return meta?.shop?.odds ?? FALLBACK_ODDS;
}

/** Highest level the set's table covers. */
export function maxShopLevel(meta?: MetaData): number {
  return Math.max(...Object.keys(oddsTable(meta)).map(Number));
}

/** Percent chance one shop slot rolls a unit of this cost at this level (costs 1-5). */
export function shopOdds(level: number, cost: number, meta?: MetaData): number {
  const table = oddsTable(meta);
  const lv = Math.min(Math.max(Math.round(level) || 1, 1), maxShopLevel(meta));
  const row = table[String(lv)] ?? FALLBACK_ODDS['10'];
  if (cost < 1 || cost > 5) return 0; // 7-costs come through unlocks, not the odds table
  return row[cost - 1] ?? 0;
}

/** Copies of one champion of this cost in the shared pool, or undefined when the set has no data. */
export function copiesPerChampion(cost: number, meta?: MetaData): number | undefined {
  return meta?.shop?.copiesPerChampion?.[String(cost)];
}

export type { ShopData };
