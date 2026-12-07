// UNLOCK_001, UNLOCK_002: CANDIDATE rules (defined 2026-12-07, status in
// data/sets/set19/rules.season.json). Hidden from reports until games
// recorded after that date confirm them. No Set 19 game had been recorded
// when they were written, so their thresholds come from Riot's stated rules
// (src/coach/unlocks.ts), not from tuning on games.
//
// UNLOCK_001 — unlocked, left unowned, then wanted. The unit first showed
// at round A; you ended 2+ player rounds holding no copy; you held it later.
// Riot lowers an unowned unlocked unit's shop odds (to 20% of normal) until
// you buy one, so the copies you later wanted were rarer while you waited.
//
// UNLOCK_002 — rolling for more copies of a 4-/5-cost unlockable few
// players have. Entering a stage 3+ round you held 3-8 copies, then rolled
// 10+ times, while fewer than four players (you included) were seen with
// it. Riot cuts its odds in exactly that spot.

import type { DecisionPoint, MatchSnapshot, MetaData } from '../../shared/types';
import { getChampionName } from '../../enrichment/meta-lookup';
import { readUnlocks, unlockRules, copiesHeld, isUnlockable, opponentsSeenWith } from '../unlocks';

const MIN_UNOWNED_PLAYER_ROUNDS = 2;
const MIN_ROLLS = 10;

function stageOf(label: string): number {
  return Number(label.split('-')[0]) || 0;
}

export function checkUnlocks(match: MatchSnapshot, meta: MetaData): DecisionPoint[] {
  if (!Object.values(meta.champions ?? {}).some(c => (c as { unlock?: boolean }).unlock)) return [];
  return [...checkUnlockedLeftUnowned(match, meta), ...checkRareUnlockThreeStar(match, meta)];
}

function checkUnlockedLeftUnowned(match: MatchSnapshot, meta: MetaData): DecisionPoint[] {
  const floor = Math.round(100 * unlockRules(meta).unownedDecayFloor);
  const points: DecisionPoint[] = [];
  for (const u of readUnlocks(match, meta)) {
    if (!u.firstOwned || u.unownedPlayerRounds < MIN_UNOWNED_PLAYER_ROUNDS) continue;
    const name = getChampionName(u.id, meta);
    points.push({
      ruleId: 'UNLOCK_001',
      round: u.firstSeen,
      category: 'rolling',
      severity: 'minor',
      observed: `${name} unlocked around ${u.firstSeen}; you held no copy for ${u.unownedPlayerRounds} player rounds and picked it up at ${u.firstOwned}`,
      recommended: `Buying the first copy of an unlock you might play keeps it at normal shop odds`,
      reasonMetrics: { unit: name, firstSeen: u.firstSeen, firstOwned: u.firstOwned, unownedPlayerRounds: u.unownedPlayerRounds, offeredWhileUnowned: u.offeredWhileUnowned },
      coaching_text: `${name} first showed in your shop around ${u.firstSeen}, which is when it unlocked. You held no copy through ${u.unownedPlayerRounds} player rounds (it was offered ${u.offeredWhileUnowned} more time${u.offeredWhileUnowned === 1 ? '' : 's'} in that stretch) and then picked it up at ${u.firstOwned}. While you hold no copy, Riot lowers an unlocked unit's shop odds step by step, down to ${floor}% of normal, and buying one puts them back. The usual line for an unlock you might play is to buy the first copy and keep it on the bench, unless the bench slot or the gold mattered more that round.`,
    });
  }
  return points;
}

function checkRareUnlockThreeStar(match: MatchSnapshot, meta: MetaData): DecisionPoint[] {
  const rules = unlockRules(meta);
  const points: DecisionPoint[] = [];
  const done = new Set<string>();
  match.rounds.forEach((r, i) => {
    if (i === 0 || stageOf(r.label) < 3 || (r.rollsSpent ?? 0) < MIN_ROLLS) return;
    const entering = match.rounds[i - 1];
    for (const id of new Set([...Object.keys(meta.champions ?? {})].filter(id => isUnlockable(id, meta)))) {
      if (done.has(id)) continue;
      const cost = meta.champions[id]?.tier ?? 0;
      if (!rules.reducedForCosts.includes(cost)) continue;
      const held = copiesHeld(entering, id, meta);
      if (held < rules.reducedAfterCopiesHeld || held >= 9) continue;
      const others = opponentsSeenWith(match, i, id, meta);
      if (others + 1 >= rules.reductionEndsAtUnlockers) continue;
      done.add(id);
      const name = getChampionName(id, meta);
      points.push({
        ruleId: 'UNLOCK_002',
        round: r.label,
        category: 'rolling',
        severity: 'moderate',
        observed: `Rolled ${r.rollsSpent} times at ${r.label} holding ${held} copies of ${name} (${cost}-cost unlockable); ${others} other player${others === 1 ? ' was' : 's were'} seen with it`,
        recommended: `Rolling for a 3-star of a rarely unlocked ${cost}-cost unit is the usual spot to stop and level or upgrade elsewhere`,
        reasonMetrics: { unit: name, cost, copiesHeld: held, rolls: r.rollsSpent, otherUnlockersSeen: others },
        coaching_text: `Entering ${r.label} you held ${held} copies of ${name}, a ${cost}-cost unlockable, and rolled ${r.rollsSpent} times. Riot cuts a ${cost}-cost unlock's shop odds once you hold ${rules.reducedAfterCopiesHeld} copies while fewer than ${rules.reductionEndsAtUnlockers} players have it unlocked, and only ${others} other player${others === 1 ? ' was' : 's were'} seen fielding it, so each roll found fewer copies than the normal odds give. The usual line is to put that gold into a level or other upgrades, unless the 3-star alone wins the game.`,
      });
    }
  });
  return points;
}
