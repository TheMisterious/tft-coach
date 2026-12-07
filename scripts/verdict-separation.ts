// Does the game verdict separate top-4 from bottom-4 games? (product plan LUCK-005 validation)
//
//   npx ts-node --transpile-only scripts/verdict-separation.ts
//
// Per recorded game with a real placement: shop luck (shown / middle of the
// expected range, stages 3-4), roll-vs-level flags, and audited-rule
// decisions. Prints top-4 vs bottom-4 means with a bootstrap 95% interval of
// the difference. One player's games: exploratory, not proof.
import '../tests/setup/fetch-polyfill';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { LedgerEntry } from '../src/shared/types';
import { reconstructSnapshots } from '../src/ledger/rounds';
import { detectSet, loadMeta } from '../src/enrichment/meta-lookup';
import { isUsableCapture } from '../src/coach/coverage';
import { extractDecisionPoints } from '../src/coach/rule-engine';
import { buildVerdict } from '../src/coach/verdict';

const DEFAULT_DIRS = ['F:/1. project/tft_coach/ledgers', 'C:/Users/Admin/Documents/TFT-Coach/ledgers'];
const dirs = process.env.TFT_LEDGER_DIRS ? process.env.TFT_LEDGER_DIRS.split(';').filter(Boolean) : DEFAULT_DIRS;

function bootstrapDiff(a: number[], b: number[], n = 2000): [number, number] {
  const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / x.length;
  const pick = (x: number[]) => x.map(() => x[Math.floor(Math.random() * x.length)]);
  const d = Array.from({ length: n }, () => mean(pick(a)) - mean(pick(b))).sort((x, y) => x - y);
  return [d[Math.floor(0.025 * n)], d[Math.floor(0.975 * n)]];
}

(async () => {
  const { log } = console;
  console.log = console.warn = console.info = console.error = () => {};
  const rows: Array<{ top4: boolean; luck: number | null; rollFlags: number; ruleFlags: number; read: string }> = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    let names: string[] = [];
    try { names = fs.readdirSync(dir).filter(n => n.endsWith('.jsonl')); } catch { continue; }
    for (const name of names) {
      const buf = fs.readFileSync(path.join(dir, name));
      const h = crypto.createHash('sha256').update(buf).digest('hex');
      if (seen.has(h)) continue; seen.add(h);
      const entries: LedgerEntry[] = buf.toString('utf-8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      let m; try { m = reconstructSnapshots(entries); } catch { continue; }
      if (!isUsableCapture(m) || m.placementSource === 'none') continue;
      const meta = await loadMeta(detectSet(entries));
      const v = buildVerdict(m, meta, extractDecisionPoints(m, meta));
      const mid = (v.shops.expected + v.shops.expectedLow) / 2;
      rows.push({
        top4: m.finalPlacement <= 4,
        luck: v.shops.read === 'not-enough' || mid <= 0 ? null : v.shops.shown / mid,
        rollFlags: v.decisions.filter(d => d.kind === 'roll-vs-level').length,
        ruleFlags: v.decisions.filter(d => d.kind === 'rule').length,
        read: v.shops.read,
      });
    }
  }
  Object.assign(console, { log });
  const top = rows.filter(r => r.top4), bot = rows.filter(r => !r.top4);
  log(`games: ${rows.length} (top-4 ${top.length}, bottom-4 ${bot.length})`);
  for (const [label, f] of [['shop luck (shown / expected)', (r: typeof rows[0]) => r.luck], ['roll-vs-level flags', (r: typeof rows[0]) => r.rollFlags], ['audited-rule decisions', (r: typeof rows[0]) => r.ruleFlags]] as const) {
    const a = top.map(f).filter((x): x is number => x !== null), b = bot.map(f).filter((x): x is number => x !== null);
    const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / Math.max(1, x.length);
    const [lo, hi] = bootstrapDiff(a, b);
    log(`${label}: top-4 ${mean(a).toFixed(2)} (n ${a.length}) vs bottom-4 ${mean(b).toFixed(2)} (n ${b.length}); difference 95% [${lo.toFixed(2)}, ${hi.toFixed(2)}]`);
  }
  const reads: Record<string, [number, number]> = {};
  for (const r of rows) { reads[r.read] ??= [0, 0]; reads[r.read][r.top4 ? 0 : 1]++; }
  log('shop read (top-4, bottom-4): ' + Object.entries(reads).map(([k, [t, b]]) => `${k} ${t}/${b}`).join(', '));
})();
