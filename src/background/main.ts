// Background window — the headless controller for the entire app.
// This window runs always while the app is live. It owns:
//   1. GEP registration and event listening
//   2. The ledger (append-only event log)
//   3. Triggering the coaching pipeline after match_end
//   4. Communication to desktop/in_game windows
//
// IMPORTANT: Call setRequiredFeatures ONLY from here — never from UI windows.

declare const overwolf: any;

import { registerTftFeatures, getSupportedFeatures, missingFeatures,
         fetchAndDispatchInitialState } from '../capture/gep';
import { attachListeners,
         detachListeners,
         setOnMatchStarted,
         setOnMatchEnded,
         resetMatchEndFlag,
         setOnGameModeChanged,
         setOnRoundStarted,
         othersStillInGame,
         injectInfoUpdate }        from '../capture/listeners';
import { getGameMode,
         resetGameMode,
         handleGameModeUpdate }   from '../capture/game-mode-gate';
import { getCurrentMatchId,
         readLedger,
         resetLedger,
         appendEvent,
         flushSync,
         waitForFlush,
         forceMatchId,
         getLedgerDir, scrubSavedLedger }           from '../ledger/ledger';
import { reconstructSnapshots }   from '../ledger/rounds';
import type { MatchHistoryEntry } from '../coach/history-context';
import { FEATURE_SCHEMA_VERSION } from '../shared/types';
import { pickLedgersToRecover, matchesToRebuild, REPORTS_VERSION_KEY } from './recovery';
import { readMatch, coachMatch }  from './pipeline';
import { buildPlayerProfile }     from '../profile/trend-model';
import { saveMatch, loadMatch, listRecentMatches, loadAllFeatureRecords, savePlayerProfile } from '../persistence/db';
import { summarizeLedgerCoverage, formatLedgerCoverage, sampleRawValues, formatRawSamples } from '../ledger/diagnostics';
import { ensureWindowOnScreen } from './window-position';
import { readHotkeyBinding } from '../shared/hotkey';
import { registerToggleHotkey, registerAppLaunchHandler } from './desktop-toggle';

// ─── State ────────────────────────────────────────────────────────────────────

(window as any).appState = {
  latestReport:  null as import('../shared/types').CoachingReport | null,
  matchHistory:  [] as import('../shared/types').MatchSummary[],
  isProcessing:  false,
  gameMode:      getGameMode(),
  gameRunning:   false,
  matchActive:   false,
  appStatus:     'no_game' as import('../shared/types').AppStatus,
  // True once a real report has been generated for the current game session
  // (onGameLaunched..onGameClosed bracket). Blocks a second pipeline run —
  // see runCoachingPipeline's entry guard for why this is needed.
  pipelineRanThisSession: false,
  // The current game session's match is over (the pipeline has been triggered
  // for it, whatever came of that). Rounds after this are spectating.
  matchEnded: false,
};

function computeStatus(): import('../shared/types').AppStatus {
  const s = (window as any).appState;
  return s.matchActive ? 'in_match' : 'no_game';
}

// Push current status to the desktop window.
// start_window is "desktop" so getMainWindow() returns the desktop's global directly.
// We call receiveStatusUpdate() that the desktop exposes on its window object.
// sendMessage is kept as a fallback in case the function isn't ready yet.
function pushStatusToDesktop(): void {
  const s = (window as any).appState;
  try {
    const mw = (overwolf.windows.getMainWindow() as any);
    if (typeof mw?.receiveStatusUpdate === 'function') {
      mw.receiveStatusUpdate(s.appStatus);
      return;
    }
  } catch (_) {}
  overwolf.windows.obtainDeclaredWindow('desktop', (result: any) => {
    if (!result.success) return;
    overwolf.windows.sendMessage(
      result.window.id, 'status_update',
      { appStatus: s.appStatus },
      () => {}
    );
  });
}

// Fallback: info-update based match_end (fires when me.placement or match_info.match_outcome arrives).
// The primary path is the onNewEvents 'match_end' event below; this fires when that doesn't.
setOnMatchEnded(() => {
  console.log('[bg] match_end detected via info-update fallback');
  coachAfterKnockoutRound('info-update fallback');
});

// Wire callbacks so listeners can push state changes without circular imports.
//
// "In TFT match" means a match is being played, and only gameplay says so: a
// round starting, or a match id arriving. It used to be set by anything
// TFT-flavoured — the League client launching (it is running in the lobby), a
// game_mode update, and the getInfo() re-read the pipeline itself does at match
// end — so the status read "In TFT match" in the lobby and stayed there after
// every match until the client closed. Once this session's report has gone
// out, the rounds that follow are the lobby being spectated, not a match.
function markMatchInProgress(reason: string): void {
  const s = (window as any).appState;
  if (s.matchActive || s.isProcessing || s.matchEnded) return;
  s.matchActive = true;
  s.appStatus   = computeStatus();
  console.log('[bg] match in progress (', reason, ') ->', s.appStatus);
  pushStatusToDesktop();
}

setOnMatchStarted(() => {
  markMatchInProgress('match id');
  // CAP-006: which game feeds were live for this match, so a report built on a
  // missing feed can say so instead of reading it as "nothing happened".
  // Deferred: this callback runs before the match-id entry itself is appended,
  // and that entry is what switches the ledger file. Once per match id.
  setTimeout(() => {
    const id = getCurrentMatchId();
    if (!id || id === featuresRecordedFor) return;
    featuresRecordedFor = id;
    appendEvent({ ts: Date.now(), kind: 'info', feature: 'coachv', key: 'gep_features', value: { supported: getSupportedFeatures(), missing: missingFeatures() } });
  }, 0);
});
let featuresRecordedFor: string | null = null;
setOnRoundStarted(() => markMatchInProgress('round_start'));

setOnGameModeChanged((mode) => {
  console.log('[bg] onGameModeChanged ->', mode);
});

// ─── Game lifecycle ───────────────────────────────────────────────────────────

async function onGameLaunched(): Promise<void> {
  const state = (window as any).appState;
  state.gameRunning = true;
  // Not matchActive: the client is running, which in the lobby is not a match.
  // markMatchInProgress() sets it when the first round starts.
  state.pipelineRanThisSession = false;
  state.matchEnded  = false;
  state.appStatus   = computeStatus();
  pushStatusToDesktop();
  // Pre-seed TFT mode immediately. The manifest targets only game 28164 (TFT),
  // so any game reaching this handler is TFT. Without this, events are silently
  // dropped while we wait for match_info.game_mode to arrive from GEP.
  handleGameModeUpdate('tft');
  state.gameMode = getGameMode();
  console.log('[bg] game launched — registering GEP features');
  const ok = await registerTftFeatures();
  if (ok) {
    attachListeners();
    // Pull in any game state that was set before our listeners attached.
    fetchAndDispatchInitialState(injectInfoUpdate);
  } else {
    // GEP registration timed out — likely LoL is running, not TFT yet.
    // Reset gameRunning so the next onGameInfoUpdated event can retry.
    state.gameRunning = false;
    state.matchActive = false;
    state.appStatus   = computeStatus();
    resetGameMode();
    console.warn('[bg] GEP registration failed — will retry on next game event');
    pushStatusToDesktop();
  }
}

function onGameClosed(): void {
  console.log('[bg] game closed — detaching listeners');
  detachListeners();
  resetGameMode();
  const state = (window as any).appState;
  state.gameRunning = false;
  state.gameMode    = 'unknown';

  // Safety net: if match_end never fired (race, alt-F4, GEP late registration)
  // but we captured ledger data, run the pipeline now so the report isn't lost.
  //
  // Gate on state.matchActive, NOT getCurrentMatchId() — currentMatchId only
  // gets set from a real pseudo_match_id/game_info.matchId GEP field, or from
  // runCoachingPipeline's own forceMatchId() fallback. If GEP never delivers
  // either match-id field for this match AND match_end/its info-fallback also
  // never fire (both known-flaky — me.placement never fires at all), matchId
  // stays null all game. flushSync() also gates on currentMatchId, so the
  // ledger never even reaches disk — the buffered match sits only in memory
  // and this branch used to skip it entirely, losing the match with zero
  // trace. matchActive is set independently at match start, so it survives
  // even when neither match-id field ever arrives. runCoachingPipeline
  // already handles a null matchId (forceMatchId + flushSync) and aborts
  // cleanly if the resulting ledger turns out empty.
  //
  // A pending knockout-round wait ends here too: matchActive is still set
  // while it waits, so this branch runs the pipeline with what was recorded.
  cancelKnockoutWait('game closed');
  const matchId = getCurrentMatchId();
  if (state.matchActive && !state.isProcessing) {
    console.log('[bg] game closed with pending match — triggering pipeline (matchId:', matchId ?? '(none yet — will fall back)', ')');
    state.matchActive = false;
    state.appStatus   = computeStatus();
    pushStatusToDesktop();
    runCoachingPipeline().finally(() => setTimeout(() => { refreshReportsForNewVersion(); }, RECOVERY_DELAY_MS));
    return;
  }

  state.matchActive = false;
  state.appStatus   = computeStatus();
  console.log('[bg] game closed ->', state.appStatus);
  pushStatusToDesktop();
  setTimeout(() => { refreshReportsForNewVersion(); }, RECOVERY_DELAY_MS);
}

// TFT's Overwolf class ID. The manifest targets this game exclusively, but
// onGameInfoUpdated fires for ANY running game (e.g. LoL client = 5426).
// Without this guard, detecting LoL first sets gameRunning=true and the
// subsequent TFT launch is silently ignored.
const TFT_CLASS_ID = 28164;
const LOL_CLASS_ID  = 5426; // TFT runs inside the League client — Overwolf reports classId 5426 for both

function isTftGame(gameInfo: any): boolean {
  const cid = gameInfo?.classId;
  // TFT frequently appears as classId 5426 (League executable) in onGameInfoUpdated,
  // since TFT is launched from inside the League client. classId 28164 is TFT's own
  // entry in Overwolf's game list and is what the manifest targets.
  // setRequiredFeatures will fail if only LoL is running, so false positives are safe.
  return !cid || cid === TFT_CLASS_ID || cid === LOL_CLASS_ID;
}

overwolf.games.onGameInfoUpdated.addListener(async (info: any) => {
  const gameInfo = info?.gameInfo;
  // Log every event so the Overwolf DevTools console reveals the real classId.
  console.log(`[bg] onGameInfoUpdated: classId=${gameInfo?.classId} title="${gameInfo?.title}" isRunning=${gameInfo?.isRunning} runningChanged=${info?.runningChanged} gameChanged=${info?.gameChanged}`);
  if (!gameInfo) return;

  if (!isTftGame(gameInfo)) {
    console.log(`[bg] skipping non-TFT game: classId=${gameInfo?.classId}`);
    return;
  }

  const s = (window as any).appState;
  const nowRunning = !!(gameInfo.isRunning);

  if (nowRunning && !s.gameRunning) {
    await onGameLaunched();
  } else if (!nowRunning && s.gameRunning) {
    onGameClosed();
  }
});

// Poll for a game that was already running when the background page loaded.
// A single getRunningGameInfo call can race — the Overwolf process may not have
// registered TFT in its game table yet at the exact moment we ask. Retry until we
// see TFT (or give up after ~30 s so we don't poll forever mid-session).
let _startupPoll = 0;
function pollRunningGame(): void {
  overwolf.games.getRunningGameInfo((info: any) => {
    const gameInfo = info?.gameInfo ?? info;
    console.log(`[bg] poll #${_startupPoll + 1}: classId=${gameInfo?.classId} title="${gameInfo?.title}" isRunning=${gameInfo?.isRunning}`);
    const s = (window as any).appState;
    if (gameInfo?.isRunning && isTftGame(gameInfo) && !s.gameRunning) {
      console.log('[bg] TFT detected via startup poll #' + (_startupPoll + 1));
      onGameLaunched();
    } else if (!s.gameRunning && _startupPoll < 10) {
      _startupPoll++;
      setTimeout(pollRunningGame, 1000);
    }
  });
}
pollRunningGame();

// ─── Player Trends (see src/profile/) ───────────────────────────────────────
// Set-invariant behavioral feature extraction (pipeline.ts) + incremental
// retrain, run right after every saveMatch.

// Rebuilds the whole-history PlayerProfile from every match's persisted
// featureVector/matchLabels — the "retrain" step. Cheap at this project's
// realistic scale (n<=200 matches, ~29 features), so it's just a function
// call after every save rather than a separate training pipeline.
// Prior matches' behavioural feature vectors, oldest first, for the rule
// engine's self-relative clauses (see src/coach/history-context.ts). Loaded
// here rather than inside the coach layer because architectural invariant 5
// keeps persistence out of the coaching logic — the engine takes history as an
// argument and stays a pure function of its inputs.
//
// loadAllFeatureRecords() returns the index order, which db.ts writes
// newest-first; history-context.ts wants a newest-LAST window, hence the
// reverse. `excludeMatchId` drops the match currently being reported on, so a
// regenerated report can never count this game toward its own "happened in N of
// your last 10" claim.
function priorFeatureHistory(excludeMatchId?: string): MatchHistoryEntry[] {
  try {
    const { records } = loadAllFeatureRecords();
    return records
      .filter(r => r.matchId !== excludeMatchId)
      .reverse();
  } catch (e) {
    console.warn('[bg] could not load match history for self-relative context —', e);
    return [];
  }
}

function retrainPlayerProfile(): void {
  const { records, skippedStaleSchemaCount } = loadAllFeatureRecords();
  const profile = buildPlayerProfile(records, skippedStaleSchemaCount);
  savePlayerProfile(profile);
  console.log('[bg] player profile retrained — sampleSize:', profile.sampleSize, 'confidence:', profile.confidence);
}

// ─── Match end pipeline ───────────────────────────────────────────────────────

// The listeners.ts module calls appendEvent() for every GEP update.
// When match_end fires, appendEvent flushes the ledger, then this handler runs.
overwolf.games.events.onNewEvents.addListener((payload: any) => {
  for (const ev of payload?.events ?? []) {
    if (ev.name === 'match_end') coachAfterKnockoutRound('match_end');
    else if (ev.name === 'round_end' || ev.name === 'round_start') endKnockoutWait(ev.name);
  }
});

// ─── Waiting out the round the player was knocked out in ─────────────────────
// match_end fires the moment the local player is knocked out, while other
// fights of that round can still be running. Anyone who dies in one of them
// is placed against the player by TFT's same-round rule (see
// applySameRoundTiebreak in ledger/placement.ts), which can put them below the
// player. On 2026-11-20 a 3rd was reported as a 4th: the player went out at
// 6-2 with three others alive, one on 4 HP, who died in the same round about
// four seconds later. GEP sent that roster update, then round_end, within six
// seconds of match_end — but the pipeline had already run and reset the
// ledger, so neither was recorded.
//
// So while anyone else is still in, the pipeline waits for the round to end
// (round_end, or round_start if that is lost), and the ledger keeps
// recording meanwhile. The game closing ends the wait at once (onGameClosed),
// and the cap stops a round_end GEP never sends from holding the report.
const KNOCKOUT_ROUND_CAP_MS = 60_000;
let knockoutWait: ReturnType<typeof setTimeout> | null = null;

function coachAfterKnockoutRound(trigger: string): void {
  const state = (window as any).appState;
  if (knockoutWait != null || state.isProcessing) return;
  // After this session's report, the existing guard in runCoachingPipeline
  // discards spectating noise; nothing to wait for.
  if (state.pipelineRanThisSession || !othersStillInGame()) {
    runCoachingPipeline();
    return;
  }
  console.log('[bg] knocked out (', trigger, ') with others still in the round — waiting for it to end before coaching');
  showInGameToast('Waiting for this round to finish to confirm your placement…');
  knockoutWait = setTimeout(() => endKnockoutWait('cap reached'), KNOCKOUT_ROUND_CAP_MS);
}

function endKnockoutWait(reason: string): void {
  if (!cancelKnockoutWait(reason)) return;
  runCoachingPipeline();
}

// Clears a pending wait without running anything. True if one was pending.
function cancelKnockoutWait(reason: string): boolean {
  if (knockoutWait == null) return false;
  clearTimeout(knockoutWait);
  knockoutWait = null;
  console.log('[bg] knockout round wait over (', reason, ')');
  return true;
}

async function runCoachingPipeline(): Promise<void> {
  const state = (window as any).appState;
  if (state.isProcessing) return;
  if (state.pipelineRanThisSession) {
    // A real report already went out for this game session. Any further
    // trigger (typically onGameClosed's safety net firing on stray
    // round_start/round_end/battle_end noise from post-elimination spectate,
    // since the League client stays open watching remaining players finish)
    // is noise, not a second match. Ledger switches matchId on pseudo_match_id
    // changes, but spectate noise for the SAME match doesn't resend it, so the
    // existing zero-round guard below can't tell it apart from a real short
    // match — this flag is the actual fix. Drop the stray buffer so it can't
    // bleed into whatever the next real match's ledger becomes.
    console.log('[bg] pipeline already ran this session — ignoring duplicate trigger (likely post-elimination spectate noise)');
    resetLedger();
    return;
  }
  state.isProcessing = true;
  state.matchActive  = false;
  state.matchEnded   = true;
  state.appStatus    = computeStatus();
  pushStatusToDesktop();

  // Yield one microtask tick so the synchronous listeners.ts onEvents handler
  // (which fires in the same Overwolf event dispatch as this listener) can finish
  // calling appendEvent(match_end) before we flush.  Without this yield, the pipeline
  // flushes 2953 entries, then listeners.ts flushes 1 more (the match_end event) —
  // that second write overwrites the first because Overwolf writeFileContents always
  // overwrites (its 4th param is triggerUacIfRequired, not append).  After the yield,
  // match_end is already in the buffer, so we get ONE write with all entries.
  await Promise.resolve();

  // The info-update fallback in listeners.ts latches on whichever match-end signal
  // (me.placement or match_info.match_outcome) arrives first. When match_outcome wins
  // the race, the pipeline used to run before me.placement had ever been pushed to us,
  // so extractFinalPlacement() found nothing and silently fell back to 8th place.
  // Pull GEP's live state directly here — getInfo() returns the authoritative current
  // value regardless of which push event fired, closing that race.
  await fetchAndDispatchInitialState(injectInfoUpdate);

  let matchId = getCurrentMatchId();
  if (!matchId) {
    // GEP delivered match_end before pseudo_match_id (known race condition).
    // Generate a fallback ID, stamp it on the ledger, and flush the buffer to
    // disk so buffered events aren't lost.
    matchId = `fallback-${Date.now()}`;
    forceMatchId(matchId);
    flushSync();
    console.warn('[bg] no pseudo_match_id from GEP — using fallback:', matchId);
  }

  // Wait for all in-flight writeFileContents to complete before reading.
  await waitForFlush();
  await waitForFlush();

  try {
    console.log('[bg] pipeline step 0: start — matchId:', matchId);

    // 1. Load ledger from disk.
    const ledger   = await readLedger(matchId);
    console.log('[bg] pipeline step 1: ledger loaded — entries:', ledger.length);

    // 2. Reconstruct per-round snapshots, and stop on anything that is not
    // the player's own match (see UnusableReason in pipeline.ts).
    const read = readMatch(ledger);
    if (read.unusable) {
      console.warn('[bg] no match to coach —', read.unusable, '— entries:', ledger.length,
        'rounds:', read.snapshot?.rounds.length ?? 0, 'coverage:', JSON.stringify(read.snapshot?.capture ?? null),
        '— aborting pipeline for matchId:', matchId);
      return;
    }
    const { snapshot } = read;
    console.log('[bg] pipeline step 2: snapshots reconstructed — rounds:', snapshot.rounds.length, 'placement:', snapshot.finalPlacement);

    // Past this point we're committed to producing a real report for this
    // session — block any later trigger (see the entry guard above).
    state.pipelineRanThisSession = true;

    // 3-6. Set data, rule engine, brief, report and trend data.
    showInGameToast('Generating coaching report…');
    const { setId, meta, points, brief, report, featureVector, matchLabels } =
      await coachMatch(ledger, snapshot, priorFeatureHistory());
    console.log('[bg] pipeline steps 3-6: coached — set:', setId, 'champions:', Object.keys(meta.champions ?? {}).length,
      'decision points:', points.length, 'resolvedNotes:', brief.resolvedNotes?.length,
      'grade:', report.overall_grade, 'notes:', report.notes?.length);

    // 7. Persist to localStorage (src/persistence/db.ts).
    const lastRound  = snapshot.rounds.at(-1)?.label ?? 'unknown';
    const datePlayed = Date.now();
    const persisted = saveMatch({
      pseudoMatchId:  matchId,
      datePlayed,
      setId,
      placement:      snapshot.finalPlacement,
      placementSource: snapshot.placementSource,
      lastRound,
      brief,
      coachingReport: report,
      featureVector,
      matchLabels,
    });
    if (persisted) {
      console.log('[bg] pipeline step 7: match saved to DB');
      retrainPlayerProfile();
    } else {
      // The report still displays below (it's already in memory) but this
      // match won't appear in history — surface that now rather than let it
      // go unnoticed, since saveMatch used to be void and this failure mode
      // was previously silent.
      console.error('[bg] pipeline step 7: saveMatch failed — report will display but will NOT appear in match history');
    }

    // 8. Push to UI.
    state.latestReport = report;
    readHotkeyBinding((binding) => {
      const historyWarning = persisted ? '' : ' (history save failed — storage may be full)';
      // A set with no data/ folder only gets set-agnostic coaching (see
      // loadMeta) — say so, or the thinner report reads as the whole story.
      const setWarning = meta.setDataMissing ? ' (no data for this set yet — econ, HP, leveling and streak notes only)' : '';
      showInGameToast(`Coaching report ready${setWarning}${historyWarning} — press ${binding ?? '(hotkey not set)'} to view`);
    });
    console.log('[bg] pipeline step 8: opening desktop window');
    openDesktopWindow(report);

    console.log('[bg] pipeline complete — placement:', snapshot.finalPlacement);
  } catch (e) {
    console.error('[bg] pipeline error:', e);
    showInGameToast('Error generating report — check console');
  } finally {
    state.isProcessing = false;
    state.appStatus    = computeStatus();
    pushStatusToDesktop();
    resetLedger();
    resetMatchEndFlag();
  }
}

// Rebuilds a saved match's record from its ledger on disk with the parsing and
// rules live now, keeping what the ledger cannot reproduce (datePlayed, and
// any field an older record carries). Never opens a window — callers decide
// that. Shared by recovery and the two debug entry points.
// datePlayed defaults to the ledger's last entry — when the match ended.
// Returns null for a ledger that is not a playable match (spectating noise, a
// fragment): those must never be saved as one.
async function rebuildMatchFromLedger(matchId: string, datePlayed?: number) {
  const ledger = await readLedger(matchId);
  const read = readMatch(ledger);
  if (read.unusable) return null;
  const { snapshot } = read;

  datePlayed ??= ledger.at(-1)!.ts;
  const { setId, brief, report, featureVector, matchLabels } =
    await coachMatch(ledger, snapshot, priorFeatureHistory(matchId));
  const persisted = saveMatch({
    ...(loadMatch(matchId) ?? {}),
    pseudoMatchId:   matchId,
    datePlayed,
    setId,
    placement:       snapshot.finalPlacement,
    placementSource: snapshot.placementSource,
    lastRound:       snapshot.rounds.at(-1)?.label ?? 'unknown',
    brief,
    coachingReport:  report,
    featureVector,
    matchLabels,
  });
  if (persisted) retrainPlayerProfile();
  return { snapshot, report, persisted };
}

// ─── Recovering matches that were recorded but never reported ────────────────
// See recovery.ts. Runs once, shortly after the background window starts, and
// never during a match. The newest recovered report is handed to the desktop
// window's history without restoring the window, so it cannot pop up over a
// game.

const RECOVERY_CHECKED_KEY = 'tft:ledgers-checked';
const RECOVERY_DELAY_MS = 5000;

function loadCheckedLedgers(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(RECOVERY_CHECKED_KEY) ?? '[]') as string[]); }
  catch { return new Set(); }
}

function saveCheckedLedgers(ids: Set<string>): void {
  try { localStorage.setItem(RECOVERY_CHECKED_KEY, JSON.stringify([...ids].slice(-500))); }
  catch (e) { console.warn('[bg] recovery: could not remember checked ledgers —', e); }
}

function listLedgerFiles(): Promise<string[]> {
  return new Promise(resolve => {
    if (typeof overwolf.io?.dir !== 'function') { resolve([]); return; }
    overwolf.io.dir(getLedgerDir(), (result: any) => {
      resolve(result?.success
        ? (result.data ?? []).filter((f: any) => f?.type === 'file').map((f: any) => String(f.name))
        : []);
    });
  });
}

async function recoverUnreportedMatches(): Promise<void> {
  const state = (window as any).appState;
  if (state.matchActive || state.isProcessing) return;

  const checked = loadCheckedLedgers();
  const ids = pickLedgersToRecover(await listLedgerFiles(), id => !!loadMatch(id), checked, Date.now());
  if (ids.length === 0) return;
  console.log('[bg] recovery: building reports for', ids.length, 'recorded match(es) with none:', ids.join(', '));

  let newest: { report: any; datePlayed: number } | undefined;
  for (const id of ids) {
    checked.add(id);
    try {
      const rebuilt = await rebuildMatchFromLedger(id);
      if (!rebuilt?.persisted) {
        console.log('[bg] recovery:', id, rebuilt ? 'could not be saved' : 'is not a playable match — skipped');
        continue;
      }
      const datePlayed = loadMatch(id)?.datePlayed ?? 0;
      console.log('[bg] recovery:', id, 'recovered — placement', rebuilt.snapshot.finalPlacement);
      if (!newest || datePlayed > newest.datePlayed) newest = { report: rebuilt.report, datePlayed };
    } catch (e) {
      console.error('[bg] recovery:', id, 'failed —', e);
    }
  }
  saveCheckedLedgers(checked);

  if (newest) {
    state.latestReport = newest.report;
    try {
      const mw = (overwolf.windows.getMainWindow() as any);
      if (typeof mw?.receiveReport === 'function') mw.receiveReport(newest.report);
    } catch (e) {
      console.warn('[bg] recovery: desktop window not ready —', e);
    }
  }
}

// After an update, rebuild every saved report with the code now running (see
// matchesToRebuild in recovery.ts). Never while the game is running: Overwolf
// starts coachv when the game launches, five seconds in is the loading screen
// (no round has started, so matchActive is still false), and rebuilding every
// saved match there would compete with the game. It runs on a launch without
// the game, or after the game closes. The version is only recorded once the
// pass finishes, so an interrupted pass runs again. A match whose ledger is
// gone keeps its old report.
function currentAppVersion(): Promise<string | null> {
  return new Promise(resolve => {
    try {
      overwolf.extensions.current.getManifest((m: any) => resolve(m?.meta?.version ?? null));
    } catch {
      resolve(null);
    }
  });
}

// 1.0.1 and earlier kept the League client's login (credentials.*) and account
// ids in every Set 18+ ledger. Removed from new recordings at capture; this
// cleans the ones already on disk, once, outside games. The flag is set only
// after a full pass, so an interrupted pass resumes next launch.
const PRIVATE_SCRUB_KEY = 'tft:ledgers-private-scrub';
async function scrubPrivateSignalsOnce(): Promise<void> {
  const state = (window as any).appState;
  if (localStorage.getItem(PRIVATE_SCRUB_KEY) === '1') return;
  let files = 0, lines = 0;
  for (const m of listRecentMatches(1000)) {
    if (state.gameRunning || state.matchActive || state.isProcessing) return;
    const removed = await scrubSavedLedger(m.pseudo_match_id);
    if (removed > 0) { files++; lines += removed; }
  }
  try { localStorage.setItem(PRIVATE_SCRUB_KEY, '1'); } catch { /* retried next launch */ }
  console.log(`[bg] private-signal scrub done — ${lines} line(s) removed from ${files} ledger(s)`);
}

async function refreshReportsForNewVersion(): Promise<void> {
  const state = (window as any).appState;
  if (state.gameRunning || state.matchActive || state.isProcessing) return;
  const version = await currentAppVersion();
  const ids = matchesToRebuild(listRecentMatches(200), localStorage.getItem(REPORTS_VERSION_KEY), version);
  if (ids.length === 0) return;
  console.log('[bg] app version', version, '— rebuilding', ids.length, 'saved report(s) with the current code');

  let newest: { report: any; datePlayed: number } | undefined;
  for (const id of ids) {
    if (state.gameRunning || state.matchActive || state.isProcessing) {
      console.log('[bg] report rebuild paused for the game — the rest run once it closes');
      return;
    }
    try {
      const datePlayed = loadMatch(id)?.datePlayed;
      const rebuilt = await rebuildMatchFromLedger(id, datePlayed);
      if (!rebuilt?.persisted) {
        console.log('[bg] report rebuild:', id, rebuilt ? 'could not be saved' : 'has no usable ledger — old report kept');
        continue;
      }
      if (!newest || (datePlayed ?? 0) >= newest.datePlayed) newest = { report: rebuilt.report, datePlayed: datePlayed ?? 0 };
    } catch (e) {
      console.error('[bg] report rebuild:', id, 'failed —', e);
    }
  }
  try { localStorage.setItem(REPORTS_VERSION_KEY, version!); }
  catch (e) { console.warn('[bg] report rebuild: could not record the version —', e); }

  if (newest) {
    state.latestReport = newest.report;
    try {
      const mw = (overwolf.windows.getMainWindow() as any);
      if (typeof mw?.receiveReport === 'function') mw.receiveReport(newest.report);
    } catch (e) {
      console.warn('[bg] report rebuild: desktop window not ready —', e);
    }
  }
}

setTimeout(async () => {
  await recoverUnreportedMatches();
  await scrubPrivateSignalsOnce();
  await refreshReportsForNewVersion();
}, RECOVERY_DELAY_MS);

// ─── Window helpers ───────────────────────────────────────────────────────────

function openDesktopWindow(report: any): void {
  overwolf.windows.obtainDeclaredWindow('desktop', (result: any) => {
    console.log('[bg] obtainDeclaredWindow(desktop):', JSON.stringify({ success: result.success, id: result.window?.id, state: result.window?.stateEx }));
    if (!result.success) {
      console.error('[bg] failed to obtain desktop window:', result.error);
      return;
    }
    ensureWindowOnScreen(result.window, () => {
      overwolf.windows.restore(result.window.id, (restoreResult: any) => {
        console.log('[bg] restore(desktop):', JSON.stringify(restoreResult));
        try {
          const mw = (overwolf.windows.getMainWindow() as any);
          if (typeof mw?.receiveReport === 'function') {
            console.log('[bg] delivering report via receiveReport()');
            mw.receiveReport(report);
            return;
          }
          console.warn('[bg] receiveReport not found on main window — falling back to sendMessage');
        } catch (e) {
          console.error('[bg] getMainWindow() threw:', e);
        }
        console.log('[bg] delivering report via sendMessage');
        overwolf.windows.sendMessage(result.window.id, 'new_report', report, (msgResult: any) => {
          console.log('[bg] sendMessage(new_report):', JSON.stringify(msgResult));
        });
      });
    });
  });
}

// Toast duration must match index.tsx's own setTimeout(() => setToast(null), 5000)
// so the window minimizes right as the toast finishes fading, not before/after.
const TOAST_DURATION_MS = 5000;
const IN_GAME_WINDOW_POSITIONED_KEY = 'tft:in-game-window-positioned';

// The in_game window requires an explicit restore() before sendMessage —
// Overwolf won't render a minimized/never-shown window's content even if a
// message is delivered to it. Positioned bottom-right on first-ever call
// (typical toast corner); Overwolf persists position after that, so later
// calls just clamp it back on-screen via ensureWindowOnScreen. Minimized
// again after TOAST_DURATION_MS so it isn't sitting restored (and blocking
// game input over its full bounds) between toasts.
function showInGameToast(message: string): void {
  overwolf.windows.obtainDeclaredWindow('in_game', (result: any) => {
    if (!result.success) {
      console.error('[bg] failed to obtain in_game window:', result.error);
      return;
    }
    const win = result.window;

    function send() {
      overwolf.windows.restore(win.id, () => {
        overwolf.windows.sendMessage(win.id, 'toast', message, () => {});
        setTimeout(() => overwolf.windows.minimize(win.id), TOAST_DURATION_MS);
      });
    }

    if (localStorage.getItem(IN_GAME_WINDOW_POSITIONED_KEY)) {
      ensureWindowOnScreen(win, send);
      return;
    }

    overwolf.utils.getMonitorsList((monitorsResult: any) => {
      const monitors = monitorsResult?.success ? monitorsResult.displays ?? [] : [];
      const primary  = monitors.find((m: any) => m.is_primary) ?? monitors[0];
      localStorage.setItem(IN_GAME_WINDOW_POSITIONED_KEY, '1');

      if (!primary) {
        send();
        return;
      }

      const margin = 20;
      const left = Math.round(primary.x + primary.width - win.width - margin);
      const top  = Math.round(primary.y + primary.height - win.height - margin);
      overwolf.windows.changePosition(win.id, left, top, () => send());
    });
  });
}

// ─── Hotkey listener ──────────────────────────────────────────────────────────

// See desktop-toggle.ts for why this is a custom hotkey that takes focus.
registerToggleHotkey();
registerAppLaunchHandler();

// ─── Stored Riot account data from earlier builds ─────────────────────────────
// 0.1.0/0.1.1 stored a pasted personal Riot API key under tft:settings, and the
// sign-in build stored a Riot session there; the meta crawler kept its progress
// under tft:meta-crawl-state. coachv no longer links a Riot account, so none of
// it is read again — remove it rather than leave a key on the player's machine.
for (const key of ['tft:settings', 'tft:meta-crawl-state']) {
  try { localStorage.removeItem(key); }
  catch (e) { console.warn('[bg] could not remove stored', key, '—', e); }
}

// Make sure the desktop window exists and is on-screen, but do NOT restore it
// here. Restoring on background startup can steal focus and kick the user out
// of gameplay when Overwolf reloads or re-attaches the controller. The desktop
// window is restored explicitly only when we actually need to show a report or
// when the user toggles it with the hotkey.
overwolf.windows.obtainDeclaredWindow('desktop', (result: any) => {
  if (!result.success) return;
  ensureWindowOnScreen(result.window, () => {
    // Small delay to let the desktop React tree mount before the first status
    // message arrives. No restore() call here on purpose.
    setTimeout(pushStatusToDesktop, 500);
  });
});

console.log('[bg] background controller started');

// ─── Dev debug helpers ────────────────────────────────────────────────────────
// Call from background DevTools console to simulate a game session without a
// real game running.
//
//   window.__debugSimulateGameLaunch()   — registers GEP + attaches listeners
//   window.__debugInfo(feature, key, value) — inject an info-update directly
//   window.__debugEvent(name, data)         — inject an event directly
//
// __debugInfo/__debugEvent bypass the GEP provider layer entirely, so they work
// even when setRequiredFeatures fails (no real game running).

(window as any).__debugSimulateGameLaunch = async () => {
  const s = (window as any).appState;
  handleGameModeUpdate('tft');
  s.gameRunning = true;
  s.gameMode    = getGameMode();
  s.matchActive = true;
  s.appStatus   = computeStatus();
  // Attempt feature registration — may succeed if gep-sim's provider is active.
  console.log('[debug] attempting setRequiredFeatures…');
  const ok = await registerTftFeatures(3);
  console.log(`[debug] setRequiredFeatures: ${ok ? 'OK' : 'failed — use __debugInfo/__debugEvent instead'}`);
  attachListeners();
  console.log('[debug] ready — fire gep-sim events, or use __debugInfo/__debugEvent');
};

// Direct injection — bypasses gep-sim and setRequiredFeatures entirely.
(window as any).__debugInfo = (feature: string, key: string, value: unknown) => {
  injectInfoUpdate(feature, key, value);
  console.log(`[debug] injected info: ${feature}.${key} =`, value);
};

(window as any).__debugEvent = (name: string, data: string = '') => {
  if (name === 'match_end') {
    console.log('[debug] injected match_end — running pipeline');
    runCoachingPipeline();
  } else {
    appendEvent({ ts: Date.now(), kind: 'event', name, data });
    console.log(`[debug] injected event: ${name}`);
  }
};

// Reports which GEP feature.key pairs actually showed up in a saved match's
// raw ledger — answers "did GEP send streak/rank/augments this game" from
// real captured data instead of guessing. Defaults to the most recent match.
//
//   window.__debugLedgerCoverage()            — most recent saved match
//   window.__debugLedgerCoverage('<matchId>') — a specific match
(window as any).__debugLedgerCoverage = async (matchId?: string) => {
  const id = matchId ?? listRecentMatches(1)[0]?.pseudo_match_id;
  if (!id) {
    console.warn('[debug] no saved matches found — play a match first');
    return undefined;
  }
  const record = loadMatch(id);
  if (!record) {
    console.warn('[debug] no saved match found for id:', id);
    return undefined;
  }
  const ledger = await readLedger(id);
  const coverage = summarizeLedgerCoverage(ledger);
  console.log(`[debug] ledger coverage for ${id} (placement ${record.placement}, ${ledger.length} ledger entries):\n${formatLedgerCoverage(coverage)}`);
  return coverage;
};

// Pulls actual raw payload values for specific feature.key pairs from a saved
// match — use this before writing parsing logic for a newly-discovered key,
// since __debugLedgerCoverage only tells you a key exists, not its shape.
//
//   window.__debugRawSamples()                                — every key, 5 samples each, most recent match
//   window.__debugRawSamples(['roster.player_status'])         — just this key, most recent match
//   window.__debugRawSamples(['me.picked_augment'], '<matchId>') — a specific match
(window as any).__debugRawSamples = async (keyFilter?: string[], matchId?: string) => {
  const id = matchId ?? listRecentMatches(1)[0]?.pseudo_match_id;
  if (!id) {
    console.warn('[debug] no saved matches found — play a match first');
    return undefined;
  }
  const record = loadMatch(id);
  if (!record) {
    console.warn('[debug] no saved match found for id:', id);
    return undefined;
  }
  const ledger = await readLedger(id);
  const samples = sampleRawValues(ledger, 5, keyFilter);
  console.log(`[debug] raw value samples for ${id}:\n${formatRawSamples(samples)}`);
  return samples;
};

// Re-runs the coaching pipeline (steps 2-8 of runCoachingPipeline) against an
// already-saved match's raw ledger, using whatever parsing logic is live right
// now — lets a fix to reconstructSnapshots/checkers be verified against a real
// past match without needing to replay a new game. generateCoachingReport is
// fully local/deterministic (see report-generator.ts — no LLM call exists
// yet), so this has no external side effects; it does overwrite the saved
// record with the recomputed result.
//
//   window.__debugReprocessMatch()            — most recent saved match
//   window.__debugReprocessMatch('<matchId>') — a specific match
(window as any).__debugReprocessMatch = async (matchId?: string) => {
  const id = matchId ?? listRecentMatches(1)[0]?.pseudo_match_id;
  if (!id) {
    console.warn('[debug] no saved matches found — play a match first');
    return undefined;
  }
  const record = loadMatch(id);
  if (!record) {
    console.warn('[debug] no saved match found for id:', id);
    return undefined;
  }

  const rebuilt = await rebuildMatchFromLedger(id, record.datePlayed);
  if (!rebuilt) {
    console.warn('[debug] no ledger found on disk for matchId:', id);
    return undefined;
  }
  const { snapshot, report } = rebuilt;

  console.log(`[debug] reprocessed ${id} — old placement:${record.placement} new placement:${snapshot.finalPlacement} (${snapshot.placementSource}), augments:${JSON.stringify(snapshot.augments)}, godPicks:${JSON.stringify(snapshot.godPicks)}`);

  (window as any).appState.latestReport = report;
  openDesktopWindow(report);
  return report;
};

// Recovers a match whose ledger reached disk but never made it into DB —
// e.g. saveMatch failing on a localStorage quota error (see the eviction
// retry in src/persistence/db.ts). __debugReprocessMatch above requires
// loadMatch(id) to already succeed, so it can't help here; this reads
// straight from the ledger file instead of requiring an existing DB record.
//
//   window.__debugRecoverMatch('<matchId>') — matchId from the failed
//   "[db] saveMatch failed" log line (e.g. "fallback-1785165189062")
(window as any).__debugRecoverMatch = async (matchId: string) => {
  const rebuilt = await rebuildMatchFromLedger(matchId, Date.now());
  if (!rebuilt) {
    console.warn('[debug] no ledger found on disk for matchId:', matchId);
    return undefined;
  }
  const { snapshot, report, persisted } = rebuilt;
  console.log(`[debug] recovered ${matchId} — placement:${snapshot.finalPlacement} (${snapshot.placementSource}) persisted:${persisted}`);
  if (persisted) {
    (window as any).appState.latestReport = report;
    openDesktopWindow(report);
  }
  return report;
};

// One-time backfill: attaches featureVector/matchLabels to every already-
// indexed match that doesn't have them yet (older matches saved before the
// Player Trends feature existed), then retrains the profile once at the end.
//
// Index-only, by design: this only reaches matches already present in
// tft:index/tft:match:<id>. It does NOT enumerate raw .jsonl ledger files
// that have no matching index entry (e.g. from a save that hit the
// localStorage quota) — that would need Overwolf's directory-listing API
// (overwolf.io.dir), which nothing in this codebase uses or has verified yet.
// Treat "sweep up orphaned ledger files" as a separate follow-up, not done here.
//
//   window.__debugBackfillFeatureVectors()
(window as any).__debugBackfillFeatureVectors = async () => {
  const summaries = listRecentMatches(200);
  let processed = 0;
  let skipped   = 0;

  for (const s of summaries) {
    const record = loadMatch(s.pseudo_match_id);
    if (!record) { skipped++; continue; }
    // Already on the current schema. A record from an older schema (db.ts
    // skips those when training) is reprocessed like one with no vector.
    if (record.featureVector?.schemaVersion === FEATURE_SCHEMA_VERSION && record.matchLabels) { skipped++; continue; }

    const ledger = await readLedger(s.pseudo_match_id);
    const read = readMatch(ledger);
    if (read.unusable) { skipped++; continue; }

    // No history passed deliberately: this loop backfills featureVector/
    // matchLabels for old matches and throws the report away. A history clause
    // here would be computed and discarded, and worse, each backfilled match
    // would see a different slice of history depending on loop order.
    const { featureVector, matchLabels } = await coachMatch(ledger, read.snapshot);

    saveMatch({ ...record, featureVector, matchLabels });
    processed++;
  }

  retrainPlayerProfile();
  console.log(`[debug] backfill complete — processed:${processed} skipped:${skipped}`);
  return { processed, skipped };
};
