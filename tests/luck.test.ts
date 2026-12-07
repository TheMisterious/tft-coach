// LUCK-001/002/005: target units, expected copies per shop, and the luck read.
import { describe, it, expect } from 'vitest';
import { slotChance, championsPerCost, targetsFor, luckRead, readShopLuck, type PoolState } from '../src/coach/luck';
import type { MatchSnapshot, MetaData, RoundSnapshot } from '../src/shared/types';

const champ = (tier: number, extra = {}) => ({ name: 'x', tier, role: 'flex', traits: [], ...extra });
const meta = {
  champions: { A: champ(1), B: champ(1), C: champ(1), D: champ(4), U: champ(1, { unlock: true }), A_form: champ(1) },
  championAliases: { A_form: 'A' },
  shop: { odds: { '3': [75, 25, 0, 0, 0], '8': [15, 20, 32, 30, 3] }, copiesPerChampion: { '1': 30, '4': 10 }, unlockablesInPoolBeforeUnlock: false },
} as unknown as MetaData;
const pool = (known: Record<string, number> = {}, holders: Record<string, number> = {}): PoolState =>
  ({ own: new Map(), known: new Map(Object.entries(known)), holders: new Map(Object.entries(holders)) });

describe('slot chance', () => {
  it('counts shop champions per cost without alias forms or locked unlockables', () => {
    expect(championsPerCost(meta)).toEqual({ 1: 3, 4: 1 });
  });
  it('is odds x copies left / all copies left of that cost', () => {
    // level 3: 75% 1-cost; 3 one-costs x 30 = 90 copies, none taken
    expect(slotChance('A', 3, pool(), meta)!.high).toBeCloseTo(0.75 * 30 / 90);
    // 9 copies of A held: 21 of A left out of 81
    expect(slotChance('A', 3, pool({ A: 9 }), meta)!.high).toBeCloseTo(0.75 * 21 / 81);
  });
  it('low end also takes a copy per opponent holding the unit', () => {
    const p = slotChance('A', 3, pool({ A: 3 }, { A: 2 }), meta)!;
    expect(p.low).toBeCloseTo(0.75 * 25 / 87);
    expect(p.low).toBeLessThan(p.high);
  });
  it('a cost the level cannot roll has zero chance', () => {
    expect(slotChance('D', 3, pool(), meta)!.high).toBe(0);
  });
});

describe('targets', () => {
  it('are held units below 3-star, with forms read as their base unit', () => {
    const r = { board: { c1: { name: 'A_form', level: 2, item_1: '', item_2: '', item_3: '' }, c2: { name: 'B', level: 3, item_1: '', item_2: '', item_3: '' } }, bench: {} } as unknown as RoundSnapshot;
    expect(targetsFor(r, meta)).toEqual(['A']);
  });
});

describe('luck read', () => {
  it('needs enough shops', () => {
    expect(luckRead({ shops: 5, shown: 0, expected: 4, expectedLow: 3 })).toBe('not-enough');
  });
  it('below / about / above against the widened range', () => {
    expect(luckRead({ shops: 20, shown: 2, expected: 10, expectedLow: 8 })).toBe('below');
    expect(luckRead({ shops: 20, shown: 9, expected: 10, expectedLow: 8 })).toBe('about');
    expect(luckRead({ shops: 20, shown: 14, expected: 10, expectedLow: 8 })).toBe('above');
  });
  it('counts shown copies, in stage 3-4 shops, of units held entering the round', () => {
    const round = (label: string, shops: string[][]) => ({
      label, level: 3, board: { c1: { name: 'A', level: 1, item_1: '', item_2: '', item_3: '' } }, bench: {}, shopsSeen: shops,
    }) as unknown as RoundSnapshot;
    const m = { rounds: [round('2-1', [['A', 'A', 'A', 'A', 'A']]), round('3-1', [['A', 'B', 'C', 'A', 'B']])] } as unknown as MatchSnapshot;
    const luck = readShopLuck(m, meta);
    expect(luck.core.shops).toBe(1);
    expect(luck.core.shown).toBe(2);
    expect(luck.core.expected).toBeCloseTo(5 * 0.75 * 29 / 89);
  });
});
