// The game verdict at the top of a report (product plan RPT-002, mock-up A):
// shops and decisions side by side, then the moments that mattered most,
// each with what you had there and the usual line from that spot.

import React from 'react';
import type { DecisionWindow, GameVerdict } from '../../shared/types';
import styles from './VerdictView.module.css';

interface Props {
  verdict: GameVerdict;
  windows?: DecisionWindow[];
}

const READ_LABEL: Record<GameVerdict['shops']['read'], string> = {
  below: 'Below the odds',
  about: 'About average',
  above: 'Above the odds',
  'not-enough': 'Not enough shops recorded',
};

function headline(v: GameVerdict): string {
  const signs = v.decisions.filter(d => !d.exploratory).length;
  if (v.shops.read === 'below' && signs === 0) return 'The shops were against you this game.';
  if (v.shops.read === 'below') return 'The shops were below the odds, and there were warning signs too.';
  if (signs === 0) return v.shops.read === 'not-enough' ? 'Not enough recorded to call this one.' : 'No audited warning sign this game.';
  return v.shops.read === 'not-enough' ? 'Look at the moments below.' : 'Not the shops: look at the moments below.';
}

export function VerdictView({ verdict, windows = [] }: Props) {
  const s = verdict.shops;
  const scale = Math.max(s.shown, s.expected, 1) * 1.15;
  const pct = (n: number) => `${Math.min(100, (100 * n) / scale)}%`;
  const counted = verdict.decisions.filter(d => !d.exploratory);
  const observations = verdict.decisions.filter(d => d.exploratory);

  return (
    <section className={styles.root}>
      <p className={styles.headline}>{headline(verdict)}</p>
      <div className={styles.grid}>
        <div className={styles.card}>
          <div className={styles.label}>Shops (luck)</div>
          <div className={styles.big}>{READ_LABEL[s.read]}</div>
          {s.read !== 'not-enough' && (
            <div className={styles.bars} aria-hidden="true">
              <div className={styles.bar}><span>Shown</span><div className={styles.track}><div className={styles.fillShown} style={{ width: pct(s.shown) }} /></div><span>{s.shown}</span></div>
              <div className={styles.bar}><span>Expected</span><div className={styles.track}><div className={styles.range} style={{ left: pct(s.expectedLow), width: `calc(${pct(s.expected)} - ${pct(s.expectedLow)})` }} /></div><span>{Math.round(s.expectedLow)}–{Math.round(s.expected)}</span></div>
            </div>
          )}
          <p className={styles.text}>{verdict.shopsLine}</p>
        </div>
        <div className={styles.card}>
          <div className={styles.label}>Decisions</div>
          <div className={`${styles.big} ${counted.length ? styles.warn : ''}`}>
            {counted.length ? `${counted.length} warning sign${counted.length === 1 ? '' : 's'}` : 'No warning sign'}
          </div>
          <p className={styles.text}>{verdict.decisionsLine}</p>
          {counted.length > 0 && (
            <ul className={styles.list}>{counted.map((d, i) => <li key={i}><b>{d.round}</b> {d.text}</li>)}</ul>
          )}
          {observations.length > 0 && (
            <details className={styles.more}>
              <summary>Observations not yet confirmed ({observations.length})</summary>
              <ul className={styles.list}>{observations.map((d, i) => <li key={i}><b>{d.round}</b> {d.text}</li>)}</ul>
            </details>
          )}
        </div>
      </div>

      {verdict.damageMix && verdict.damageMixLine && (
        <div className={styles.mixRow}>
          <div className={styles.mix} aria-hidden="true">
            <div className={styles.mixPhys} style={{ width: `${100 * verdict.damageMix.physical}%` }} />
            <div className={styles.mixMagic} style={{ width: `${100 * verdict.damageMix.magic}%` }} />
            <div className={styles.mixTrue} style={{ width: `${100 * verdict.damageMix.true}%` }} />
          </div>
          <p className={styles.text}>{verdict.damageMixLine}</p>
        </div>
      )}

      {verdict.unlocks && verdict.unlocks.length > 0 && (
        <p className={styles.text}>
          <b>Unlocked this game:</b>{' '}
          {verdict.unlocks.map((u, i) => <span key={u.id} title={u.condition}>{i > 0 ? ', ' : ''}{u.name} ({u.round})</span>)}
        </p>
      )}

      {verdict.keyWindows.length > 0 && (
        <>
          <div className={styles.sectionTitle}>The moments that mattered</div>
          <ol className={styles.moments}>
            {verdict.keyWindows.map((k, i) => {
              const w = windows.find(x => x.round === k.round);
              return (
                <li key={k.round} className={styles.moment}>
                  <div className={styles.momentHead}>
                    <span className={`${styles.rank} ${styles[`rank${i + 1}`]}`}>{i + 1}</span>
                    <span className={styles.round}>{k.round}</span>
                    <span className={styles.muted}>{k.title}</span>
                  </div>
                  <div className={styles.chips}>
                    {w && <span className={styles.chip}>{w.state.hp} HP in{w.state.hpRank && w.state.alive ? ` · ${w.state.hpRank} of ${w.state.alive}` : ''}</span>}
                    {w && <span className={styles.chip}>{w.state.gold}g</span>}
                    {w && <span className={styles.chip}>Lv {w.state.level}{w.state.medianLevel !== undefined ? ` vs lobby ${w.state.medianLevel}` : ''}</span>}
                    <span className={styles.chip}>−{k.hpLost} HP over 3 rounds</span>
                  </div>
                  {w && w.did.length > 0 && (<><div className={styles.k}>What you did</div><ul className={styles.list}>{w.did.slice(0, 3).map((t, j) => <li key={j}>{t}</li>)}</ul></>)}
                  {w && w.lines.length > 0 && (<><div className={styles.k}>Usual line</div><p className={styles.text}>{w.lines[0]}</p></>)}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}
