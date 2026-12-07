// Print one recording's game verdict (shops, decisions, key windows).
//   npx ts-node --transpile-only scripts/show-verdict.ts <ledger.jsonl>
import '../tests/setup/fetch-polyfill';
import fs from 'fs';
import { readMatch, coachMatch } from '../src/background/pipeline';
(async () => {
  const { log } = console;
  console.log = console.warn = console.info = console.error = () => {};
  const entries = fs.readFileSync(process.argv[2], 'utf-8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const read = readMatch(entries);
  if (read.unusable) { Object.assign(console, { log }); log('unusable:', read.unusable); return; }
  const { report } = await coachMatch(entries, read.snapshot);
  Object.assign(console, { log });
  log(JSON.stringify({ placement: report.overall_placement, verdict: report.verdict, capture_notes: report.capture_notes }, null, 1));
})();
