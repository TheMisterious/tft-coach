// Does the shop model match what shops actually showed? (product plan LUCK-003, a gate)
//
//   npx ts-node --transpile-only scripts/luck-calibration.ts
//
// For every recorded shop slot that showed a champion, the model gives each
// champion of the set a chance (src/coach/luck.ts slotChance). Summed per
// probability bin, predicted appearances should match observed ones. Prints
// observed/expected per bin and overall, per set, with a binomial 95% band.
import '../tests/setup/fetch-polyfill';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { BoardState, LedgerEntry, MetaData } from '../src/shared/types';
import { reconstructSnapshots } from '../src/ledger/rounds';
import { detectSet, loadMeta } from '../src/enrichment/meta-lookup';
import { isUsableCapture } from '../src/coach/coverage';
import { boardUnits } from '../src/ledger/merge';
import { championsPerCost, slotChance, type PoolState } from '../src/coach/luck';

const DEFAULT_DIRS = ['F:/1. project/tft_coach/ledgers', 'C:/Users/Admin/Documents/TFT-Coach/ledgers'];
const dirs = process.env.TFT_LEDGER_DIRS ? process.env.TFT_LEDGER_DIRS.split(';').filter(Boolean) : DEFAULT_DIRS;
const BINS = [0, 0.005, 0.01, 0.02, 0.04, 0.08, 1];

const add = (b: BoardState | undefined, meta: MetaData, m: Map<string, number>) => {
  for (const u of boardUnits(b ?? {})) {
    const id = meta.championAliases?.[u.name] ?? u.name;
    m.set(id, (m.get(id) ?? 0) + [0, 1, 3, 9][Math.min(Math.max(Number(u.level) || 1, 1), 3)]);
  }
};

(async () => {
  const { log } = console;
  console.log = console.warn = console.info = () => {};
  const perSet: Record<string, { exp: number[]; obs: number[]; slots: number; sumP: number }> = {};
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
      if (!isUsableCapture(m)) continue;
      const meta = await loadMeta(detectSet(entries));
      if (meta.setDataMissing) continue;
      const perCost = championsPerCost(meta);
      const ids = Object.keys(meta.champions).filter(id => !(meta.championAliases ?? {})[id]);
      const t = perSet[m.setId] ??= { exp: BINS.slice(1).map(() => 0), obs: BINS.slice(1).map(() => 0), slots: 0, sumP: 0 };
      const lastSeen = new Map<string, BoardState>();
      for (const r of m.rounds) {
        const own = new Map<string, number>(); add(r.board, meta, own); add(r.bench, meta, own);
        const known = new Map(own); const holders = new Map<string, number>();
        for (const b of lastSeen.values()) { const th = new Map<string, number>(); add(b, meta, th); for (const [id, k] of th) { known.set(id, (known.get(id) ?? 0) + k); holders.set(id, (holders.get(id) ?? 0) + 1); } }
        const pool: PoolState = { own, known, holders };
        const chances = new Map<string, number>();
        for (const id of ids) { const p = slotChance(id, r.level, pool, meta, perCost); if (p) chances.set(id, p.high); }
        for (const shop of r.shopsSeen ?? []) {
          const champs = shop.map(id => meta.championAliases?.[id] ?? id).filter(id => chances.has(id));
          if (champs.length === 0) continue;
          t.slots += champs.length;
          for (const [id, p] of chances) {
            t.sumP += p * champs.length;
            const bin = BINS.findIndex((lo, i) => p >= lo && p < BINS[i + 1]);
            if (bin < 0) continue;
            t.exp[bin] += p * champs.length;
            t.obs[bin] += champs.filter(c => c === id).length;
          }
        }
        if (r.opponentName && r.opponentBoardFresh) lastSeen.set(r.opponentName, r.opponentBoard);
      }
    }
  }
  Object.assign(console, { log });
  for (const [set, t] of Object.entries(perSet)) {
    const E = t.exp.reduce((a, b) => a + b, 0), O = t.obs.reduce((a, b) => a + b, 0);
    log(`\n## ${set}: ${t.slots} champion slots; model probabilities per slot sum to ${(t.sumP / t.slots).toFixed(3)} (should be ~1)`);
    log(`overall observed/expected ${(O / E).toFixed(3)} (${O} vs ${E.toFixed(0)})`);
    for (let i = 0; i < t.exp.length; i++) {
      if (t.exp[i] < 1) continue;
      const band = 1.96 * Math.sqrt(t.exp[i]);
      const ok = Math.abs(t.obs[i] - t.exp[i]) <= band ? 'ok' : 'OFF';
      log(`  p in [${BINS[i]}, ${BINS[i + 1]}): observed ${t.obs[i]} vs expected ${t.exp[i].toFixed(0)} ±${band.toFixed(0)}  ratio ${(t.obs[i] / t.exp[i]).toFixed(2)} ${ok}`);
    }
  }
})();
