// IVAL-002: the lobby's damage mix from battle_stats.
import { describe, it, expect } from 'vitest';
import { readDamageMix, damageMixLine } from '../src/coach/damage-mix';
import type { MatchSnapshot } from '../src/shared/types';

const fight = (label: string, opp: Array<[number, number, number]>, type = 'PVP') => ({
  label, type, battleStats: { own: [], opponent: opp.map(([p, m, t]) => ({ name: 'x', totalDamage: p + m + t, totalBlocked: 0, healed: 0, shielded: 0, physicalDamage: p, magicDamage: m, trueDamage: t })) },
});

describe('readDamageMix', () => {
  it('sums opponent damage by type from stage 3 player fights', () => {
    const m = { rounds: [fight('2-5', [[9999, 0, 0]]), fight('3-2', [[600, 300, 100]]), fight('4-1', [[400, 500, 100]]), fight('3-7', [[5000, 0, 0]], 'PVE')] } as unknown as MatchSnapshot;
    const mix = readDamageMix(m)!;
    expect(mix.fights).toBe(2);
    expect(mix.physical).toBeCloseTo(0.5);
    expect(mix.magic).toBeCloseTo(0.4);
    expect(damageMixLine(mix)).toContain('50% physical, 40% magic, 10% true');
    expect(damageMixLine(mix)).toContain('Mixed');
  });
  it('says nothing without typed damage', () => {
    expect(readDamageMix({ rounds: [] } as unknown as MatchSnapshot)).toBeUndefined();
  });
});
