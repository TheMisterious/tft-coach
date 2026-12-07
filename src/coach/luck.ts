// Shop luck: how many copies of the units you were building the shops showed,
// against how many the odds and the shared pool predict (product plan
// LUCK-001, LUCK-002, LUCK-005's shop line).
//
// Per shop slot that shows a champion, the chance it is unit t is
//   odds(level, cost of t) * remaining(t) / remaining(all units of that cost)
// where remaining = pool copies minus the copies known to be taken: your
// board and bench (1/3/9 per star), and each opponent's board as last seen in
// a fight. Opponents' benches are never sent, so the low end of the range also
// takes one more copy per opponent who had the unit on board. Luck counts what
// was SHOWN, not bought: buying is a decision, the shop is not.
//
// Observations, not verdicts: the range is the honest part. Shops a slot of
// which is a non-champion offer (Set 18's item offers, Set 19 unlock slots)
// count only their champion slots.

import type { BoardState, MatchSnapshot, MetaData, RoundSnapshot } from '../shared/types';
import { boardUnits } from '../ledger/merge';
import { shopOdds, copiesPerChampion } from './shop-odds';

const COPIES_PER_STAR = [0, 1, 3, 9];
// Per-cost pool when a set has no shop.json (the sizes used since Set 11).
const DEFAULT_COPIES: Record<number, number> = { 1: 30, 2: 25, 3: 18, 4: 10, 5: 9 };

export interface ShopLuckRound {
  round: string;
  level: number;
  shops: number;          // shops with at least one champion slot
  targets: string[];      // base champion ids being built this round
  shown: number;          // target copies the shops showed
  expected: number;       // with only known copies removed (high end)
  expectedLow: number;    // also assuming opponents' benches hold copies (low end)
}

export interface ShopLuck {
  rounds: ShopLuckRound[];
  /** Stages 3 and 4, where rolling decides games. */
  core: { shops: number; shown: number; expected: number; expectedLow: number };
  read: 'below' | 'about' | 'above' | 'not-enough';
}

// Below this many shops with a target in stages 3-4 there is nothing to say.
export const MIN_SHOPS = 10;

function baseId(id: string, meta: MetaData): string {
  return meta.championAliases?.[id] ?? id;
}

function costOf(id: string, meta: MetaData): number | undefined {
  const tier = meta.champions?.[id]?.tier;
  return typeof tier === 'number' && tier >= 1 && tier <= 5 ? tier : undefined;
}

function copiesOn(board: BoardState | undefined, meta: MetaData, into: Map<string, number>): void {
  for (const u of boardUnits(board ?? {})) {
    const star = Math.min(Math.max(Number(u.level) || 1, 1), 3);
    const id = baseId(u.name, meta);
    into.set(id, (into.get(id) ?? 0) + COPIES_PER_STAR[star]);
  }
}

/**
 * Distinct champions of each cost that can appear in a shop: alias forms left
 * out, and, where the set says locked units are out of the pool, unlockables
 * left out unless they are in `unlocked` (unlocked for this player).
 */
export function championsPerCost(meta: MetaData, unlocked?: Set<string>): Record<number, number> {
  const aliases = new Set(Object.keys(meta.championAliases ?? {}));
  const unlockOutOfPool = meta.shop?.unlockablesInPoolBeforeUnlock === false;
  const out: Record<number, number> = {};
  for (const [id, c] of Object.entries(meta.champions ?? {})) {
    if (aliases.has(id)) continue;
    if (unlockOutOfPool && (c as { unlock?: boolean }).unlock && !unlocked?.has(id)) continue;
    const cost = costOf(id, meta);
    if (cost) out[cost] = (out[cost] ?? 0) + 1;
  }
  return out;
}

export interface PoolState {
  own: Map<string, number>;
  known: Map<string, number>;          // own + opponents' last seen boards
  holders: Map<string, number>;        // opponents with the unit on their last seen board
}

/** Chance one champion slot shows unit `id`, high and low ends. Undefined when the set has no pool data for its cost. */
export function slotChance(id: string, level: number, pool: PoolState, meta: MetaData, perCost = championsPerCost(meta)): { high: number; low: number } | undefined {
  const cost = costOf(id, meta);
  if (!cost) return undefined;
  const copies = copiesPerChampion(cost, meta) ?? DEFAULT_COPIES[cost];
  const n = perCost[cost];
  if (!copies || !n) return undefined;
  let takenOfCost = 0;
  for (const [u, k] of pool.known) if (costOf(u, meta) === cost) takenOfCost += k;
  const totalLeft = Math.max(1, copies * n - takenOfCost);
  const left = Math.max(0, copies - (pool.known.get(id) ?? 0));
  const leftLow = Math.max(0, left - (pool.holders.get(id) ?? 0));
  const odds = shopOdds(level, cost, meta) / 100;
  return { high: odds * left / totalLeft, low: odds * leftLow / totalLeft };
}

/** Units being built this round: held, not yet 3-star. */
export function targetsFor(round: RoundSnapshot, meta: MetaData): string[] {
  const own = new Map<string, number>();
  copiesOn(round.board, meta, own);
  copiesOn(round.bench, meta, own);
  return [...own].filter(([id, k]) => k > 0 && k < 9 && costOf(id, meta)).map(([id]) => id);
}

export function readShopLuck(match: MatchSnapshot, meta: MetaData): ShopLuck {
  // Unlockables join your pool once they unlock for you: from the round they
  // first show in your shop, board or bench (src/coach/unlocks.ts).
  const unlocked = new Set<string>();
  let perCost = championsPerCost(meta, unlocked);
  const lastSeen = new Map<string, BoardState>(); // opponent -> last board seen in a fight
  const rounds: ShopLuckRound[] = [];

  let previous: RoundSnapshot | undefined;
  for (const r of match.rounds) {
    const before = unlocked.size;
    for (const id of [...(r.shopsSeen ?? []).flat(), ...boardUnits(r.board ?? {}).map(u => u.name), ...boardUnits(r.bench ?? {}).map(u => u.name)]) {
      const b = id ? baseId(id, meta) : '';
      if (b && (meta.champions?.[b] as { unlock?: boolean } | undefined)?.unlock) unlocked.add(b);
    }
    if (unlocked.size !== before) perCost = championsPerCost(meta, unlocked);
    const own = new Map<string, number>();
    copiesOn(r.board, meta, own);
    copiesOn(r.bench, meta, own);
    const known = new Map(own);
    const holders = new Map<string, number>();
    for (const board of lastSeen.values()) {
      const theirs = new Map<string, number>();
      copiesOn(board, meta, theirs);
      for (const [id, k] of theirs) {
        known.set(id, (known.get(id) ?? 0) + k);
        holders.set(id, (holders.get(id) ?? 0) + 1);
      }
    }
    const pool: PoolState = { own, known, holders };
    // Targets come from what was held ENTERING the round: units bought from
    // this round's shops would otherwise count as "what you were building",
    // and the shops that showed them would read as lucky (measured: +20% on
    // every recorded game before this).
    const targets = previous ? targetsFor(previous, meta) : [];

    let shops = 0, shown = 0, expected = 0, expectedLow = 0;
    if (targets.length > 0) {
      for (const shop of r.shopsSeen ?? []) {
        const championSlots = shop.filter(id => id && costOf(baseId(id, meta), meta)).length;
        if (championSlots === 0) continue;
        shops++;
        for (const t of targets) {
          const p = slotChance(t, r.level, pool, meta, perCost);
          if (!p) continue;
          expected += championSlots * p.high;
          expectedLow += championSlots * p.low;
          shown += shop.filter(id => id && baseId(id, meta) === t).length;
        }
      }
    }
    if (shops > 0) rounds.push({ round: r.label, level: r.level, shops, targets, shown, expected, expectedLow });

    if (r.opponentName && r.opponentBoardFresh) lastSeen.set(r.opponentName, r.opponentBoard);
    previous = r;
  }

  const coreRounds = rounds.filter(x => { const s = Number(x.round.split('-')[0]); return s === 3 || s === 4; });
  const core = coreRounds.reduce((a, x) => ({ shops: a.shops + x.shops, shown: a.shown + x.shown, expected: a.expected + x.expected, expectedLow: a.expectedLow + x.expectedLow }), { shops: 0, shown: 0, expected: 0, expectedLow: 0 });
  return { rounds, core, read: luckRead(core) };
}

// The shown count is compared with the low-to-high expected range, widened
// by a quarter on each side: shop counts in one game are noisy, and only a
// clear miss or surplus is worth a line.
export function luckRead(core: ShopLuck['core']): ShopLuck['read'] {
  if (core.shops < MIN_SHOPS || core.expected <= 0) return 'not-enough';
  if (core.shown < 0.75 * core.expectedLow) return 'below';
  if (core.shown > 1.25 * core.expected) return 'above';
  return 'about';
}
