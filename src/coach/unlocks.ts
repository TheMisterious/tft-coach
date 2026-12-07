// Unlockable champions (Set 19; the same rules as Set 16 "Lore & Legends").
//
// Riot's rules (19.1 notes): a locked unit is out of your shops until you
// finish its quest; it then shows in the rightmost slot on your next roll.
// While you hold no copy, an unlocked unit shows less and less, down to 20%
// of normal, until you buy one. Copies are shared between the players who
// unlocked it. A 4- or 5-cost one shows less once you hold 3 copies, while
// fewer than four players have it unlocked.
//
// The recording never says "unlocked". What it shows is the unit's first
// appearance in your shop, board or bench — the unlock moment, give or take
// a roll — and from then on whether you held a copy. Conditions to unlock
// (data/sets/set19/unlocks.json) are shown as text, not checked.

import type { BoardState, MatchSnapshot, MetaData, RoundSnapshot, UnlockRules } from '../shared/types';
import { boardUnits } from '../ledger/merge';

export const DEFAULT_UNLOCK_RULES: UnlockRules = {
  unownedDecayFloor: 0.2,
  reducedAfterCopiesHeld: 3,
  reducedForCosts: [4, 5],
  reductionEndsAtUnlockers: 4,
};

export function unlockRules(meta: MetaData): UnlockRules {
  return { ...DEFAULT_UNLOCK_RULES, ...(meta.unlocks?.rules ?? {}) };
}

function base(id: string, meta: MetaData): string {
  return meta.championAliases?.[id] ?? id;
}

export function isUnlockable(id: string, meta: MetaData): boolean {
  return (meta.champions?.[base(id, meta)] as { unlock?: boolean } | undefined)?.unlock === true;
}

export function copiesHeld(round: RoundSnapshot | undefined, id: string, meta: MetaData): number {
  if (!round) return 0;
  let n = 0;
  for (const b of [round.board, round.bench]) {
    for (const u of boardUnits(b ?? {})) {
      if (base(u.name, meta) === id) n += [0, 1, 3, 9][Math.min(Math.max(Number(u.level) || 1, 1), 3)];
    }
  }
  return n;
}

function onBoard(board: BoardState | undefined, id: string, meta: MetaData): boolean {
  return boardUnits(board ?? {}).some(u => base(u.name, meta) === id);
}

export interface UnlockRead {
  id: string;
  firstSeen: string;               // first round it was in your shop, board or bench
  firstOwned?: string;             // first round you ended holding a copy
  unownedPlayerRounds: number;     // player rounds after firstSeen ending with no copy, before firstOwned
  offeredWhileUnowned: number;     // shop appearances in those rounds
}

/** Every unlockable that showed up for you this match, in order of appearance. */
export function readUnlocks(match: MatchSnapshot, meta: MetaData): UnlockRead[] {
  const reads = new Map<string, UnlockRead>();
  for (const r of match.rounds) {
    const seenNow = new Set<string>();
    for (const shop of r.shopsSeen ?? []) for (const id of shop) if (id && isUnlockable(id, meta)) seenNow.add(base(id, meta));
    for (const b of [r.board, r.bench]) for (const u of boardUnits(b ?? {})) if (isUnlockable(u.name, meta)) seenNow.add(base(u.name, meta));

    for (const id of seenNow) if (!reads.has(id)) reads.set(id, { id, firstSeen: r.label, unownedPlayerRounds: 0, offeredWhileUnowned: 0 });

    for (const read of reads.values()) {
      if (read.firstOwned) continue;
      if (copiesHeld(r, read.id, meta) > 0) { read.firstOwned = r.label; continue; }
      if (r.label === read.firstSeen) continue;
      if (r.type === 'PVP') read.unownedPlayerRounds++;
      for (const shop of r.shopsSeen ?? []) read.offeredWhileUnowned += shop.filter(id => id && base(id, meta) === read.id).length;
    }
  }
  return [...reads.values()];
}

/** Opponents whose last board seen in a fight up to this round held the unit: a lower bound on who else unlocked it. */
export function opponentsSeenWith(match: MatchSnapshot, uptoIndex: number, id: string, meta: MetaData): number {
  const last = new Map<string, BoardState>();
  for (let i = 0; i <= uptoIndex && i < match.rounds.length; i++) {
    const r = match.rounds[i];
    if (r.opponentName && r.opponentBoardFresh) last.set(r.opponentName, r.opponentBoard);
  }
  return [...last.values()].filter(b => onBoard(b, id, meta)).length;
}
