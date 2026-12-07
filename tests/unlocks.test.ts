// Set 19 unlockables: reading unlocks from a recording, the two candidate
// rules (UNLOCK_001, UNLOCK_002), and the unlock-aware shop pool.
import { describe, it, expect } from 'vitest';
import { readUnlocks } from '../src/coach/unlocks';
import { checkUnlocks } from '../src/coach/checkers/unlocks';
import { championsPerCost } from '../src/coach/luck';
import type { MatchSnapshot, MetaData, RoundSnapshot } from '../src/shared/types';

const champ = (tier: number, unlock = false) => ({ name: 'x', tier, role: 'flex', traits: [], ...(unlock ? { unlock: true } : {}) });
const meta = {
  champions: { A: champ(2), B: champ(2), ASHE: { ...champ(2, true), name: 'Ashe' }, JINX: { ...champ(4, true), name: 'Jinx' }, C: champ(4) },
  championAliases: {},
  shop: { odds: { '8': [15, 20, 32, 30, 3] }, copiesPerChampion: { '2': 25, '4': 10 }, unlockablesInPoolBeforeUnlock: false },
  unlocks: { rules: { unownedDecayFloor: 0.2, reducedAfterCopiesHeld: 3, reducedForCosts: [4, 5], reductionEndsAtUnlockers: 4 } },
} as unknown as MetaData;

const cell = (name: string, level = 1) => ({ name, level, item_1: '', item_2: '', item_3: '' });
function round(label: string, o: Partial<RoundSnapshot> & { boardUnits?: Array<[string, number]>; benchUnits?: Array<[string, number]> } = {}): RoundSnapshot {
  const board = Object.fromEntries((o.boardUnits ?? [['A', 1]]).map(([n, l], i) => [`c${i}`, cell(n, l)]));
  const bench = Object.fromEntries((o.benchUnits ?? []).map(([n, l], i) => [`b${i}`, cell(n, l)]));
  return { label, type: 'PVP', board, bench, shopsSeen: [], rollsSpent: 0, ...o } as unknown as RoundSnapshot;
}
const match = (rounds: RoundSnapshot[]) => ({ setId: 'set19', rounds } as unknown as MatchSnapshot);

describe('readUnlocks', () => {
  it('first shop appearance is the unlock; counts unowned player rounds until first owned', () => {
    const m = match([
      round('3-1', { shopsSeen: [['A', 'B', 'A', 'B', 'ASHE']] }),
      round('3-2', { shopsSeen: [['ASHE', 'A', 'B', 'A', 'B']] }),
      round('3-3'),
      round('3-4', { type: 'carousel' } as Partial<RoundSnapshot>),
      round('3-5', { benchUnits: [['ASHE', 1]] }),
    ]);
    expect(readUnlocks(m, meta)).toEqual([{ id: 'ASHE', firstSeen: '3-1', firstOwned: '3-5', unownedPlayerRounds: 2, offeredWhileUnowned: 1 }]);
  });
});

describe('UNLOCK_001', () => {
  const left = [
    round('3-1', { shopsSeen: [['A', 'B', 'A', 'B', 'ASHE']] }),
    round('3-2'), round('3-3'),
    round('3-5', { benchUnits: [['ASHE', 1]] }),
  ];
  it('fires when an unlock sat unowned 2+ player rounds and was wanted later', () => {
    const pts = checkUnlocks(match(left), meta).filter(p => p.ruleId === 'UNLOCK_001');
    expect(pts).toHaveLength(1);
    expect(pts[0].round).toBe('3-1');
    expect(pts[0].coaching_text).toContain('20% of normal');
  });
  it('does not fire when the first copy was bought at once, or never wanted', () => {
    const boughtAtOnce = [round('3-1', { shopsSeen: [['ASHE']], benchUnits: [['ASHE', 1]] }), round('3-2'), round('3-3')];
    expect(checkUnlocks(match(boughtAtOnce), meta).filter(p => p.ruleId === 'UNLOCK_001')).toEqual([]);
    const neverWanted = left.slice(0, 3);
    expect(checkUnlocks(match(neverWanted), meta).filter(p => p.ruleId === 'UNLOCK_001')).toEqual([]);
  });
});

describe('UNLOCK_002', () => {
  const opp = (name: string, units: string[]) => ({ opponentName: name, opponentBoardFresh: true, opponentBoard: Object.fromEntries(units.map((u, i) => [`o${i}`, cell(u)])) });
  const rolling = (others: number, held: number) => match([
    round('4-1', { boardUnits: [['JINX', held >= 3 ? 2 : 1]], ...(others > 0 ? opp('P1', ['JINX']) : {}) } as Partial<RoundSnapshot>),
    ...Array.from({ length: Math.max(0, others - 1) }, (_, k) => round(`4-1b${k}`, { boardUnits: [['JINX', 2]], ...opp(`P${k + 2}`, ['JINX']) } as Partial<RoundSnapshot>)),
    round('4-2', { boardUnits: [['JINX', 2]], rollsSpent: 12 }),
  ]);
  it('fires when rolling 10+ with 3+ copies of a 4-cost unlock few players were seen with', () => {
    const pts = checkUnlocks(rolling(1, 3), meta).filter(p => p.ruleId === 'UNLOCK_002');
    expect(pts).toHaveLength(1);
    expect(pts[0].reasonMetrics).toMatchObject({ copiesHeld: 3, rolls: 12, otherUnlockersSeen: 1 });
  });
  it('does not fire once 3 others (4 players) were seen with it, or under 3 copies', () => {
    expect(checkUnlocks(rolling(3, 3), meta).filter(p => p.ruleId === 'UNLOCK_002')).toEqual([]);
    expect(checkUnlocks(rolling(1, 1), meta).filter(p => p.ruleId === 'UNLOCK_002')).toEqual([]);
  });
});

describe('unlock-aware pool', () => {
  it('leaves locked units out until they unlock for you', () => {
    expect(championsPerCost(meta)).toEqual({ 2: 2, 4: 1 });
    expect(championsPerCost(meta, new Set(['ASHE']))).toEqual({ 2: 3, 4: 1 });
  });
});
