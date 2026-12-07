// Registers TFT GEP features with retry logic.
// MUST be called ONLY from the background window — Overwolf's docs are explicit.
// Features can be temporarily unavailable right after game launch, so we retry.

declare const overwolf: any; // injected by Overwolf's CEF host

import { isPrivateSignal } from './private-signals';

const TFT_FEATURES = [
  'gep_internal',
  'game_info',
  'me',
  'match_info',
  'roster',
  'store',
  'board',
  'bench',
  'augments',
] as const;

// Which requested features GEP said it supports at the last registration
// (product plan CAP-006). Registration used to count as done as soon as ANY
// feature was supported, so a feed that was down (augments, say) only showed
// up later as an empty report section. Missing ones are retried within the
// same budget; whatever is still missing is recorded in each match's ledger
// (main.ts) so reports can say "the game's feed for X was down".
let supportedFeatures: string[] = [];
export function getSupportedFeatures(): string[] { return [...supportedFeatures]; }
export function missingFeatures(): string[] { return TFT_FEATURES.filter(f => !supportedFeatures.includes(f)); }

export async function registerTftFeatures(maxRetries = 15): Promise<boolean> {
  for (let i = 1; i <= maxRetries; i++) {
    const result = await new Promise<any>(
      resolve => overwolf.games.events.setRequiredFeatures(TFT_FEATURES, resolve)
    );

    // Handle both new format { success: boolean } and old format { status: string }
    const ok = result?.success === true || result?.status === 'success';
    const supported: string[] = Array.isArray(result?.supportedFeatures) ? result.supportedFeatures : [];
    if (ok && supported.length > 0) {
      supportedFeatures = supported;
      const missing = missingFeatures();
      if (missing.length === 0 || i === maxRetries) {
        console.log('[gep] features registered:', JSON.stringify(supported), missing.length ? `— still missing after ${i} attempt(s): ${missing.join(',')}` : '');
        return true;
      }
      console.warn(`[gep] attempt ${i}/${maxRetries}: registered ${supported.length}, missing ${missing.join(',')} — retrying in 3s…`);
    } else {
      console.warn(`[gep] attempt ${i}/${maxRetries} failed — success=${result?.success} status=${result?.status} features=${supported.length}, retrying in 3s…`);
    }
    await new Promise(r => setTimeout(r, 3000));
  }

  console.error('[gep] failed to register features after all retries');
  return supportedFeatures.length > 0;
}

// Fetch the current game state snapshot after feature registration.
// Overwolf does not replay missed onInfoUpdates2 events, so we call getInfo
// immediately after setRequiredFeatures to capture board/match state that was
// already set before our listeners attached. Also reused at match-end (see
// background/main.ts runCoachingPipeline) to pull the authoritative me.placement
// directly from GEP's live state, rather than trusting whichever push event
// (match_outcome vs. placement) happened to arrive first.
// Returns a promise so callers that need the data flushed to the ledger before
// proceeding (e.g. the match-end pipeline) can await it.
export function fetchAndDispatchInitialState(
  onInfoUpdate: (feature: string, key: string, value: unknown) => void
): Promise<void> {
  return new Promise(resolve => {
    overwolf.games.events.getInfo((result: any) => {
      // Overwolf returns data under `res` (older SDK) or `info` (newer SDK).
      const payload = result?.res ?? result?.info;
      if (!result?.success || !payload) {
        console.warn('[gep] getInfo returned no data:', result);
        resolve();
        return;
      }
      // The raw payload includes the League client's login (credentials.*), so
      // only its feature names reach the log.
      console.log('[gep] getInfo features:', Object.keys(payload ?? {}).join(','));
      const res = payload as Record<string, Record<string, unknown>>;
      let count = 0;
      for (const [feature, data] of Object.entries(res)) {
        if (!data || typeof data !== 'object') continue;
        for (const [key, value] of Object.entries(data)) {
          console.log(`[gep] initial state: ${feature}.${key} =`, isPrivateSignal(feature, key) ? '(private, not kept)' : value);
          onInfoUpdate(feature, key, value);
          count++;
        }
      }
      console.log(`[gep] initial state dispatched from getInfo (${count} keys)`);
      resolve();
    });
  });
}
