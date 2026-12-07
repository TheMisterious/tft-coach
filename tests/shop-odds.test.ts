// FND-004: shop odds and pool sizes are per-set data.
import { describe, it, expect } from 'vitest';
import { readdirSync, existsSync, readFileSync } from 'fs';
import path from 'path';
import { shopOdds, copiesPerChampion, maxShopLevel } from '../src/coach/shop-odds';
import type { MetaData, ShopData } from '../src/shared/types';

const SETS_DIR = path.resolve(__dirname, '../data/sets');
const setDirs = readdirSync(SETS_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
const load = (set: string): ShopData => JSON.parse(readFileSync(path.join(SETS_DIR, set, 'shop.json'), 'utf-8'));
const metaFor = (set: string) => ({ shop: load(set) } as unknown as MetaData);

describe.each(setDirs)('data/sets/%s/shop.json', (set) => {
  it('exists and every level row has five costs summing to 100', () => {
    expect(existsSync(path.join(SETS_DIR, set, 'shop.json'))).toBe(true);
    for (const [level, row] of Object.entries(load(set).odds)) {
      expect(row, `level ${level}`).toHaveLength(5);
      expect(row.reduce((a, b) => a + b, 0), `level ${level}`).toBe(100);
    }
  });
});

describe('shopOdds', () => {
  it('reads the set table and keeps the Set 17/18 numbers unchanged', () => {
    expect(shopOdds(7, 3, metaFor('set18'))).toBe(40);
    expect(shopOdds(7, 3)).toBe(40); // no shop data: the old table
  });

  it('Set 19 uses its own level 7 row and has a level 11', () => {
    const m = metaFor('set19');
    expect(shopOdds(7, 3, m)).toBe(43);
    expect(maxShopLevel(m)).toBe(11);
    expect(shopOdds(11, 5, m)).toBe(35);
    expect(shopOdds(12, 5, m)).toBe(35); // clamps to the highest level
    expect(shopOdds(9, 7, m)).toBe(0);   // 7-costs come from unlocks
  });

  it('pool copies per cost', () => {
    expect(copiesPerChampion(1, metaFor('set19'))).toBe(30);
    expect(copiesPerChampion(7, metaFor('set19'))).toBe(9);
    expect(copiesPerChampion(1)).toBeUndefined();
  });
});
