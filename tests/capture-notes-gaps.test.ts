// CAP-005: the report names missing game feeds and missing set data.
import { describe, it, expect } from 'vitest';
import { captureNotes } from '../src/coach/coverage';
import type { MatchSnapshot, MetaData } from '../src/shared/types';

const match = (capture: Partial<NonNullable<MatchSnapshot['capture']>> = {}, setId = 'set19') => ({
  pseudoMatchId: 't', setId, gameMode: 'tft', rounds: [], finalPlacement: 4, placementSource: 'rank',
  finalBoard: {}, augments: ['x'], godPicks: [],
  capture: { missedStart: false, goldSeen: true, healthSeen: true, levelSeen: true, boardSeen: true, shopSeen: true, augmentsSeen: true, spectatorRoundsDropped: 0, ...capture },
} as unknown as MatchSnapshot);
const meta = (over: Partial<MetaData> = {}) => ({ traitBreakpoints: [{ trait: 'A', tiers: [2] }], carryBis: { X: {} }, ...over } as unknown as MetaData);

describe('captureNotes gaps', () => {
  it('names a feed that was down', () => {
    expect(captureNotes(match({ gepMissing: ['store'] }), meta())).toContain("The game's data feed for shops was down this match, so anything built on it was skipped.");
  });
  it('says when a set has no trait breakpoints or item builds yet', () => {
    const notes = captureNotes(match(), meta({ traitBreakpoints: [], carryBis: {} }));
    expect(notes).toContain("Set 19 trait breakpoints aren't loaded yet, so traits and comps were not checked.");
    expect(notes).toContain("Set 19 item builds aren't loaded yet, so item advice is general, not unit by unit.");
  });
  it('says nothing extra for a fully covered match', () => {
    expect(captureNotes(match(), meta())).toEqual([]);
  });
  it('one note when the whole set folder is missing', () => {
    expect(captureNotes(match(), meta({ setDataMissing: true }))).toEqual(["CoachV doesn't have this set's data yet, so only economy, HP, leveling and streak were checked."]);
  });
});
