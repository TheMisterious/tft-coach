// Dev preview: render the report's verdict card for one recording to static
// HTML (CSS module class names kept as written), for a quick visual check.
//   npx ts-node --transpile-only scripts/render-verdict-preview.tsx <ledger.jsonl> <out.html>
import '../tests/setup/fetch-polyfill';
import fs from 'fs';
import path from 'path';
import Module from 'module';
// CSS modules: return the class name itself.
const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request.endsWith('.module.css')) {
    const proxy: any = new Proxy({}, { get: (_t, k) => (k === '__esModule' ? false : k === 'default' ? proxy : String(k)) });
    return proxy;
  }
  return origLoad.call(this, request, ...rest);
};
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readMatch, coachMatch } from '../src/background/pipeline';
import { VerdictView } from '../src/ui/desktop/VerdictView';
(async () => {
  const { log } = console;
  console.log = console.warn = console.info = console.error = () => {};
  const entries = fs.readFileSync(process.argv[2], 'utf-8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const read = readMatch(entries);
  if (read.unusable) throw new Error(read.unusable);
  const { report } = await coachMatch(entries, read.snapshot);
  const css = fs.readFileSync(path.join(__dirname, '../src/ui/desktop/VerdictView.module.css'), 'utf-8');
  const body = renderToStaticMarkup(React.createElement(VerdictView, { verdict: report.verdict!, windows: report.decisions }));
  fs.writeFileSync(process.argv[3], `<!doctype html><meta charset="utf-8"><style>body{background:#1e1e2e;color:#cdd6f4;font:14px/1.45 'Segoe UI',sans-serif;padding:16px 24px;width:960px}${css}</style>${body}`);
  Object.assign(console, { log });
  log('wrote', process.argv[3]);
})();
