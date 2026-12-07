// The game verdict: shops (luck) and decisions, side by side (product plan
// LUCK-004, LUCK-005). Never one without the other, and never a single
// "X% luck" number — the user chose two lines on 2026-11-18.
//
// Decisions here are only the ones the maths or the audit can stand behind:
//   - roll vs level (LUCK-004): with the gold you rolled, would levelling
//     first have shown more copies of the units you were building?
//   - notes from rules the audit confirmed predict placement.
// Wording stays conditional ("usual line ... unless"), as everywhere.

import type { DecisionPoint, DecisionWindow, GameVerdict, KeyWindow, MatchSnapshot, MetaData, RoundSnapshot, VerdictDecision } from '../shared/types';
import { readShopLuck, slotChance, championsPerCost, targetsFor, type PoolState } from './luck';
import { boardUnits } from '../ledger/merge';
import { getRuleEvidence, getRuleMeta } from './rules-loader';
import { getChampionName } from '../enrichment/meta-lookup';
import { readDamageMix, damageMixLine } from './damage-mix';
import { readUnlocks } from './unlocks';

// XP to the next level when a set's shop.json has no table: Riot's values up
// to 7->8 (56 before patch 19.1). Above that the check is skipped.
const FALLBACK_XP: Record<string, number> = { '1': 2, '2': 2, '3': 6, '4': 10, '5': 20, '6': 36, '7': 56 };
// Levelling first must show at least this much more to be worth a line.
export const LEVEL_FIRST_MARGIN = 1.25;
// And leave this much gold to roll with afterwards.
const MIN_GOLD_AFTER_LEVEL = 10;
const MIN_ROLLS = 3;

export type { GameVerdict, VerdictDecision };

function poolFor(round: RoundSnapshot, meta: MetaData): PoolState {
  const own = new Map<string, number>();
  for (const b of [round.board, round.bench]) {
    for (const u of boardUnits(b ?? {})) {
      const id = meta.championAliases?.[u.name] ?? u.name;
      own.set(id, (own.get(id) ?? 0) + [0, 1, 3, 9][Math.min(Math.max(Number(u.level) || 1, 1), 3)]);
    }
  }
  return { own, known: new Map(own), holders: new Map() };
}

/**
 * LUCK-004 for one round, or undefined when levelling first was not clearly
 * better. Judged on the highest-cost units being built (held entering the
 * round): those are what a roll-down is for, and cheap bench units would
 * otherwise drown the comparison, since their odds fall as you level.
 */
export function rollVsLevel(round: RoundSnapshot, meta: MetaData, entering?: RoundSnapshot): VerdictDecision | undefined {
  if ((round.rollsSpent ?? 0) < MIN_ROLLS) return undefined;
  const xp = (meta.shop?.xpToNextLevel ?? FALLBACK_XP)[String(round.level)];
  if (!xp) return undefined;
  const gold = round.goldStart;
  if (gold - xp < MIN_GOLD_AFTER_LEVEL) return undefined;
  const held = targetsFor(entering ?? round, meta);
  const topCost = Math.max(0, ...held.map(t => meta.champions?.[t]?.tier ?? 0));
  const targets = held.filter(t => (meta.champions?.[t]?.tier ?? 0) === topCost);
  if (targets.length === 0) return undefined;
  const pool = poolFor(round, meta);
  const perCost = championsPerCost(meta);
  const perShop = (level: number) => targets.reduce((a, t) => a + 5 * (slotChance(t, level, pool, meta, perCost)?.high ?? 0), 0);
  const rollNow = (gold / 2) * perShop(round.level);
  const levelFirst = ((gold - xp) / 2) * perShop(round.level + 1);
  if (rollNow <= 0 || levelFirst < LEVEL_FIRST_MARGIN * rollNow) return undefined;
  const names = targets.slice(0, 3).map(t => getChampionName(t, meta)).join(', ');
  return {
    round: round.label,
    kind: 'roll-vs-level',
    exploratory: true,
    text: `Rolled ${round.rollsSpent} times at level ${round.level} with ${gold}g. For ${names}, levelling to ${round.level + 1} first (${xp}g) and rolling the rest usually shows about ${levelFirst.toFixed(1)} copies instead of ${rollNow.toFixed(1)}, unless the fight that round needed the board now.`,
  };
}

function shopsLine(core: GameVerdict['shops']): string {
  const range = `${Math.round(core.expectedLow)}–${Math.round(core.expected)}`;
  switch (core.read) {
    case 'not-enough': return 'Shops: not enough recorded shops in stages 3–4 to say.';
    case 'below': return `Shops: below what the odds give. In stages 3–4 they showed ${core.shown} copies of the units you were building; ${range} was expected.`;
    case 'above': return `Shops: above what the odds give. In stages 3–4 they showed ${core.shown} copies of the units you were building; ${range} was expected.`;
    default: return `Shops: about average. In stages 3–4 they showed ${core.shown} copies of the units you were building; ${range} was expected.`;
  }
}

export function buildVerdict(match: MatchSnapshot, meta: MetaData, points: DecisionPoint[], windows: DecisionWindow[] = []): GameVerdict {
  const luck = readShopLuck(match, meta);
  const decisions: VerdictDecision[] = [];
  match.rounds.forEach((r, i) => {
    const d = rollVsLevel(r, meta, i > 0 ? match.rounds[i - 1] : undefined);
    if (d) decisions.push(d);
  });
  for (const p of points) {
    const ev = getRuleEvidence(p.ruleId);
    // Candidate rules stay out until newer games confirm them (rules-loader status).
    if (p.ruleId && getRuleMeta(p.ruleId)?.status !== 'candidate' && ev.verdict === 'predictive' && ev.status === 'confirmed') {
      decisions.push({ round: p.round, kind: 'rule', text: p.observed ?? p.ruleId ?? '' });
    }
  }
  decisions.sort((a, b) => key(a.round) - key(b.round));
  const counted = decisions.filter(d => !d.exploratory);
  const n = counted.length;
  // Audited rules mark where a game stood (HP entering a stage, gold held):
  // signs linked to worse finishes, not proof a choice was wrong, so the line
  // calls them warning signs and the windows below show what was done there.
  const decisionsLine = n === 0
    ? 'Decisions: no audited warning sign this game.'
    : `Decisions: ${n} audited warning sign${n === 1 ? '' : 's'}, first at ${counted[0].round}. The moments below show what you had and did there.`;
  const mix = readDamageMix(match);
  const unlocks = readUnlocks(match, meta).map(u => ({ id: u.id, name: getChampionName(u.id, meta), round: u.firstSeen, ...(meta.unlocks?.units?.[u.id]?.condition ? { condition: meta.unlocks.units[u.id].condition } : {}) }));
  return { shops: { ...luck.core, read: luck.read }, decisions, shopsLine: shopsLine({ ...luck.core, read: luck.read }), decisionsLine, keyWindows: rankWindows(match, windows, counted), ...(mix ? { damageMix: mix, damageMixLine: damageMixLine(mix) } : {}), ...(unlocks.length ? { unlocks } : {}) };
}

function key(label: string): number {
  const [s, r] = label.split('-').map(Number);
  return (s || 0) * 100 + (r || 0);
}

// RPT-001: the windows that mattered most. Score = HP lost from entering the
// window to three rounds later, plus 10 per counted decision between this
// window and the next. Exploratory ordering, not a measured weight; at most
// three windows, and only ones where something was lost or flagged.
const MAX_KEY_WINDOWS = 3;
const DECISION_WEIGHT = 10;
export function rankWindows(match: MatchSnapshot, windows: DecisionWindow[], counted: VerdictDecision[]): KeyWindow[] {
  const rounds = match.rounds;
  const hpAt = (i: number) => rounds[Math.max(0, Math.min(i, rounds.length - 1))]?.health ?? 0;
  const ordered = [...windows].sort((a, b) => key(a.round) - key(b.round));
  const scored = ordered.map((w, wi) => {
    const i = rounds.findIndex(r => r.label === w.round);
    const entering = i > 0 ? hpAt(i - 1) : hpAt(i);
    const hpLost = i < 0 ? 0 : Math.max(0, entering - Math.max(0, hpAt(i + 2)));
    const nextKey = wi + 1 < ordered.length ? key(ordered[wi + 1].round) : Infinity;
    const decisions = counted.filter(d => key(d.round) >= key(w.round) && key(d.round) < nextKey).length;
    return { round: w.round, title: w.title, hpLost, decisions, score: hpLost + DECISION_WEIGHT * decisions };
  });
  return scored
    .filter(w => w.score > 0)
    .sort((a, b) => b.score - a.score || key(a.round) - key(b.round))
    .slice(0, MAX_KEY_WINDOWS)
    .map(({ score: _score, ...w }) => w);
}
