// Which game data each recording actually holds, per set (product plan CAP-001).
//
//   npx ts-node --transpile-only scripts/capture-health.ts
//
// Reads every ledger in the default dirs (override with TFT_LEDGER_DIRS,
// semicolon-separated), rebuilds it with the live parser, and prints one table
// per set: games, fragments, late starts, placement source, and per-round gaps
// (no shop, no fight result, no fresh opponent board, no battle stats, no
// damage types), plus game-level signals (augment names, scouting feed,
// end-of-game stats, private signals still on disk).
import '../tests/setup/fetch-polyfill';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { LedgerEntry } from '../src/shared/types';
import { reconstructSnapshots } from '../src/ledger/rounds';
import { findFinalPlacement } from '../src/ledger/placement';
import { isUsableCapture } from '../src/coach/coverage';
import { isPrivateSignal } from '../src/capture/private-signals';

const DEFAULT_DIRS = ['F:/1. project/tft_coach/ledgers', 'C:/Users/Admin/Documents/TFT-Coach/ledgers'];
const dirs = process.env.TFT_LEDGER_DIRS ? process.env.TFT_LEDGER_DIRS.split(';').filter(Boolean) : DEFAULT_DIRS;

interface Tally { [k: string]: number }
const bySet: Record<string, Tally> = {};
const bump = (set: string, k: string, n = 1) => { (bySet[set] ??= {})[k] = (bySet[set][k] ?? 0) + n; };
const stage = (label: string) => Number(label.split('-')[0]) || 0;

const { log, warn, info } = console;
console.log = console.warn = console.info = () => {};
const seen = new Set<string>();
for (const dir of dirs) {
  let names: string[] = [];
  try { names = fs.readdirSync(dir).filter(n => n.endsWith('.jsonl')); } catch { continue; }
  for (const name of names) {
    const buf = fs.readFileSync(path.join(dir, name));
    const digest = crypto.createHash('sha256').update(buf).digest('hex');
    if (seen.has(digest)) continue;
    seen.add(digest);
    const entries: LedgerEntry[] = buf.toString('utf-8').split('\n').filter(Boolean)
      .map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    let m;
    try { m = reconstructSnapshots(entries); } catch { bump('unreadable', 'files'); continue; }
    const set = m.setId ?? 'unknown';
    bump(set, 'files');
    if (!isUsableCapture(m)) { bump(set, 'fragments'); continue; }
    bump(set, 'games');
    if (m.capture?.missedStart) bump(set, 'late starts');
    bump(set, `placement: ${findFinalPlacement(entries)?.source ?? 'none'}`);
    const keys = new Set(entries.map(e => e.kind === 'info' ? `${e.feature}.${e.key}` : `event:${e.name}`));
    if (entries.some(e => e.kind === 'info' && isPrivateSignal(e.feature, e.key))) bump(set, 'games with private signals on disk');
    if (keys.has('end_game_tft.tft_end_game_stats')) bump(set, 'games with end-of-game stats');
    if (m.capture?.scoutingSeen) bump(set, 'games with scouting feed');
    const augNamed = entries.some(e => e.kind === 'info' && e.feature === 'me' && e.key === 'picked_augment' && /"name":"[^"]+"/.test(JSON.stringify(e.value)));
    if (augNamed) bump(set, 'games with augment names');
    for (const r of m.rounds) {
      if (stage(r.label) < 2) continue;
      bump(set, 'rounds');
      if (!r.shopsSeen?.length) bump(set, 'rounds: no shop');
      if (r.type !== 'PVP') continue;
      bump(set, 'pvp');
      if (!r.outcome) bump(set, 'pvp: no result');
      if (!r.opponentBoardFresh) bump(set, 'pvp: no fresh opponent board');
      if (!r.battleStats?.own?.length) bump(set, 'pvp: no battle stats');
      else if (!r.battleStats.opponent.some(u => u.physicalDamage !== undefined)) bump(set, 'pvp: no damage types');
    }
  }
}
Object.assign(console, { log, warn, info });

const pct = (t: Tally, k: string, of: string) => `${t[k] ?? 0}/${t[of] ?? 0} (${Math.round(100 * (t[k] ?? 0) / Math.max(1, t[of] ?? 0))}%)`;
for (const [set, t] of Object.entries(bySet).sort()) {
  log(`\n## ${set}: ${t.files ?? 0} files, ${t.games ?? 0} games, ${t.fragments ?? 0} fragments`);
  for (const k of Object.keys(t).filter(k => k.startsWith('placement:')).sort()) log(`  ${k} ${t[k]}`);
  for (const k of ['late starts', 'games with augment names', 'games with scouting feed', 'games with end-of-game stats', 'games with private signals on disk']) log(`  ${k}: ${pct(t, k, 'games')}`);
  log(`  rounds (2-1 on): ${t.rounds ?? 0}; no shop ${pct(t, 'rounds: no shop', 'rounds')}`);
  for (const k of ['pvp: no result', 'pvp: no fresh opponent board', 'pvp: no battle stats', 'pvp: no damage types']) log(`  ${k}: ${pct(t, k, 'pvp')}`);
}
