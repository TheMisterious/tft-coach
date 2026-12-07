// Signals the game feed sends that a coach never needs and a recording must
// never keep (product plan CAP-003, found 2026-11-18).
//
// From Set 18 on, the info feed carries League client keys alongside the
// match: `credentials.token` / `credentials.port` are the client's local API
// login, and `summoner_info` names the account. Nothing in the coach reads
// them, and ledgers are plain files in Documents that a player may share in a
// bug report. Locale, region and platform stay: they identify no one and say
// which servers the game was played on.

const PRIVATE_FEATURES = new Set(['credentials']);

const PRIVATE_KEYS: Record<string, Set<string>> = {
  summoner_info: new Set(['account_id', 'player_info', 'display_name', 'profile_icon_id', 'summoner_level', 'puuid', 'summoner_id']),
};

export function isPrivateSignal(feature: string | undefined, key: string | undefined): boolean {
  if (!feature) return false;
  if (PRIVATE_FEATURES.has(feature)) return true;
  return !!key && !!PRIVATE_KEYS[feature]?.has(key);
}

/**
 * Removes private-signal lines from a ledger file's text. Lines that are not
 * JSON, or not info entries, are kept byte for byte.
 */
export function stripPrivateLines(content: string): { content: string; removed: number } {
  let removed = 0;
  const kept: string[] = [];
  for (const line of content.split('\n')) {
    if (line.trim()) {
      try {
        const e = JSON.parse(line);
        if (e?.kind === 'info' && isPrivateSignal(e.feature, e.key)) { removed++; continue; }
      } catch { /* not JSON: keep as is */ }
    }
    kept.push(line);
  }
  return { content: kept.join('\n'), removed };
}
