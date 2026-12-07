import { describe, it, expect } from 'vitest';
import { isPrivateSignal, stripPrivateLines } from '../src/capture/private-signals';

describe('isPrivateSignal', () => {
  it.each([
    ['credentials', 'token', true],
    ['credentials', 'port', true],
    ['summoner_info', 'account_id', true],
    ['summoner_info', 'player_info', true],
    ['summoner_info', 'display_name', true],
    ['summoner_info', 'region', false],
    ['summoner_info', 'locale', false],
    ['me', 'summoner_name', false],   // the coach needs it to find the local player
    ['match_info', 'battle_stats', false],
    ['board', 'board_pieces', false],
  ])('%s.%s -> %s', (feature, key, expected) => {
    expect(isPrivateSignal(feature, key)).toBe(expected);
  });
});

describe('stripPrivateLines', () => {
  const line = (o: object) => JSON.stringify(o);

  it('drops only private info lines and keeps everything else byte for byte', () => {
    const kept = [
      line({ ts: 1, kind: 'info', feature: 'me', key: 'gold', value: 3 }),
      line({ ts: 2, kind: 'event', name: 'round_start', data: '' }),
      'not json',
    ];
    const content = [
      kept[0],
      line({ ts: 3, kind: 'info', feature: 'credentials', key: 'token', value: 'x' }),
      kept[1],
      line({ ts: 4, kind: 'info', feature: 'summoner_info', key: 'account_id', value: 1 }),
      kept[2],
      '',
    ].join('\n');
    const out = stripPrivateLines(content);
    expect(out.removed).toBe(2);
    expect(out.content).toBe([...kept, ''].join('\n'));
  });

  it('leaves a clean ledger unchanged', () => {
    const content = line({ ts: 1, kind: 'info', feature: 'me', key: 'gold', value: 3 }) + '\n';
    expect(stripPrivateLines(content)).toEqual({ content, removed: 0 });
  });
});
