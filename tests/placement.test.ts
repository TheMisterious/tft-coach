// Final placement and its provenance (src/ledger/placement.ts). The order is
// the whole point: GEP's own end-of-match placement, then the live-rank
// fallback, then nothing — and "nothing" must stay distinguishable from a
// real 8th.

import { describe, it, expect } from 'vitest';
import { findFinalPlacement, othersStillIn } from '../src/ledger/placement';
import { reconstructSnapshots } from '../src/ledger/rounds';
import type { LedgerEntry } from '../src/shared/types';

const info = (feature: string, key: string, value: unknown, ts = 1): LedgerEntry =>
  ({ ts, kind: 'info', feature, key, value });

describe('findFinalPlacement', () => {
  it('prefers GEP me.placement over everything else', () => {
    expect(findFinalPlacement([
      info('me', 'rank', 5), info('me', 'placement', 3),
    ])).toEqual({ placement: 3, source: 'gep' });
  });

  it('falls back to the last valid live rank, ignoring rank 0 (still alive)', () => {
    expect(findFinalPlacement([
      info('me', 'rank', 6), info('me', 'rank', 0),
    ])).toEqual({ placement: 6, source: 'rank' });
  });

  it('returns null when the ledger has no placement signal at all', () => {
    expect(findFinalPlacement([info('me', 'rank', 0), info('me', 'health', 12)])).toBeNull();
  });
});

// Two players knocked out in the same round. GEP ranks them by who died first;
// TFT ranks them by HP (least negative higher), then by HP at round start.
describe('same-round eliminations', () => {
  const roundStart = (ts: number): LedgerEntry => ({ ts, kind: 'event', name: 'round_start', data: 'PVP' });
  const roster = (players: Record<string, { health: number; rank: number; localplayer?: boolean }>, ts: number) =>
    info('roster', 'player_status', players, ts);

  // The 2026-11-09 match: both died in 4-6, the opponent first at -1 HP, then
  // the player at -2. GEP said 7th; the game said 8th.
  const ledger = (meFinal: number, foeFinal: number, meStart = 8, foeStart = 10): LedgerEntry[] => [
    roster({ me: { health: meStart, rank: 0, localplayer: true }, foe: { health: foeStart, rank: 0 }, alive: { health: 50, rank: 0 } }, 1),
    roundStart(2),
    roster({ me: { health: meStart, rank: 0, localplayer: true }, foe: { health: foeFinal, rank: 8 }, alive: { health: 50, rank: 0 } }, 3),
    roster({ me: { health: meFinal, rank: 7, localplayer: true }, foe: { health: foeFinal, rank: 8 }, alive: { health: 50, rank: 0 } }, 4),
    info('me', 'rank', 7, 4),
  ];

  it('ranks the more negative HP lower, whatever order GEP saw the deaths in', () => {
    expect(findFinalPlacement(ledger(-2, -1))).toEqual({ placement: 8, source: 'rank' });
    expect(findFinalPlacement(ledger(-1, -2))).toEqual({ placement: 7, source: 'rank' });
  });

  it('breaks an exact HP tie by HP at the start of the round', () => {
    expect(findFinalPlacement(ledger(-3, -3, 12, 5))).toEqual({ placement: 7, source: 'rank' });
    expect(findFinalPlacement(ledger(-3, -3, 5, 12))).toEqual({ placement: 8, source: 'rank' });
  });

  it("keeps GEP's rank when final HP is stale or clamped, as in older ledgers", () => {
    // A positive HP is the last value from before the fatal round.
    expect(findFinalPlacement(ledger(3, -1))).toEqual({ placement: 7, source: 'rank' });
    // Everyone at 0 says nothing about who lost more.
    expect(findFinalPlacement(ledger(0, 0, 4, 20))).toEqual({ placement: 7, source: 'rank' });
  });

  it('leaves a lone elimination alone', () => {
    const solo: LedgerEntry[] = [
      roster({ me: { health: 5, rank: 0, localplayer: true }, foe: { health: -4, rank: 8 } }, 1),
      roundStart(2),
      roster({ me: { health: -6, rank: 7, localplayer: true }, foe: { health: -4, rank: 8 } }, 3),
      info('me', 'rank', 7, 3),
    ];
    expect(findFinalPlacement(solo)).toEqual({ placement: 7, source: 'rank' });
  });

  it('never overrides GEP me.placement', () => {
    expect(findFinalPlacement([...ledger(-2, -1), info('me', 'placement', 7, 5)]))
      .toEqual({ placement: 7, source: 'gep' });
  });

  it('reads the HP each player went out on, not the 0 GEP resets it to later', () => {
    // A ledger kept open to round_end: by then GEP shows every dead player at 0.
    const reset = roster({ me: { health: 0, rank: 7, localplayer: true }, foe: { health: 0, rank: 8 }, alive: { health: 50, rank: 0 } }, 5);
    expect(findFinalPlacement([...ledger(-2, -1), reset])).toEqual({ placement: 8, source: 'rank' });
    expect(findFinalPlacement([...ledger(-1, -2), reset])).toEqual({ placement: 7, source: 'rank' });
  });

  // The 2026-11-20 match: out at 6-2 on 0 HP with three others alive, one on
  // 4 HP, who died in the same round a few seconds later. GEP said 4th; the
  // game said 3rd. The opponent's death only reaches the ledger because the
  // pipeline now waits for the round to end.
  describe('an opponent who dies after the player, in the same round', () => {
    const before = roster({ me: { health: 16, rank: 0, localplayer: true }, foe: { health: 4, rank: 0 }, a: { health: 26, rank: 0 }, b: { health: 22, rank: 0 } }, 1);
    const meOut  = roster({ me: { health: 0, rank: 4, localplayer: true }, foe: { health: 4, rank: 0 }, a: { health: 26, rank: 0 }, b: { health: 22, rank: 0 } }, 3);
    const foeOut = roster({ me: { health: 0, rank: 4, localplayer: true }, foe: { health: -9, rank: 3 }, a: { health: 26, rank: 0 }, b: { health: 22, rank: 0 } }, 6);
    const roundEnd: LedgerEntry = { ts: 7, kind: 'event', name: 'round_end', data: '' };

    it('places the player above them', () => {
      expect(findFinalPlacement([before, roundStart(2), meOut, info('me', 'rank', 4, 3), foeOut, roundEnd]))
        .toEqual({ placement: 3, source: 'rank' });
    });

    it("keeps GEP's rank when the ledger stops at match_end, as it used to", () => {
      expect(findFinalPlacement([before, roundStart(2), meOut, info('me', 'rank', 4, 3)]))
        .toEqual({ placement: 4, source: 'rank' });
    });

    it('leaves a death in a later round alone', () => {
      expect(findFinalPlacement([before, roundStart(2), meOut, info('me', 'rank', 4, 3), roundEnd, roundStart(8),
        roster({ me: { health: 0, rank: 4, localplayer: true }, foe: { health: -9, rank: 3 }, a: { health: 26, rank: 0 }, b: { health: 22, rank: 0 } }, 9)]))
        .toEqual({ placement: 4, source: 'rank' });
    });
  });
});

describe('othersStillIn', () => {
  it('is true while an opponent has no rank and HP above 0', () => {
    expect(othersStillIn({ me: { health: 0, rank: 4, localplayer: true }, foe: { health: 4, rank: 0 } })).toBe(true);
    expect(othersStillIn(JSON.stringify({ me: { health: 0, rank: 4, localplayer: true }, foe: { health: 4, rank: 0 } }))).toBe(true);
  });

  it('is false once every opponent is out, as when the player wins', () => {
    expect(othersStillIn({ me: { health: 20, rank: 0, localplayer: true }, foe: { health: -3, rank: 2 } })).toBe(false);
    expect(othersStillIn({ me: { health: 20, rank: 0, localplayer: true }, foe: { health: -3, rank: 0 } })).toBe(false);
  });

  it('is false without a roster to read', () => {
    expect(othersStillIn(null)).toBe(false);
    expect(othersStillIn('not json')).toBe(false);
  });
});

describe('reconstructSnapshots placement provenance', () => {
  it('marks a placeholder 8th as source none, not as a real placement', () => {
    const snapshot = reconstructSnapshots([info('me', 'health', 12)]);
    expect(snapshot.finalPlacement).toBe(8);
    expect(snapshot.placementSource).toBe('none');
  });

});
