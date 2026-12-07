// LUCK-004/005, RPT-001: verdict lines and key windows.
import { describe, it, expect } from 'vitest';
import { rankWindows } from '../src/coach/verdict';
import type { DecisionWindow, MatchSnapshot } from '../src/shared/types';

const rounds = ['2-1', '2-2', '2-3', '3-2', '3-3', '3-5', '4-1', '4-2', '4-3'].map((label, i) => ({ label, health: [100, 100, 98, 90, 80, 70, 54, 40, 30][i] }));
const match = { rounds } as unknown as MatchSnapshot;
const w = (round: string) => ({ round, title: round } as unknown as DecisionWindow);

describe('rankWindows', () => {
  it('orders by HP lost plus counted decisions, at most three, skipping empty windows', () => {
    const out = rankWindows(match, [w('2-1'), w('3-2'), w('4-1')], [{ round: '4-2', kind: 'rule', text: 'x' }]);
    // 4-1: 70 entering -> 30 two rounds on = 40 lost, plus the 4-2 decision
    // 3-2: 98 -> 70 = 28; 2-1: 100 -> 98 = 2
    expect(out).toEqual([
      { round: '4-1', title: '4-1', hpLost: 40, decisions: 1 },
      { round: '3-2', title: '3-2', hpLost: 28, decisions: 0 },
      { round: '2-1', title: '2-1', hpLost: 2, decisions: 0 },
    ]);
  });

  it('leaves out windows where nothing was lost or flagged', () => {
    const flat = { rounds: rounds.map(r => ({ ...r, health: 100 })) } as unknown as MatchSnapshot;
    expect(rankWindows(flat, [w('2-1'), w('3-2')], [])).toEqual([]);
  });
});
