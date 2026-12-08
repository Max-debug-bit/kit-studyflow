// AnkiConnect client (http://127.0.0.1:8765) + Real Per-Deck Revlog Time + Sync History + Option B fallback

import {
  store,
  toDateStr,
  toTimeStr,
  addDays,
  parseDateStr,
  filterLeafAnkiDecks,
  isAnkiDeckExcluded
} from './store.js';

const MAX_SYNC_HISTORY = 180;
const REVLOG_LOOKBACK_DAYS = 180;
const ANKI_DAY_ROLLOVER_HOURS = 4; // Matches Anki Desktop default (04:00 AM study-day cutoff)

export function ankiStudyDateStr(ms) {
  return toDateStr(new Date(ms - ANKI_DAY_ROLLOVER_HOURS * 3600 * 1000));
}

function ankiStudyDayStartMs(dStr) {
  const dt = parseDateStr(dStr);
  dt.setHours(ANKI_DAY_ROLLOVER_HOURS, 0, 0, 0);
  return dt.getTime();
}

async function ankiInvoke(action, params = {}, url = null, timeoutMs = 8000) {
  const endpoint = (url || store.state.anki.url || 'http://127.0.0.1:8765').trim();
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, version: 6, params }),
      signal: ctrl?.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    return data.result;
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('AnkiConnect-Timeout (8 s) — ist ein Dialog in Anki offen?');
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function getAnkiWeights() {
  const a = store.state.anki || {};
  return {
    secNew: Math.max(5, Number(a.secNew) || 45),       // Blau: Neue Karten
    secLearn: Math.max(5, Number(a.secLearn) || 30),   // Rot: Lern-/Wiederholungs-Stufe
    secReview: Math.max(5, Number(a.secReview) || 15)  // Grün: Fällige Reviews
  };
}

export function estimateAnkiMinutes({ newCards = 0, learnCards = 0, reviewCards = 0 }) {
  const { secNew, secLearn, secReview } = getAnkiWeights();
  const totalSec = (Math.max(0, newCards) * secNew) +
                   (Math.max(0, learnCards) * secLearn) +
                   (Math.max(0, reviewCards) * secReview);
  return Math.ceil(totalSec / 60);
}

export function recordAnkiSyncPoint(summary, ts = Date.now()) {
  if (!summary) return;
  if (!Array.isArray(store.state.anki.syncHistory)) store.state.anki.syncHistory = [];
  const hist = store.state.anki.syncHistory;
  const b = Math.max(0, Number(summary.totalNew) || 0);
  const r = Math.max(0, Number(summary.totalLearn) || 0);
  const g = Math.max(0, Number(summary.totalReview) || 0);
  const tot = Math.max(0, Number(summary.totalDue ?? (b + r + g)) || 0);
  const estMin = Math.max(0, Number(summary.estMinutes) || 0);

  const last = hist[hist.length - 1];
  const curStudyDay = ankiStudyDateStr(ts);
  const sameStudyDay = Boolean(last && ankiStudyDateStr(last.ts) === curStudyDay);

  if (sameStudyDay) {
    // 1. Never create noisy duplicate points on the same study day when counts haven't changed
    if (last.b === b && last.r === r && last.g === g) {
      last.ts = ts;
      last.estMin = estMin;
      return;
    }
    // 2. Coalesce rapid successive sync clicks (< 5 min) in-place instead of cluttering the graph
    if (Math.abs(ts - last.ts) < 5 * 60 * 1000) {
      last.ts = ts;
      last.b = b;
      last.r = r;
      last.g = g;
      last.tot = tot;
      last.estMin = estMin;
      return;
    }
  }

  hist.push({ ts, b, r, g, tot, estMin });
  if (hist.length > MAX_SYNC_HISTORY) {
    store.state.anki.syncHistory = hist.slice(-MAX_SYNC_HISTORY);
  }
}

export function syncDayAnkiFromRevlog(dStr = toDateStr(), { save = false } = {}) {
  if (store.state.anki?.autoLogTime === false) {
    return { changed: false, minutes: 0, cards: 0 };
  }
  const dayDecks = store.state.anki?.reviewByDay?.[dStr];
  const excluded = store.state.anki?.excludedDecks || [];
  let totalSec = 0;
  let totalCards = 0;

  if (dayDecks && typeof dayDecks === 'object') {
    for (const [fullName, stat] of Object.entries(dayDecks)) {
      if (!stat) continue;
      const shortName = fullName.split('::').pop() || fullName;
      if (isAnkiDeckExcluded(fullName, shortName, excluded)) continue;
      totalSec += Number(stat.sec) || 0;
      totalCards += Number(stat.cards) || 0;
    }
  }

  const totalMin = Math.round(totalSec / 60);
  const autoId = `anki_auto_${dStr}`;
  const existingIdx = store.state.e.findIndex(
    (x) => String(x.id) === autoId || (x.d === dStr && x.k === 'a' && x.autoAnki === true)
  );

  // In 'sum' mode, avoid adding an autoAnki entry on top of an existing manual Anki entry on the same day
  if (store.state.mode === 'sum' && existingIdx < 0 && store.state.e.some((x) => x.d === dStr && x.k === 'a' && !x.autoAnki)) {
    return { changed: false, minutes: totalMin, cards: totalCards };
  }

  // In 'last' mode, never let an autoAnki sync undercut a higher manual Anki entry logged on the same day
  if (store.state.mode === 'last' && totalMin > 0) {
    const higherManual = store.state.e.some(
      (x) => x.d === dStr && x.k === 'a' && !x.autoAnki && (Number(x.m) || 0) > totalMin
    );
    if (higherManual) return { changed: false, minutes: totalMin, cards: totalCards };
  }

  let changed = false;
  const noteStr = `${totalCards} Karten (Anki-Sync)`;
  if (totalMin > 0) {
    if (existingIdx >= 0) {
      const cur = store.state.e[existingIdx];
      if (cur.m !== totalMin || cur.ankiCards !== totalCards) {
        cur.m = totalMin;
        cur.blockMin = totalMin;
        cur.t = toTimeStr();
        cur.ankiCards = totalCards;
        cur.note = noteStr;
        cur.updatedAt = Date.now();
        store.invalidateCaches();
        changed = true;
      }
    } else {
      store.state.e.push({
        id: autoId,
        d: dStr,
        t: toTimeStr(),
        m: totalMin,
        blockMin: totalMin,
        k: 'a',
        act: 'anki',
        autoAnki: true,
        ankiCards: totalCards,
        note: noteStr,
        updatedAt: Date.now()
      });
      store.invalidateCaches();
      changed = true;
    }
  } else if (existingIdx >= 0) {
    const [removed] = store.state.e.splice(existingIdx, 1);
    if (removed?.id !== undefined) store.markDeleted(removed.id);
    store.invalidateCaches();
    changed = true;
  }

  if (changed && save) store.save();
  return { changed, minutes: totalMin, cards: totalCards };
}

export async function syncAnkiConnect() {
  const url = store.state.anki.url || 'http://127.0.0.1:8765';
  const nowTs = Date.now();

  // Seed previous deck snapshot as initial graph point if syncHistory was empty before upgrading
  if (
    (!Array.isArray(store.state.anki.syncHistory) || store.state.anki.syncHistory.length === 0) &&
    store.state.anki.lastSyncAt > 0 &&
    Array.isArray(store.state.anki.decks) &&
    store.state.anki.decks.length > 0 &&
    nowTs - store.state.anki.lastSyncAt >= 15000
  ) {
    recordAnkiSyncPoint(getAnkiLoadSummary(), store.state.anki.lastSyncAt);
  }

  // Use deckNamesAndIds so we get the FULL hierarchical path ("Studium::Werkstoffkunde") mapped to deck_id.
  const nameToId = await ankiInvoke('deckNamesAndIds', {}, url);
  const allFullNames = Object.keys(nameToId || {});
  const idToFullName = {};
  for (const fullName of allFullNames) {
    idToFullName[String(nameToId[fullName])] = fullName;
  }

  // Exclude parent/container decks that have subdecks (e.g. "Studium" when "Studium::Werkstoffkunde" exists)
  const parentFullNames = new Set();
  for (const name of allFullNames) {
    const prefix = `${name}::`;
    if (allFullNames.some((other) => other.startsWith(prefix))) {
      parentFullNames.add(name);
    }
  }

  const leafFullNames = allFullNames.filter((name) => !parentFullNames.has(name));

  const statsMap = leafFullNames.length
    ? await ankiInvoke('getDeckStats', { decks: leafFullNames }, url)
    : {};

  const decks = [];
  for (const key of Object.keys(statsMap || {})) {
    const d = statsMap[key];
    if (!d) continue;
    const fullName = idToFullName[String(d.deck_id ?? key)] || d.name || '';
    if (!fullName || parentFullNames.has(fullName)) continue;
    const parts = fullName.split('::');
    const shortName = parts[parts.length - 1];
    const group = parts.length > 1 ? parts.slice(0, -1).join(' / ') : '';

    const newCards = Number(d.new_count) || 0;
    const learnCards = Number(d.learn_count) || 0;
    const reviewCards = Number(d.review_count) || 0;
    const due = newCards + learnCards + reviewCards;
    if (fullName === 'Default' && due === 0) continue;
    decks.push({
      name: shortName,
      fullName,
      group,
      due,
      newCards,
      learnCards,
      reviewCards
    });
  }
  decks.sort((a, b) => b.due - a.due);

  // Fetch exact per-deck review durations from Anki's revlog (last 180 days, 1 batched multi call)
  if (leafFullNames.length) {
    try {
      const startID = nowTs - REVLOG_LOOKBACK_DAYS * 86400 * 1000;
      const cutoffDateStr = ankiStudyDateStr(startID);
      const minKeepDateStr = ankiStudyDateStr(nowTs - 365 * 86400 * 1000);
      const paceCutoffMs = nowTs - 30 * 86400 * 1000;

      const actions = leafFullNames.map((deck) => ({
        action: 'cardReviews',
        params: { deck, startID }
      }));
      const multiRes = await ankiInvoke('multi', { actions }, url);

      // Keep archived days older than the 180d lookback (up to 365d), refresh everything >= cutoffDateStr cleanly
      const nextReviewByDay = {};
      for (const [oldDay, oldVal] of Object.entries(store.state.anki.reviewByDay || {})) {
        if (oldDay >= minKeepDateStr && oldDay < cutoffDateStr && oldVal && typeof oldVal === 'object') {
          nextReviewByDay[oldDay] = oldVal;
        }
      }

      const excluded = store.state.anki.excludedDecks || [];
      let secNewSum = 0, cntNew = 0;
      let secLearnSum = 0, cntLearn = 0;
      let secRevSum = 0, cntRev = 0;
      // Track unique cards reviewed per Anki study day across ALL non-excluded decks (incl. AnkiDroid!)
      const uniqueByDay = {}; // { [dStr]: { cards: Map<cid, { cat, firstMs, lastMs }>, revs, firstMs, lastMs } }

      if (Array.isArray(multiRes)) {
        multiRes.forEach((item, idx) => {
          const fullName = leafFullNames[idx];
          if (!fullName) return;
          const rows = Array.isArray(item) ? item : (Array.isArray(item?.result) ? item.result : []);
          if (!rows.length) return;

          const shortName = fullName.split('::').pop() || fullName;
          const isExcl = isAnkiDeckExcluded(fullName, shortName, excluded);
          const dayAcc = {};

          for (const row of rows) {
            if (!Array.isArray(row) || row.length < 8) continue;
            const revMs = Number(row[0]) || 0;
            const cid = row[1];
            if (revMs <= 0) continue;
            const durSec = Math.max(0, Math.min(180, (Number(row[7]) || 0) / 1000));
            const dStr = ankiStudyDateStr(revMs);
            if (!dayAcc[dStr]) dayAcc[dStr] = { sec: 0, cards: 0 };
            dayAcc[dStr].sec += durSec;
            dayAcc[dStr].cards += 1;

            const prevIvl = Number(row[5]) || 0;
            const revType = Number(row[8]) || 0;
            const cardCat = (revType === 0 && prevIvl === 0)
              ? 'b'
              : (revType === 1 ? 'g' : 'r');

            if (!isExcl) {
              if (!uniqueByDay[dStr]) {
                uniqueByDay[dStr] = { cards: new Map(), revs: 0, firstMs: revMs, lastMs: revMs };
              }
              const uDay = uniqueByDay[dStr];
              uDay.revs += 1;
              if (revMs < uDay.firstMs) uDay.firstMs = revMs;
              if (revMs > uDay.lastMs) uDay.lastMs = revMs;
              const cidKey = String(cid ?? `${revMs}_${uDay.revs}`);
              const prevCard = uDay.cards.get(cidKey);
              if (!prevCard) {
                uDay.cards.set(cidKey, { cat: cardCat, firstMs: revMs, lastMs: revMs });
              } else {
                if (revMs < prevCard.firstMs) {
                  prevCard.firstMs = revMs;
                  prevCard.cat = cardCat; // Initial state at start of day determines B/R/G origin
                }
                if (revMs > prevCard.lastMs) prevCard.lastMs = revMs;
              }
            }

            if (!isExcl && revMs >= paceCutoffMs) {
              if (revType === 0 && prevIvl === 0) {
                secNewSum += durSec;
                cntNew++;
              } else if (revType === 0 || revType === 2) {
                secLearnSum += durSec;
                cntLearn++;
              } else {
                secRevSum += durSec;
                cntRev++;
              }
            }
          }

          for (const [dStr, stat] of Object.entries(dayAcc)) {
            if (!nextReviewByDay[dStr]) nextReviewByDay[dStr] = {};
            nextReviewByDay[dStr][fullName] = {
              sec: Math.round(stat.sec),
              cards: stat.cards
            };
          }
        });
      }

      const nextDailyTimeline = {};
      for (const [oldD, oldV] of Object.entries(store.state.anki.dailyTimeline || {})) {
        if (oldD >= minKeepDateStr && oldD < cutoffDateStr && oldV) {
          nextDailyTimeline[oldD] = oldV;
        }
      }
      for (const [dStr, uDay] of Object.entries(uniqueByDay)) {
        let bCnt = 0, rCnt = 0, gCnt = 0;
        for (const cInfo of uDay.cards.values()) {
          if (cInfo.cat === 'b') bCnt++;
          else if (cInfo.cat === 'g') gCnt++;
          else rCnt++;
        }
        nextDailyTimeline[dStr] = {
          b: bCnt,
          r: rCnt,
          g: gCnt,
          tot: bCnt + rCnt + gCnt,
          revs: uDay.revs,
          firstMs: uDay.firstMs,
          lastMs: uDay.lastMs
        };
      }

      store.state.anki.reviewByDay = nextReviewByDay;
      store.state.anki.dailyTimeline = nextDailyTimeline;
      store.state.anki.paceStats = {
        secNewReal: cntNew > 0 ? Math.round(secNewSum / cntNew) : 0,
        cntNew,
        secLearnReal: cntLearn > 0 ? Math.round(secLearnSum / cntLearn) : 0,
        cntLearn,
        secRevReal: cntRev > 0 ? Math.round(secRevSum / cntRev) : 0,
        cntRev
      };
    } catch (err) {
      console.warn('AnkiConnect cardReviews optional fetch skipped:', err);
    }
  }

  store.state.anki.decks = decks;
  store.state.anki.lastSyncAt = nowTs;
  store.state.anki.updatedAt = nowTs;
  store.state.anki.mode = 'auto';

  const summary = getAnkiLoadSummary();
  recordAnkiSyncPoint(summary, nowTs);
  const studyDayStr = ankiStudyDateStr(nowTs);
  const calDayStr = toDateStr(new Date(nowTs));
  const autoLogged = syncDayAnkiFromRevlog(studyDayStr, { save: false });
  if (calDayStr !== studyDayStr) {
    syncDayAnkiFromRevlog(calDayStr, { save: false });
  }
  store.save();

  return {
    ok: true,
    deckCount: summary.allDecks ? summary.allDecks.length : decks.length,
    filteredParents: Array.from(parentFullNames),
    totalDue: summary.totalDue,
    newCards: summary.totalNew,
    learnCards: summary.totalLearn,
    reviewCards: summary.totalReview,
    estMinutes: summary.estMinutes,
    todayRealMin: autoLogged.minutes,
    todayRealCards: autoLogged.cards
  };
}

export function toggleExcludedAnkiDeck(deckKey) {
  const clean = String(deckKey || '').trim();
  if (!clean) return;
  if (!Array.isArray(store.state.anki.excludedDecks)) store.state.anki.excludedDecks = [];
  if (!store.state.anki.excludedMeta || typeof store.state.anki.excludedMeta !== 'object') store.state.anki.excludedMeta = {};
  const idx = store.state.anki.excludedDecks.indexOf(clean);
  const nowTs = Date.now();
  if (idx >= 0) {
    store.state.anki.excludedDecks.splice(idx, 1);
    store.state.anki.excludedMeta[clean] = { excluded: false, ts: nowTs };
  } else {
    store.state.anki.excludedDecks.push(clean);
    store.state.anki.excludedMeta[clean] = { excluded: true, ts: nowTs };
  }
  store.state.anki.updatedAt = nowTs;
  syncDayAnkiFromRevlog(toDateStr(), { save: false });
  store.save();
}

export function getAnkiLoadSummary() {
  const anki = store.state.anki || {};
  const weights = getAnkiWeights();

  if (anki.mode === 'manual' || !Array.isArray(anki.decks) || !anki.decks.length) {
    const totalNew = Math.max(0, Number(anki.manualNew) || 0);
    const totalLearn = Math.max(0, Number(anki.manualLearn) || 0);
    const rawReview = anki.manualReview !== undefined ? Number(anki.manualReview) || 0 : 0;
    const totalReview = (totalNew === 0 && totalLearn === 0 && rawReview === 0 && Number(anki.manualDue) > 0)
      ? Math.max(0, Number(anki.manualDue))
      : Math.max(0, rawReview);
    const totalDue = totalNew + totalLearn + totalReview;
    const estMinutes = estimateAnkiMinutes({ newCards: totalNew, learnCards: totalLearn, reviewCards: totalReview });
    return {
      source: 'manual',
      lastSyncAt: anki.lastSyncAt || 0,
      totalNew,
      totalLearn,
      totalReview,
      totalDue,
      totalCards: totalDue,
      estMinutes,
      weights,
      decks: []
    };
  }

  const excludedSet = new Set(Array.isArray(anki.excludedDecks) ? anki.excludedDecks : []);
  const leafDecks = filterLeafAnkiDecks(anki.decks, anki.excludedDecks);

  const totalNew = leafDecks.reduce((s, d) => s + (d.newCards || 0), 0);
  const totalLearn = leafDecks.reduce((s, d) => s + (d.learnCards || 0), 0);
  const totalReview = leafDecks.reduce((s, d) => s + (d.reviewCards || 0), 0);
  const totalDue = totalNew + totalLearn + totalReview;
  const estMinutes = estimateAnkiMinutes({ newCards: totalNew, learnCards: totalLearn, reviewCards: totalReview });
  const hasLegacyDecks = anki.decks.some((d) => !d.fullName);

  return {
    source: 'ankiconnect',
    lastSyncAt: anki.lastSyncAt || 0,
    totalNew,
    totalLearn,
    totalReview,
    totalDue,
    totalCards: totalDue,
    estMinutes,
    weights,
    decks: leafDecks.filter((d) => d.due > 0).slice(0, 12),
    allDecks: leafDecks,
    excludedDecks: Array.from(excludedSet),
    hasLegacyDecks
  };
}

export function getAnkiReviewAnalytics(todayStr = toDateStr()) {
  const anki = store.state.anki || {};
  const reviewByDay = anki.reviewByDay || {};
  const excluded = anki.excludedDecks || [];
  const min7 = addDays(todayStr, -6);
  const min30 = addDays(todayStr, -29);

  let todaySec = 0, todayCards = 0;
  let weekSec = 0, weekCards = 0;
  let monthSec = 0, monthCards = 0;
  let totalSec = 0, totalCards = 0;
  const todayDecks = [];

  for (const [dStr, dayDecks] of Object.entries(reviewByDay)) {
    if (!dayDecks || typeof dayDecks !== 'object') continue;
    for (const [fullName, stat] of Object.entries(dayDecks)) {
      if (!stat) continue;
      const shortName = fullName.split('::').pop() || fullName;
      if (isAnkiDeckExcluded(fullName, shortName, excluded)) continue;
      const sec = Number(stat.sec) || 0;
      const cards = Number(stat.cards) || 0;
      if (sec <= 0 && cards <= 0) continue;

      totalSec += sec;
      totalCards += cards;
      if (dStr >= min30 && dStr <= todayStr) {
        monthSec += sec;
        monthCards += cards;
      }
      if (dStr >= min7 && dStr <= todayStr) {
        weekSec += sec;
        weekCards += cards;
      }
      if (dStr === todayStr) {
        todaySec += sec;
        todayCards += cards;
        const parts = fullName.split('::');
        todayDecks.push({
          name: shortName,
          fullName,
          group: parts.length > 1 ? parts.slice(0, -1).join(' / ') : '',
          sec,
          min: Math.max(1, Math.round(sec / 60)),
          cards
        });
      }
    }
  }

  todayDecks.sort((a, b) => b.sec - a.sec);

  return {
    hasRevlog: Object.keys(reviewByDay).length > 0,
    todayMin: Math.round(todaySec / 60),
    todaySec,
    todayCards,
    todayDecks,
    weekMin: Math.round(weekSec / 60),
    weekCards,
    monthMin: Math.round(monthSec / 60),
    monthCards,
    totalMin: Math.round(totalSec / 60),
    totalCards,
    avgSecPerCard: totalCards > 0 ? Math.round(totalSec / totalCards) : 0,
    paceStats: anki.paceStats || null,
    syncHistory: Array.isArray(anki.syncHistory) ? anki.syncHistory : []
  };
}

export function setManualAnki({ newCards, learnCards, reviewCards, secNew, secLearn, secReview }) {
  const nowTs = Date.now();
  store.state.anki.mode = 'manual';
  if (newCards !== undefined) store.state.anki.manualNew = Math.max(0, Math.round(Number(newCards) || 0));
  if (learnCards !== undefined) store.state.anki.manualLearn = Math.max(0, Math.round(Number(learnCards) || 0));
  if (reviewCards !== undefined) store.state.anki.manualReview = Math.max(0, Math.round(Number(reviewCards) || 0));
  store.state.anki.manualDue = (store.state.anki.manualNew || 0) + (store.state.anki.manualLearn || 0) + (store.state.anki.manualReview || 0);
  if (secNew !== undefined) store.state.anki.secNew = Math.max(5, Math.round(Number(secNew) || 45));
  if (secLearn !== undefined) store.state.anki.secLearn = Math.max(5, Math.round(Number(secLearn) || 30));
  if (secReview !== undefined) store.state.anki.secReview = Math.max(5, Math.round(Number(secReview) || 15));
  store.state.anki.updatedAt = nowTs;
  recordAnkiSyncPoint(getAnkiLoadSummary(), nowTs);
  store.save();
}

// ---------- Proportional Time-Axis Timeline Builder (Auto 04:00 Day-Starts + AnkiDroid Revlog + Daily Bars) ----------

export function buildAnkiTimelineSeries({ range = '7d', nowMs = Date.now() } = {}) {
  const anki = store.state.anki || {};
  const excluded = anki.excludedDecks || [];
  const rawSyncs = (Array.isArray(anki.syncHistory) ? anki.syncHistory : [])
    .filter((p) => p && Number(p.ts) > 0)
    .sort((a, b) => a.ts - b.ts);
  const dailyTimeline = anki.dailyTimeline || {};
  const reviewByDay = anki.reviewByDay || {};

  const todayStudyDay = ankiStudyDateStr(nowMs);

  // Helper: get reviewed card breakdown for any study day (exact dailyTimeline first, else fallback to reviewByDay)
  const getDayReviewInfo = (dStr) => {
    const tl = dailyTimeline[dStr];
    const dayDecks = reviewByDay[dStr];
    let sec = 0, rawCards = 0;
    if (dayDecks && typeof dayDecks === 'object') {
      for (const [fullName, stat] of Object.entries(dayDecks)) {
        if (!stat) continue;
        const shortName = fullName.split('::').pop() || fullName;
        if (isAnkiDeckExcluded(fullName, shortName, excluded)) continue;
        sec += Number(stat.sec) || 0;
        rawCards += Number(stat.cards) || 0;
      }
    }
    if (tl && (Number(tl.tot) || 0) > 0) {
      return {
        b: Number(tl.b) || 0,
        r: Number(tl.r) || 0,
        g: Number(tl.g) || 0,
        tot: Number(tl.tot) || 0,
        revs: Number(tl.revs) || rawCards || Number(tl.tot) || 0,
        minutes: Math.round(sec / 60),
        firstMs: Number(tl.firstMs) || 0,
        lastMs: Number(tl.lastMs) || 0,
        exactSplit: true
      };
    }
    if (rawCards > 0) {
      const approxUnique = Math.max(1, Math.round(rawCards * 0.78));
      return {
        b: 0,
        r: 0,
        g: approxUnique,
        tot: approxUnique,
        revs: rawCards,
        minutes: Math.round(sec / 60),
        firstMs: 0,
        lastMs: 0,
        exactSplit: false
      };
    }
    return { b: 0, r: 0, g: 0, tot: 0, revs: 0, minutes: 0, firstMs: 0, lastMs: 0, exactSplit: false };
  };

  // Deduplicate raw syncs per study day so legacy noisy syncs never clutter the timeline
  const syncsByDay = new Map();
  for (const s of rawSyncs) {
    const dStr = ankiStudyDateStr(s.ts);
    if (!syncsByDay.has(dStr)) syncsByDay.set(dStr, []);
    const arr = syncsByDay.get(dStr);
    const prev = arr[arr.length - 1];
    if (prev && prev.b === s.b && prev.r === s.r && prev.g === s.g) {
      // Keep latest timestamp of identical state
      prev.ts = s.ts;
      continue;
    }
    if (prev && Math.abs(s.ts - prev.ts) < 5 * 60 * 1000) {
      arr[arr.length - 1] = { ...s };
      continue;
    }
    arr.push({ ...s });
  }

  // Determine start day & window bounds based on requested time range
  const rangeDaysMap = { '1d': 1, '7d': 7, '14d': 14, '30d': 30 };
  let startDay;
  if (range === 'all') {
    const candidateDays = [
      ...Array.from(syncsByDay.keys()),
      ...Object.keys(dailyTimeline),
      ...Object.keys(reviewByDay)
    ].filter((d) => d && d <= todayStudyDay).sort();
    const earliest = candidateDays[0] || addDays(todayStudyDay, -13);
    const cap90 = addDays(todayStudyDay, -89);
    startDay = earliest < cap90 ? cap90 : earliest;
  } else {
    const nDays = rangeDaysMap[range] || 7;
    startDay = addDays(todayStudyDay, -(nDays - 1));
  }

  // Enumerate every single study day from startDay through todayStudyDay
  const dayList = [];
  let cursor = startDay;
  let guard = 0;
  while (cursor <= todayStudyDay && guard < 120) {
    dayList.push(cursor);
    cursor = addDays(cursor, 1);
    guard++;
  }

  const windowStartMs = ankiStudyDayStartMs(startDay);
  const todayStartMs = ankiStudyDayStartMs(todayStudyDay);
  const windowEndMs = range === '1d'
    ? Math.max(nowMs + 15 * 60 * 1000, todayStartMs + 6 * 3600 * 1000)
    : ankiStudyDayStartMs(addDays(todayStudyDay, 1)); // Full day columns Mo..today

  // Build residual lookup from all known syncs (so unsynced AnkiDroid days have a realistic base carry-over)
  const knownEndByDay = new Map();
  for (const [dStr, arr] of syncsByDay.entries()) {
    if (arr.length) knownEndByDay.set(dStr, arr[arr.length - 1]);
  }
  const sortedKnownDays = Array.from(knownEndByDay.keys()).sort();

  const findCarryResidual = (dStr) => {
    // Prefer most recent earlier synced day's end state; else nearest next synced day; else zero
    let prevHit = null;
    for (const kd of sortedKnownDays) {
      if (kd < dStr) prevHit = knownEndByDay.get(kd);
      else break;
    }
    if (prevHit) return { b: prevHit.b, r: prevHit.r, g: prevHit.g };
    for (const kd of sortedKnownDays) {
      if (kd > dStr) {
        const nxt = knownEndByDay.get(kd);
        return { b: nxt.b, r: nxt.r, g: nxt.g };
      }
    }
    return { b: 0, r: 0, g: 0 };
  };

  const points = [];
  const dailyBars = [];
  let realCount = 0;
  let reconstructedCount = 0;
  let lastKnownResidual = findCarryResidual(startDay);

  for (const dStr of dayList) {
    const dayStartMs = ankiStudyDayStartMs(dStr);
    const dayEndMs = ankiStudyDayStartMs(addDays(dStr, 1));
    const daySyncs = (syncsByDay.get(dStr) || []).filter((s) => s.ts >= dayStartMs && s.ts <= Math.min(dayEndMs, nowMs + 60000));
    const rev = getDayReviewInfo(dStr);

    dailyBars.push({
      dStr,
      startMs: dayStartMs,
      endMs: dayEndMs,
      cardsDone: rev.tot,
      revs: rev.revs,
      bDone: rev.b,
      rDone: rev.r,
      gDone: rev.g,
      minutes: rev.minutes,
      hasSync: daySyncs.length > 0,
      hasAnkiDroidNoSync: daySyncs.length === 0 && rev.tot > 0
    });

    if (daySyncs.length > 0) {
      const firstSync = daySyncs[0];
      const lastSync = daySyncs[daySyncs.length - 1];

      // Determine whether we need a reconstructed 04:00 Day-Start anchor before the first sync
      const syncHappenedEarlyBeforeReviews =
        (firstSync.ts - dayStartMs) <= 45 * 60 * 1000 ||
        (rev.tot === 0 && (firstSync.ts - dayStartMs) <= 4 * 3600 * 1000);

      if (!syncHappenedEarlyBeforeReviews) {
        // Reconstruct 04:00 Day-Start: remaining at firstSync + unique cards already completed before firstSync!
        let preB = 0, preR = 0, preG = 0;
        if (rev.tot > 0) {
          if (!rev.firstMs || rev.lastMs <= firstSync.ts + 120000) {
            preB = rev.b; preR = rev.r; preG = rev.g;
          } else if (rev.firstMs < firstSync.ts) {
            const span = Math.max(1, rev.lastMs - rev.firstMs);
            const frac = Math.max(0.15, Math.min(1, (firstSync.ts - rev.firstMs) / span));
            preB = Math.round(rev.b * frac);
            preR = Math.round(rev.r * frac);
            preG = Math.round(rev.g * frac);
          }
        }
        const sB = firstSync.b + preB;
        const sR = firstSync.r + preR;
        const sG = firstSync.g + preG;
        const sTot = sB + sR + sG;
        points.push({
          ts: dayStartMs,
          dStr,
          b: sB,
          r: sR,
          g: sG,
          tot: sTot,
          estMin: estimateAnkiMinutes({ newCards: sB, learnCards: sR, reviewCards: sG }),
          reconstructed: true,
          kind: 'day_start',
          note: (preB + preR + preG) > 0
            ? `Tagesanfang 04:00 (rekonstruiert aus Sync + ${preB + preR + preG} erledigten Karten)`
            : 'Tagesanfang 04:00 (aus erstem Sync abgeleitet)'
        });
        reconstructedCount++;
      }

      // Emit real sync points: all distinct points in '1d' view, or clean start+end anchors in multi-day views!
      const chosenSyncs = (range === '1d' || daySyncs.length <= 2)
        ? daySyncs
        : [firstSync, lastSync];

      for (const s of chosenSyncs) {
        points.push({
          ts: s.ts,
          dStr,
          b: s.b,
          r: s.r,
          g: s.g,
          tot: s.tot,
          estMin: s.estMin ?? estimateAnkiMinutes({ newCards: s.b, learnCards: s.r, reviewCards: s.g }),
          reconstructed: false,
          kind: 'sync',
          note: 'Echter Anki-Sync'
        });
        realCount++;
      }

      lastKnownResidual = { b: lastSync.b, r: lastSync.r, g: lastSync.g };
    } else if (rev.tot > 0 || points.length > 0 || dStr === todayStudyDay) {
      // NO laptop sync on this day (e.g. AnkiDroid-only day or quiet day):
      // Emit reconstructed 04:00 Day-Start + post-AnkiDroid drop!
      const res = lastKnownResidual || findCarryResidual(dStr);
      const startB = res.b + rev.b;
      const startR = res.r + rev.r;
      const startG = res.g + rev.g;
      const startTot = startB + startR + startG;

      points.push({
        ts: dayStartMs,
        dStr,
        b: startB,
        r: startR,
        g: startG,
        tot: startTot,
        estMin: estimateAnkiMinutes({ newCards: startB, learnCards: startR, reviewCards: startG }),
        reconstructed: true,
        kind: 'day_start',
        note: rev.tot > 0
          ? `Tagesanfang 04:00 (rekonstruiert · ${rev.tot} Karten via AnkiDroid/Revlog)`
          : 'Tagesanfang 04:00 (kein Sync an diesem Tag)'
      });
      reconstructedCount++;

      if (rev.tot > 0) {
        const dropTs = rev.lastMs > dayStartMs && rev.lastMs <= Math.min(dayEndMs, nowMs)
          ? rev.lastMs
          : Math.min(nowMs, dayStartMs + 16 * 3600 * 1000); // default 20:00 if exact timestamp unavailable
        const endTot = res.b + res.r + res.g;
        points.push({
          ts: dropTs,
          dStr,
          b: res.b,
          r: res.r,
          g: res.g,
          tot: endTot,
          estMin: estimateAnkiMinutes({ newCards: res.b, learnCards: res.r, reviewCards: res.g }),
          reconstructed: true,
          kind: 'ankidroid_drop',
          note: `Nach ${rev.tot} Karten (AnkiDroid/Revlog · ohne Laptop-Sync)`
        });
        reconstructedCount++;
      }
    }
  }

  points.sort((a, b) => a.ts - b.ts);

  // Compute clean day ticks for proportional time-axis gridlines
  const dayTicks = dayList.map((dStr) => ({
    dStr,
    ts: ankiStudyDayStartMs(dStr)
  }));

  return {
    range,
    windowStartMs,
    windowEndMs,
    dayTicks,
    points,
    dailyBars,
    realCount,
    reconstructedCount
  };
}
