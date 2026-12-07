// FND-001: battle_stats carries the damage-type split (phy_/mag_/true_ dmg and
// blocked); the parser used to keep only the totals.
import { describe, it, expect } from 'vitest';
import { reconstructSnapshots } from '../src/ledger/rounds';
import type { LedgerEntry } from '../src/shared/types';

let ts = 1;
const info = (feature: string, key: string, value: unknown): LedgerEntry => ({ ts: ts++, kind: 'info', feature, key, value } as LedgerEntry);
const event = (name: string, data: unknown = ''): LedgerEntry => ({ ts: ts++, kind: 'event', name, data } as LedgerEntry);
const unit = (name: string) => ({ name, level: '1', item_1: '', item_2: '', item_3: '' });

function ledger(units: Array<Record<string, unknown>>): LedgerEntry[] {
  return [
    info('match_info', 'game_mode', 'TFT'),
    info('roster', 'player_status', { Me: { health: 100, xp: 4, localplayer: true }, Them: { health: 100, xp: 4, localplayer: false } }),
    info('match_info', 'round_type', { stage: '3-2', type: 'PVP', native_name: 'PVP' }),
    event('round_start', { type: 'PVP' }),
    info('board', 'board_pieces', { cell_1: unit('DA_19_Ahri') }),
    info('match_info', 'battle_stats', [
      { team: 0, units },
      { team: 7, units: [{ name: 'DA_Varus19', total_dmg: 500, phy_dmg: 500, mag_dmg: 0, true_dmg: 0, total_blocked: 0 }] },
    ]),
    event('round_end'),
  ];
}

describe('battle_stats damage types', () => {
  it('keeps the physical / magic / true split for both sides', () => {
    const r = reconstructSnapshots(ledger([
      { name: 'DA_19_Ahri', total_dmg: 1000, phy_dmg: 100, mag_dmg: 850, true_dmg: 50, total_blocked: 300, phy_blocked: 200, mag_blocked: 100, true_blocked: 0, healed: 0, shielded: 0 },
    ])).rounds[0];
    expect(r.battleStats?.own[0]).toMatchObject({ totalDamage: 1000, physicalDamage: 100, magicDamage: 850, trueDamage: 50, physicalBlocked: 200, magicBlocked: 100, trueBlocked: 0 });
    expect(r.battleStats?.opponent[0]).toMatchObject({ physicalDamage: 500, magicDamage: 0 });
  });

  it('leaves a type GEP did not send undefined, not 0', () => {
    const r = reconstructSnapshots(ledger([{ name: 'DA_19_Ahri', total_dmg: 1000 }])).rounds[0];
    expect(r.battleStats?.own[0].totalDamage).toBe(1000);
    expect(r.battleStats?.own[0].physicalDamage).toBeUndefined();
  });
});
