// What kind of damage the lobby hit you with (product plan IVAL-002): the
// physical / magic / true split of every opponent unit's damage in your
// player fights, from battle_stats (FND-001). The item model weighs armor
// against magic resist with it; the report shows it as one line.

import type { DamageMix, MatchSnapshot } from '../shared/types';

// Below this much typed damage there is nothing to say.
const MIN_TOTAL = 1000;

export function readDamageMix(match: MatchSnapshot, fromStage = 3): DamageMix | undefined {
  let physical = 0, magic = 0, trueDmg = 0, fights = 0;
  for (const r of match.rounds) {
    if (r.type !== 'PVP' || (Number(r.label.split('-')[0]) || 0) < fromStage) continue;
    const opp = r.battleStats?.opponent ?? [];
    if (!opp.some(u => u.physicalDamage !== undefined)) continue;
    fights++;
    for (const u of opp) {
      physical += u.physicalDamage ?? 0;
      magic += u.magicDamage ?? 0;
      trueDmg += u.trueDamage ?? 0;
    }
  }
  const total = physical + magic + trueDmg;
  if (total < MIN_TOTAL || fights === 0) return undefined;
  return { fights, physical: physical / total, magic: magic / total, true: trueDmg / total };
}

export function damageMixLine(mix: DamageMix): string {
  const pct = (x: number) => `${Math.round(100 * x)}%`;
  const lean = mix.physical >= 0.65 ? ' Mostly physical: armor goes further than magic resist.'
    : mix.magic >= 0.65 ? ' Mostly magic: magic resist goes further than armor.'
    : ' Mixed: items with both armor and magic resist go further than one stat alone.';
  return `What hit you (stages 3+, ${mix.fights} fights): ${pct(mix.physical)} physical, ${pct(mix.magic)} magic, ${pct(mix.true)} true.${lean}`;
}
