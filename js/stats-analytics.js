// Dynamic Statistical Intelligence for StudyFlow Statistik Tab:
// 1. Weekly Anomaly Radar (15+ background comparisons ranked by extremeness, same-weekday pace fair!)
// 2. Weekly Expected Workload, Remaining Burn-Down & Feasibility Check
// 3. Estimate Accuracy Analytics (Geschätzt vs. Echt per subject/task & recent completions)

import {
  store,
  toDateStr,
  addDays,
  getMondayOfWeek,
  parseDateStr,
  timeToMin,
  minToTime,
  fmtMin,
  fmtHours,
  fmtDateShort,
  WEEKDAYS_DE,
  WEEKDAYS_MON
} from './store.js';
import {
  getDayTimeBreakdownForPlan,
  getWeeklyExpectedWorkload,
  estimateChecklistItemMinutes,
  getChecklistForDay
} from './checklist.js';
import { getAnkiLoadSummary, getAnkiReviewAnalytics } from './anki.js';

function avg(arr) {
  return arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function signedPct(cur, base) {
  if (base <= 0) return cur > 0 ? 100 : 0;
  return Math.round(((cur - base) / base) * 100);
}

// ---------- 1. Dynamic Weekly Anomaly Radar (15+ background comparisons) ----------

export function computeWeeklyRadarSignals(todayStr = toDateStr(), nowDate = new Date()) {
  const thisMon = getMondayOfWeek(todayStr);
  const dow = parseDateStr(todayStr).getDay();
  const dayIdx = dow === 0 ? 6 : dow - 1; // 0=Mo .. 6=So
  const elapsedDays = dayIdx + 1;
  const elapsedLabel = dayIdx === 0 ? 'Mo' : `Mo–${WEEKDAYS_MON[dayIdx]}`;

  const st = store.getOverallStats();
  const rec = store.getRecordsAndMilestones(todayStr, st);
  const load7 = store.getLoadSummary7d(todayStr);
  const ankiRev = getAnkiReviewAnalytics(todayStr);
  const mutedSet = new Set(Array.isArray(store.state.ui?.statsMutedSignals) ? store.state.ui.statsMutedSignals : []);

  // Collect historical prior weeks (up to 10 weeks back that actually have any logged data)
  const pastWeeks = [];
  for (let w = 1; w <= 10; w++) {
    const mon = addDays(thisMon, -w * 7);
    let paceLearn = 0, paceAnki = 0, paceProd = 0, paceTotal = 0;
    let fullLearn = 0, fullProd = 0;
    let wakeMins = [];
    let awakeSum = 0, awakeLearnSum = 0;
    let cafSum = 0, cafDays = 0;
    let goalHits = 0;
    let chkTotal = 0, chkDone = 0;

    for (let i = 0; i < 7; i++) {
      const d = addDays(mon, i);
      const b = store.getDayBreakdown(d);
      fullLearn += b.learnTotal;
      fullProd += b.p;
      if (i <= dayIdx) {
        paceLearn += b.learnTotal;
        paceAnki += b.a;
        paceProd += b.p;
        paceTotal += b.total;
        const g = store.getGoalForDay(d);
        if (g > 0 ? b.learnTotal >= g : b.learnTotal > 0) goalHits++;
        const wStr = store.state.w?.[d];
        if (wStr) {
          wakeMins.push(timeToMin(wStr));
          const sp = store.getAwakeSpan(d, nowDate);
          if (sp && sp.elapsedMin >= 60) {
            awakeSum += sp.elapsedMin;
            awakeLearnSum += b.learnTotal;
          }
        }
        const dayCaf = (store.state.cf || []).filter((c) => c.d === d).reduce((s, c) => s + (Number(c.mg) || 0), 0);
        if (dayCaf > 0) { cafSum += dayCaf; cafDays++; }
        const dayChk = getChecklistForDay(d);
        chkTotal += dayChk.length;
        chkDone += dayChk.filter((c) => c.done).length;
      }
    }

    if (fullLearn > 0 || fullProd > 0 || wakeMins.length > 0 || chkTotal > 0) {
      pastWeeks.push({
        mon,
        paceLearn,
        paceAnki,
        paceProd,
        paceTotal,
        fullLearn,
        fullProd,
        avgWakeMin: wakeMins.length ? avg(wakeMins) : null,
        wakeQuotePct: awakeSum > 0 ? (awakeLearnSum / awakeSum) * 100 : null,
        cafSum,
        cafDays,
        goalHitPct: (goalHits / elapsedDays) * 100,
        chkTotal,
        chkDone
      });
    }
  }

  // Compute THIS WEEK (Mo..today) stats identically for apples-to-apples comparison!
  let curPaceLearn = 0, curPaceAnki = 0, curPaceProd = 0, curPaceTotal = 0;
  let curWakeMins = [];
  let curAwakeSum = 0, curAwakeLearnSum = 0;
  let curCafSum = 0;
  let curGoalHits = 0;
  let curChkTotal = 0, curChkDone = 0;
  let curUniFullWeek = 0;

  for (let i = 0; i < 7; i++) {
    const d = addDays(thisMon, i);
    const bdPlan = getDayTimeBreakdownForPlan(d, null, null, nowDate);
    curUniFullWeek += bdPlan.uniTotalMin;
    if (i <= dayIdx) {
      const b = store.getDayBreakdown(d);
      curPaceLearn += b.learnTotal;
      curPaceAnki += b.a;
      curPaceProd += b.p;
      curPaceTotal += b.total;
      const g = store.getGoalForDay(d);
      if (g > 0 ? b.learnTotal >= g : b.learnTotal > 0) curGoalHits++;
      const wStr = store.state.w?.[d];
      if (wStr) {
        curWakeMins.push(timeToMin(wStr));
        const sp = store.getAwakeSpan(d, nowDate);
        if (sp && (d < todayStr || sp.elapsedMin >= 45)) {
          curAwakeSum += sp.elapsedMin;
          curAwakeLearnSum += b.learnTotal;
        }
      }
      curCafSum += (store.state.cf || []).filter((c) => c.d === d).reduce((s, c) => s + (Number(c.mg) || 0), 0);
      const dayChk = getChecklistForDay(d);
      curChkTotal += dayChk.length;
      curChkDone += dayChk.filter((c) => c.done).length;
    }
  }

  const signals = [];
  const pushSignal = (sig) => {
    signals.push({
      ...sig,
      muted: mutedSet.has(sig.id),
      extremeness: Math.round(clamp(sig.extremeness || 0, 0, 100))
    });
  };

  // 1. Learning Pace (Mo..today vs past weeks Mo..same weekday)
  const pastLearnPaces = pastWeeks.filter((w) => w.paceLearn > 0).map((w) => w.paceLearn);
  if (pastLearnPaces.length >= 1) {
    const avgPace = Math.round(avg(pastLearnPaces));
    const deltaMin = curPaceLearn - avgPace;
    const pct = signedPct(curPaceLearn, avgPace);
    const spark = [...pastWeeks.slice(0, 5).reverse().map((w) => ({ lbl: fmtDateShort(w.mon).slice(0, 5), val: w.paceLearn })), { lbl: 'Jetzt', val: curPaceLearn, current: true }];
    const rankHigher = pastLearnPaces.filter((v) => v > curPaceLearn).length + 1;
    const rankNote = rankHigher === 1 && curPaceLearn > 0 ? ' · stärkster Stand bisher!' : '';
    pushSignal({
      id: 'pace_learn',
      category: 'Tempo',
      title: `Lern-Tempo (${elapsedLabel})`,
      headlineValue: `${pct >= 0 ? '+' : ''}${pct} %`,
      comparisonText: `${fmtMin(curPaceLearn)} vs. Ø ${fmtMin(avgPace)} (${elapsedLabel})`,
      insight: deltaMin >= 0
        ? `+${fmtMin(deltaMin)} über deinem normalen Wochen-Tempo${rankNote}`
        : `${fmtMin(Math.abs(deltaMin))} unter deinem typischen Stand bis ${WEEKDAYS_MON[dayIdx]}.`,
      tone: pct >= 15 ? 'kit' : pct <= -20 ? 'prod' : 'learn',
      direction: deltaMin > 5 ? 'up' : deltaMin < -5 ? 'down' : 'neutral',
      extremeness: Math.min(98, Math.abs(pct) * 1.15 + (Math.abs(deltaMin) >= 90 ? 12 : 0)),
      currentRatio: avgPace > 0 ? clamp((curPaceLearn / Math.max(curPaceLearn, avgPace)) * 100, 5, 100) : 50,
      baselineRatio: avgPace > 0 ? clamp((avgPace / Math.max(curPaceLearn, avgPace)) * 100, 5, 100) : 50,
      spark
    });
  }

  // 2. Total Study Time incl. Uni (Mo..today vs past weeks)
  const pastTotalPaces = pastWeeks.filter((w) => w.paceTotal > 0).map((w) => w.paceTotal);
  if (pastTotalPaces.length >= 1 && (curPaceProd > 0 || pastWeeks.some((w) => w.paceProd > 0))) {
    const avgTot = Math.round(avg(pastTotalPaces));
    const pct = signedPct(curPaceTotal, avgTot);
    const diff = curPaceTotal - avgTot;
    pushSignal({
      id: 'pace_total',
      category: 'Tempo',
      title: `Gesamt-Last inkl. Uni (${elapsedLabel})`,
      headlineValue: `${pct >= 0 ? '+' : ''}${pct} %`,
      comparisonText: `${fmtHours(curPaceTotal)} vs. Ø ${fmtHours(avgTot)}`,
      insight: diff >= 0
        ? `+${fmtMin(diff)} mehr Uni + Lernen als sonst bis ${WEEKDAYS_MON[dayIdx]}.`
        : `${fmtMin(Math.abs(diff))} ruhiger als deine normalen Wochen.`,
      tone: pct >= 20 ? 'both' : pct <= -25 ? 'learn' : 'both',
      direction: diff > 10 ? 'up' : diff < -10 ? 'down' : 'neutral',
      extremeness: Math.min(92, Math.abs(pct) * 0.95),
      currentRatio: clamp((curPaceTotal / Math.max(1, curPaceTotal, avgTot)) * 100, 5, 100),
      baselineRatio: clamp((avgTot / Math.max(1, curPaceTotal, avgTot)) * 100, 5, 100)
    });
  }

  // 3. Anki Volume this week vs prior weeks
  const pastAnkiPaces = pastWeeks.filter((w) => w.paceAnki > 0).map((w) => w.paceAnki);
  if (pastAnkiPaces.length >= 1 && (curPaceAnki > 0 || avg(pastAnkiPaces) >= 15)) {
    const avgAnki = Math.round(avg(pastAnkiPaces));
    const pct = signedPct(curPaceAnki, avgAnki);
    const diff = curPaceAnki - avgAnki;
    pushSignal({
      id: 'anki_volume',
      category: 'Anki',
      title: `Anki-Volumen (${elapsedLabel})`,
      headlineValue: `${pct >= 0 ? '+' : ''}${pct} %`,
      comparisonText: `${fmtMin(curPaceAnki)} vs. Ø ${fmtMin(avgAnki)}`,
      insight: diff >= 0
        ? `+${fmtMin(diff)} mehr Anki-Zeit als gewohnt${ankiRev.weekCards > 0 ? ` (${ankiRev.weekCards} Karten in 7T)` : ''}.`
        : `${fmtMin(Math.abs(diff))} weniger Anki als in deinen Vergleichswochen.`,
      tone: 'anki',
      direction: diff > 5 ? 'up' : diff < -5 ? 'down' : 'neutral',
      extremeness: Math.min(90, Math.abs(pct) * 0.9),
      currentRatio: clamp((curPaceAnki / Math.max(1, curPaceAnki, avgAnki)) * 100, 5, 100),
      baselineRatio: clamp((avgAnki / Math.max(1, curPaceAnki, avgAnki)) * 100, 5, 100)
    });
  }

  // 4. Anki Speed (7d vs 30d sec/card)
  if (ankiRev.weekCards >= 25 && ankiRev.totalCards >= 80 && ankiRev.avgSecPerCard > 0) {
    const weekSecPerCard = Math.round((ankiRev.weekMin * 60) / Math.max(1, ankiRev.weekCards));
    const diffSec = weekSecPerCard - ankiRev.avgSecPerCard;
    const pct = signedPct(weekSecPerCard, ankiRev.avgSecPerCard);
    pushSignal({
      id: 'anki_speed',
      category: 'Anki',
      title: 'Anki-Antworttempo (7T vs. 30T)',
      headlineValue: `${diffSec <= 0 ? '' : '+'}${diffSec} s/K.`,
      comparisonText: `7T: ${weekSecPerCard} s/Karte vs. 30T: ${ankiRev.avgSecPerCard} s/Karte`,
      insight: diffSec < -2
        ? `Du beantwortest Karten aktuell ${Math.abs(pct)} % schneller als im 30T-Schnitt.`
        : diffSec > 2
          ? `Karten kosten aktuell ${pct} % mehr Zeit – wahrscheinlich mehr neue oder schwere Karten.`
          : 'Dein Anki-Tempo ist extrem konstant.',
      tone: diffSec <= 0 ? 'kit' : 'anki',
      direction: diffSec < 0 ? 'up' : diffSec > 0 ? 'down' : 'neutral',
      extremeness: Math.min(82, Math.abs(pct) * 1.15),
      currentRatio: clamp((weekSecPerCard / Math.max(1, weekSecPerCard, ankiRev.avgSecPerCard)) * 100, 10, 100),
      baselineRatio: clamp((ankiRev.avgSecPerCard / Math.max(1, weekSecPerCard, ankiRev.avgSecPerCard)) * 100, 10, 100)
    });
  }

  // 5 & 6. Subject Surge & Neglected Subject (this week share vs all-time share)
  const allSubj = store.getSubjectBalance({ days: 0, todayStr });
  const weekSubj = store.getSubjectBalance({ days: elapsedDays, todayStr });
  const allLearnTot = allSubj.reduce((s, x) => s + x.learnMin, 0);
  const weekLearnTot = weekSubj.reduce((s, x) => s + x.learnMin, 0);
  const weekSubjMap = new Map(weekSubj.map((x) => [x.subject, x]));

  if (allLearnTot >= 120 && weekLearnTot >= 25) {
    let bestSurge = null;
    let worstDrop = null;

    for (const s of allSubj) {
      if (s.learnMin <= 0 && !(weekSubjMap.get(s.subject)?.learnMin > 0)) continue;
      const histShare = allLearnTot > 0 ? (s.learnMin / allLearnTot) * 100 : 0;
      const curMin = weekSubjMap.get(s.subject)?.learnMin || 0;
      const curShare = weekLearnTot > 0 ? (curMin / weekLearnTot) * 100 : 0;
      const shareDelta = curShare - histShare;

      if (curMin >= 20 && shareDelta > 8 && (!bestSurge || shareDelta > bestSurge.shareDelta)) {
        bestSurge = { subject: s.subject, curMin, curShare: Math.round(curShare), histShare: Math.round(histShare), shareDelta };
      }
      if (histShare >= 12 && shareDelta < -8 && (!worstDrop || shareDelta < worstDrop.shareDelta)) {
        worstDrop = { subject: s.subject, curMin, curShare: Math.round(curShare), histShare: Math.round(histShare), shareDelta };
      }
    }

    if (bestSurge) {
      pushSignal({
        id: 'subject_surge',
        category: 'Fächer',
        title: `Fach-Fokus: ${bestSurge.subject}`,
        headlineValue: `${bestSurge.curShare} % Anteil`,
        comparisonText: `${fmtMin(bestSurge.curMin)} diese Woche (sonst Ø ${bestSurge.histShare} %)`,
        insight: `${bestSurge.subject} liegt +${Math.round(bestSurge.shareDelta)} Prozentpunkte über deinem sonstigen Anteil.`,
        tone: 'purple',
        direction: 'up',
        extremeness: Math.min(94, Math.abs(bestSurge.shareDelta) * 2.1),
        currentRatio: clamp(bestSurge.curShare, 5, 100),
        baselineRatio: clamp(bestSurge.histShare, 5, 100)
      });
    }

    if (worstDrop) {
      pushSignal({
        id: 'subject_drop',
        category: 'Fächer',
        title: `Unterrepräsentiert: ${worstDrop.subject}`,
        headlineValue: worstDrop.curMin === 0 ? '0 min' : `${worstDrop.curShare} %`,
        comparisonText: `${fmtMin(worstDrop.curMin)} diese Woche (sonst Ø ${worstDrop.histShare} %)`,
        insight: `${worstDrop.subject} liegt ${Math.round(worstDrop.shareDelta)} Prozentpunkte unter deinem Schnitt.`,
        tone: 'prod',
        direction: 'down',
        extremeness: Math.min(88, Math.abs(worstDrop.shareDelta) * 1.9 + (worstDrop.curMin === 0 ? 10 : 0)),
        currentRatio: clamp(worstDrop.curShare, 3, 100),
        baselineRatio: clamp(worstDrop.histShare, 5, 100)
      });
    }
  }

  // 7. Wake-up Time Shift
  const pastWakeAvgs = pastWeeks.filter((w) => w.avgWakeMin !== null).map((w) => w.avgWakeMin);
  if (curWakeMins.length >= 1 && pastWakeAvgs.length >= 1) {
    const curAvgWake = avg(curWakeMins);
    const baseAvgWake = avg(pastWakeAvgs);
    const diffMin = Math.round(curAvgWake - baseAvgWake); // negative = earlier!
    pushSignal({
      id: 'wake_shift',
      category: 'Rhythmus',
      title: 'Aufwach-Rhythmus diese Woche',
      headlineValue: diffMin === 0 ? '±0 min' : `${diffMin < 0 ? Math.abs(diffMin) + 'm früher' : diffMin + 'm später'}`,
      comparisonText: `Ø ${minToTime(curAvgWake)} vs. sonst Ø ${minToTime(baseAvgWake)}`,
      insight: diffMin <= -15
        ? `Du startest im Schnitt ${Math.abs(diffMin)} min früher in den Tag als in früheren Wochen.`
        : diffMin >= 15
          ? `Dein Tagesstart liegt im Schnitt ${diffMin} min später als gewohnt.`
          : 'Sehr stabiler Aufwach-Rhythmus im Vergleich zu den Vorwochen.',
      tone: diffMin <= -10 ? 'kit' : diffMin >= 25 ? 'gold' : 'learn',
      direction: diffMin < -5 ? 'up' : diffMin > 5 ? 'down' : 'neutral',
      extremeness: Math.min(90, Math.abs(diffMin) * 1.15),
      currentRatio: clamp(((curAvgWake - 360) / 420) * 100, 8, 100),
      baselineRatio: clamp(((baseAvgWake - 360) / 420) * 100, 8, 100)
    });
  }

  // 8. Wake-Time Learning Quote this week vs all-time
  if (curAwakeSum >= 120 && st.wakeStats.wakeTotalMin >= 300) {
    const curQuote = (curAwakeLearnSum / curAwakeSum) * 100;
    const baseQuote = st.wakeStats.learnQuote;
    const deltaPP = curQuote - baseQuote;
    const relPct = signedPct(curQuote, baseQuote);
    pushSignal({
      id: 'wake_quote',
      category: 'Fokus',
      title: 'Wachzeit-Lernquote diese Woche',
      headlineValue: `${curQuote.toFixed(1)} %`,
      comparisonText: `vs. Allzeit-Schnitt ${baseQuote.toFixed(1)} % (${deltaPP >= 0 ? '+' : ''}${deltaPP.toFixed(1)} Pp.)`,
      insight: deltaPP >= 1.5
        ? `Du nutzt deine wache Zeit diese Woche spürbar effizienter (+${relPct} %).`
        : deltaPP <= -1.5
          ? `Dein Lern-Anteil an der Wachzeit liegt aktuell unter deinem Normalwert.`
          : 'Deine Wachzeit-Quote liegt genau auf deinem Langzeit-Schnitt.',
      tone: deltaPP >= 1 ? 'kit' : deltaPP <= -2 ? 'prod' : 'learn',
      direction: deltaPP > 0.5 ? 'up' : deltaPP < -0.5 ? 'down' : 'neutral',
      extremeness: Math.min(92, Math.abs(relPct) * 1.1),
      currentRatio: clamp(curQuote * 2.5, 5, 100),
      baselineRatio: clamp(baseQuote * 2.5, 5, 100)
    });
  }

  // 9. Uni Lecture Hardness (This Full Week vs Past 4 Weeks)
  if (store.state.icsRaw) {
    const pastUniWeeks = [];
    for (let w = 1; w <= 5; w++) {
      const mon = addDays(thisMon, -w * 7);
      let u = 0;
      for (let i = 0; i < 7; i++) u += getDayTimeBreakdownForPlan(addDays(mon, i), null, null, nowDate).uniTotalMin;
      if (u > 0) pastUniWeeks.push(u);
    }
    if (pastUniWeeks.length >= 1) {
      const avgUni = Math.round(avg(pastUniWeeks));
      const diffUni = curUniFullWeek - avgUni;
      const pct = signedPct(curUniFullWeek, avgUni);
      pushSignal({
        id: 'uni_load',
        category: 'Uni',
        title: 'Uni-Terminlast diese Woche',
        headlineValue: `${fmtHours(curUniFullWeek)}`,
        comparisonText: `${diffUni >= 0 ? '+' : ''}${fmtMin(diffUni)} vs. Ø ${fmtHours(avgUni)}/Woche`,
        insight: diffUni >= 60
          ? `Ungewöhnlich volle Uni-Woche (+${pct} % mehr Präsenz/Workshops) — Lernzeit realistisch einteilen.`
          : diffUni <= -60
            ? `Deutlich mehr Luft im Stundenplan (${pct} % weniger Uni-Zeit als sonst).`
            : 'Normale Vorlesungs- und Übungswoche.',
        tone: diffUni >= 60 ? 'prod' : diffUni <= -60 ? 'kit' : 'learn',
        direction: diffUni > 30 ? 'up' : diffUni < -30 ? 'down' : 'neutral',
        extremeness: Math.min(86, Math.abs(pct) * 1.4),
        currentRatio: clamp((curUniFullWeek / Math.max(1, curUniFullWeek, avgUni)) * 100, 5, 100),
        baselineRatio: clamp((avgUni / Math.max(1, curUniFullWeek, avgUni)) * 100, 5, 100)
      });
    }
  }

  // 10. Caffeine Delta this week vs prior weeks
  const pastCafPaces = pastWeeks.filter((w) => w.cafSum > 0).map((w) => w.cafSum);
  if ((store.state.cf || []).length >= 3 && pastCafPaces.length >= 1) {
    const avgCaf = Math.round(avg(pastCafPaces));
    const diffMg = curCafSum - avgCaf;
    const pct = signedPct(curCafSum, avgCaf);
    pushSignal({
      id: 'caffeine_delta',
      category: 'Rhythmus',
      title: `Koffein diese Woche (${elapsedLabel})`,
      headlineValue: `${pct >= 0 ? '+' : ''}${pct} %`,
      comparisonText: `${curCafSum} mg vs. Ø ${avgCaf} mg (${elapsedLabel})`,
      insight: diffMg >= 120
        ? `+${diffMg} mg mehr Koffein als in deinen Vergleichswochen — Schlafqualität im Blick behalten.`
        : diffMg <= -120
          ? `${Math.abs(diffMg)} mg weniger Koffein als sonst.`
          : 'Koffein-Menge im üblichen Rahmen.',
      tone: diffMg >= 150 ? 'gold' : 'learn',
      direction: diffMg > 50 ? 'up' : diffMg < -50 ? 'down' : 'neutral',
      extremeness: Math.min(80, Math.abs(pct) * 0.75),
      currentRatio: clamp((curCafSum / Math.max(1, curCafSum, avgCaf)) * 100, 4, 100),
      baselineRatio: clamp((avgCaf / Math.max(1, curCafSum, avgCaf)) * 100, 4, 100)
    });
  }

  // 11. Deep-Work Session Depth (avg blockMin this week vs historical)
  const weekBlocks = [];
  const pastBlocks = [];
  for (const x of (store.state.e || [])) {
    if (x.k !== 'l') continue;
    const b = Number(x.blockMin || (store.state.mode === 'sum' ? x.m : 0) || 0);
    if (b < 10 || b > 360) continue;
    if (x.d >= thisMon && x.d <= todayStr) weekBlocks.push(b);
    else if (x.d < thisMon) pastBlocks.push(b);
  }
  if (weekBlocks.length >= 2 && pastBlocks.length >= 4) {
    const curAvgBlk = Math.round(avg(weekBlocks));
    const baseAvgBlk = Math.round(avg(pastBlocks));
    const pct = signedPct(curAvgBlk, baseAvgBlk);
    const diff = curAvgBlk - baseAvgBlk;
    pushSignal({
      id: 'session_depth',
      category: 'Fokus',
      title: 'Deep-Work Blocklänge',
      headlineValue: `Ø ${curAvgBlk} min`,
      comparisonText: `vs. sonst Ø ${baseAvgBlk} min (${pct >= 0 ? '+' : ''}${pct} %)`,
      insight: diff >= 8
        ? `Deine Lernblöcke sind diese Woche im Schnitt +${diff} min länger (tiefere Fokus-Phasen).`
        : diff <= -8
          ? `Kürzere Blöcke als sonst (${diff} min) – viele kleine Häppchen.`
          : 'Konstante Blocklänge pro Lernsession.',
      tone: diff >= 8 ? 'kit' : 'learn',
      direction: diff > 5 ? 'up' : diff < -5 ? 'down' : 'neutral',
      extremeness: Math.min(82, Math.abs(pct) * 1.1),
      currentRatio: clamp((curAvgBlk / Math.max(1, curAvgBlk, baseAvgBlk)) * 100, 10, 100),
      baselineRatio: clamp((baseAvgBlk / Math.max(1, curAvgBlk, baseAvgBlk)) * 100, 10, 100)
    });
  }

  // 12. Goal Hit Rate this week vs all-time
  if (st.activeLearnDays >= 5) {
    const curGoalPct = Math.round((curGoalHits / elapsedDays) * 100);
    const baseGoalPct = Math.round(st.goalRate);
    const diffPP = curGoalPct - baseGoalPct;
    pushSignal({
      id: 'goal_hit_rate',
      category: 'Tempo',
      title: 'Tagesziel-Quote diese Woche',
      headlineValue: `${curGoalHits}/${elapsedDays} Tage`,
      comparisonText: `${curGoalPct} % vs. Allzeit ${baseGoalPct} %`,
      insight: diffPP >= 15
        ? `Starke Konstanz: +${diffPP} Prozentpunkte über deiner Allzeit-Zielquote.`
        : diffPP <= -15
          ? `Aktuell unter deiner üblichen Konstanz (${diffPP} Pp.).`
          : 'Genau im Takt deiner Langzeit-Zielquote.',
      tone: curGoalPct >= 75 ? 'kit' : curGoalPct < 45 ? 'prod' : 'learn',
      direction: diffPP > 5 ? 'up' : diffPP < -5 ? 'down' : 'neutral',
      extremeness: Math.min(84, Math.abs(diffPP) * 1.15),
      currentRatio: clamp(curGoalPct, 4, 100),
      baselineRatio: clamp(baseGoalPct, 4, 100)
    });
  }

  // 13. Checklist Execution Rate this week vs prior weeks
  const pastChkRates = pastWeeks.filter((w) => w.chkTotal >= 2).map((w) => (w.chkDone / w.chkTotal) * 100);
  if (curChkTotal >= 2) {
    const curRate = Math.round((curChkDone / curChkTotal) * 100);
    const baseRate = pastChkRates.length ? Math.round(avg(pastChkRates)) : 70;
    const diffPP = curRate - baseRate;
    pushSignal({
      id: 'checklist_rate',
      category: 'Fokus',
      title: 'Checklisten-Quote bis heute',
      headlineValue: `${curRate} %`,
      comparisonText: `${curChkDone}/${curChkTotal} erledigt (sonst Ø ${baseRate} %)`,
      insight: curRate >= baseRate + 10
        ? `Du hakst deine geplanten Punkte konsequenter ab als sonst (+${diffPP} Pp.).`
        : curRate <= baseRate - 15
          ? `Mehr offene Punkte liegen geblieben als gewohnt (${diffPP} Pp.).`
          : 'Abhak-Quote liegt genau auf deinem Schnitt.',
      tone: curRate >= 75 ? 'kit' : curRate < 50 ? 'prod' : 'learn',
      direction: diffPP > 5 ? 'up' : diffPP < -5 ? 'down' : 'neutral',
      extremeness: Math.min(78, Math.abs(diffPP) * 1.1),
      currentRatio: clamp(curRate, 4, 100),
      baselineRatio: clamp(baseRate, 4, 100)
    });
  }

  // 14. Pulled-Forward Momentum this week
  const weekPulled = (store.state.checklist || []).filter(
    (c) => c.d >= thisMon && c.d <= todayStr && c.pulledFromDate && c.pulledFromDate > c.d
  );
  if (weekPulled.length > 0) {
    const cal = store.getCalibratedTaskCatalog();
    const pulledMin = weekPulled.reduce((s, c) => s + (c.loggedMin > 0 ? c.loggedMin : estimateChecklistItemMinutes(c, cal)), 0);
    pushSignal({
      id: 'pulled_forward',
      category: 'Moment',
      title: 'Vorgearbeitet diese Woche',
      headlineValue: `+${fmtMin(pulledMin)}`,
      comparisonText: `${weekPulled.length} ${weekPulled.length === 1 ? 'Aufgabe' : 'Aufgaben'} vorgezogen`,
      insight: 'Du hast dir aktiv Luft für die kommenden Tage verschafft.',
      tone: 'kit',
      direction: 'up',
      extremeness: Math.min(86, 42 + pulledMin / 4),
      currentRatio: 100,
      baselineRatio: 30
    });
  }

  // 15. Record / Milestone Proximity (live moment!)
  if (rec.bestWeek.min > 0 && curPaceLearn > 0) {
    const pctOfBest = Math.round((curPaceLearn / rec.bestWeek.min) * 100);
    if (rec.isCurrentBestWeek) {
      pushSignal({
        id: 'record_proximity',
        category: 'Moment',
        title: 'Neuer Wochenrekord!',
        headlineValue: `${fmtHours(curPaceLearn)}`,
        comparisonText: `Beste Woche bisher (${fmtMin(curPaceLearn)})`,
        insight: 'Du bist aktuell auf deiner absolut stärksten Lernwoche überhaupt.',
        tone: 'gold',
        direction: 'up',
        extremeness: 95,
        currentRatio: 100,
        baselineRatio: 85
      });
    } else if (pctOfBest >= 70) {
      pushSignal({
        id: 'record_proximity',
        category: 'Moment',
        title: 'Wochenrekord in Reichweite',
        headlineValue: `noch ${fmtMin(rec.toBeatWeekMin)}`,
        comparisonText: `${pctOfBest} % deines Rekords (${fmtMin(rec.bestWeek.min)})`,
        insight: `Nur noch ${fmtMin(rec.toBeatWeekMin)} bis zu deiner stärksten Woche überhaupt.`,
        tone: 'gold',
        direction: 'up',
        extremeness: Math.min(89, pctOfBest),
        currentRatio: clamp(pctOfBest, 10, 100),
        baselineRatio: 100
      });
    }
  }

  // 16. 7-Day Load / Fatigue or Streak Moment
  if (load7.total7Hours >= 24 || load7.consecutiveDays >= 5 || st.streaks.current >= 4) {
    const isHigh = load7.level === 'hoch';
    pushSignal({
      id: 'fatigue_load7',
      category: 'Moment',
      title: isHigh ? 'Hohe 7-Tage-Belastung' : `Aktive Serie & 7T-Takt`,
      headlineValue: isHigh ? `${load7.total7Hours.toFixed(1)} h / 7T` : `${st.streaks.current} Tage Serie`,
      comparisonText: `${load7.total7Hours.toFixed(1)} h (Uni+Lernen) · ${load7.consecutiveDays} T am Stück`,
      insight: isHigh
        ? load7.hint
        : `Stabiler Flow (${load7.label}) – Serie bei ${st.streaks.current} Tagen (Rekord: ${st.streaks.longest} T).`,
      tone: isHigh ? 'danger' : 'kit',
      direction: isHigh ? 'down' : 'up',
      extremeness: isHigh ? 91 : Math.min(72, 35 + st.streaks.current * 4),
      currentRatio: clamp((load7.total7Hours / 40) * 100, 10, 100),
      baselineRatio: 65
    });
  }

  // 17. Today's Weekday Historical Edge (interesting right now!)
  const wdVal = st.weekdayAvgs?.[dayIdx] || 0;
  const allWdNonZero = (st.weekdayAvgs || []).filter((v) => v > 0);
  if (wdVal > 0 && allWdNonZero.length >= 4) {
    const overallWdAvg = avg(allWdNonZero);
    const wdDeltaPct = signedPct(wdVal, overallWdAvg);
    const wdName = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'][dayIdx];
    pushSignal({
      id: 'today_weekday_edge',
      category: 'Moment',
      title: `Heute ist ${wdName}`,
      headlineValue: `${wdDeltaPct >= 0 ? '+' : ''}${wdDeltaPct} %`,
      comparisonText: `Dein ${wdName}-Schnitt: ${fmtMin(wdVal)} (Wochenschnitt ${fmtMin(overallWdAvg)})`,
      insight: wdDeltaPct >= 12
        ? `${wdName} gehört historisch zu deinen stärksten Lerntagen.`
        : wdDeltaPct <= -12
          ? `${wdName} ist bei dir statistisch eher ein ruhigerer Tag — realistische Erwartungen setzen.`
          : `${wdName} liegt exakt im Mittel deiner Woche.`,
      tone: wdDeltaPct >= 10 ? 'learn' : 'purple',
      direction: wdDeltaPct > 5 ? 'up' : wdDeltaPct < -5 ? 'down' : 'neutral',
      extremeness: Math.min(74, Math.abs(wdDeltaPct) * 0.95),
      currentRatio: clamp((wdVal / Math.max(1, wdVal, overallWdAvg)) * 100, 10, 100),
      baselineRatio: clamp((overallWdAvg / Math.max(1, wdVal, overallWdAvg)) * 100, 10, 100)
    });
  }

  // Sort ALL comparisons by extremeness descending
  signals.sort((a, b) => b.extremeness - a.extremeness);
  const visible = signals.filter((s) => !s.muted);
  const topSignals = visible.slice(0, 4);
  const mutedSignals = signals.filter((s) => s.muted);

  return {
    elapsedLabel,
    pastWeeksCount: pastWeeks.length,
    allSignals: signals,
    visibleSignals: visible,
    topSignals,
    mutedSignals
  };
}

// ---------- 2. Weekly Expected Workload, Theoretical Burn-Down & Feasibility ----------

export function computeWeeklyRemainingWorkload({ weekOffset = 0, basisOverride = null, includeAnki = null, nowDate = new Date() } = {}) {
  const todayStr = toDateStr(nowDate);
  const monday = addDays(getMondayOfWeek(todayStr), weekOffset * 7);
  const sunday = addDays(monday, 6);
  const basis = basisOverride || store.getEstBasis();
  const withAnki = includeAnki !== null ? Boolean(includeAnki) : Boolean(store.state.ui?.burndownIncludeAnki);
  const cal = store.getCalibratedTaskCatalog(basis);
  const workload = getWeeklyExpectedWorkload(monday, { catalog: cal, estBasis: basis });
  const anki = getAnkiLoadSummary();
  const minDailyAnki = Math.max(10, Number(store.state.anki?.minDailyAnkiMin) || 30);
  const ankiSyncedToday = Boolean(anki.lastSyncAt && toDateStr(new Date(anki.lastSyncAt)) === todayStr);
  const ankiDoneToday = store.isAnkiDoneDay(todayStr, anki.totalDue, { syncedToday: ankiSyncedToday });
  const sundayFree = store.state.planningPrefs?.sundayFree !== false;
  const patterns = store.getPersonalPatterns(todayStr);
  const st = store.getOverallStats();

  // Pure theoretical (estimated) task hours per day:
  // Checking off a task moves its FULL estimated duration from "open" to "done" on its completion day
  // without shrinking the weekly start mountain or depending on real logged stopwatch minutes!
  const doneEstByDay = {};
  const openEstByDay = {};
  const doneCountByDay = {};
  const openCountByDay = {};
  const hasAnkiChkByDay = {};
  const isCurrentWeek = todayStr >= monday && todayStr <= sunday;

  for (const it of (store.state.checklist || [])) {
    if (!it || it.kind === 'p') continue;
    if (!withAnki && it.kind === 'a') continue;

    const inWeekByPlan = Boolean(it.d && it.d >= monday && it.d <= sunday);
    const hasDoneDateInWeek = Boolean(it.done && it.doneDate && it.doneDate >= monday && it.doneDate <= sunday);
    if (!inWeekByPlan && !hasDoneDateInWeek) continue;

    if (it.kind === 'a' && inWeekByPlan) {
      hasAnkiChkByDay[it.d] = true;
    }

    const fullEst = estimateChecklistItemMinutes(it, cal, basis);
    if (it.done) {
      let creditDay = hasDoneDateInWeek ? it.doneDate : it.d;
      if (isCurrentWeek && creditDay > todayStr) creditDay = todayStr;
      if (creditDay < monday) creditDay = monday;
      if (creditDay > sunday) creditDay = sunday;
      doneEstByDay[creditDay] = (doneEstByDay[creditDay] || 0) + fullEst;
      doneCountByDay[creditDay] = (doneCountByDay[creditDay] || 0) + 1;
    } else if (inWeekByPlan) {
      openEstByDay[it.d] = (openEstByDay[it.d] || 0) + fullEst;
      openCountByDay[it.d] = (openCountByDay[it.d] || 0) + 1;
    }
  }

  const days = [];
  let totalDoneMin = 0;
  let totalRealLoggedMin = 0;
  let totalScheduledOpenMin = 0;
  let totalAnkiRemainingMin = 0;
  let totalAnkiDoneMin = 0;
  let totalDoneTaskCount = 0;
  let totalOpenTaskCount = 0;
  let totalUniWeekMin = 0;
  let remainingCapacityMin = 0;
  let remainingWorkDays = 0;

  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i);
    const wd = WEEKDAYS_MON[i];
    const bdPlan = getDayTimeBreakdownForPlan(d, cal, basis, nowDate);
    const actualDay = store.getDayBreakdown(d);
    const isPast = d < todayStr;
    const isToday = d === todayStr;
    const isFuture = d > todayStr;

    const realLoggedDayMin = (isPast || isToday)
      ? (withAnki ? actualDay.learnTotal : actualDay.l)
      : 0;

    // Optional theoretical Anki buffer per day (fixed minDailyAnki, only when toggle is ON & not already a checklist item)
    let ankiDoneMin = 0;
    let ankiRemMin = 0;
    if (withAnki && !hasAnkiChkByDay[d]) {
      if (isPast) {
        if (store.isAnkiDoneDay(d) || actualDay.a >= 5) ankiDoneMin = minDailyAnki;
      } else if (isToday) {
        if (ankiDoneToday) ankiDoneMin = minDailyAnki;
        else ankiRemMin = minDailyAnki;
      } else if (isFuture) {
        ankiRemMin = minDailyAnki;
      }
    }

    const doneTaskMin = doneEstByDay[d] || 0;
    const doneMin = doneTaskMin + ankiDoneMin;
    const scheduledOpenMin = openEstByDay[d] || 0;
    const doneTasks = doneCountByDay[d] || 0;
    const openTasks = openCountByDay[d] || 0;

    // Historical daily learning capacity for remaining days (today + future)
    const liveCount = bdPlan.lectures.filter((l) => !l.cancelled && l.mode === 'live' && l.override !== 'skipped').length;
    const isRest = store.isRestDay(d);
    let estDayCapacity = 0;
    if (isToday || isFuture) {
      if (isRest && !isToday) {
        estDayCapacity = withAnki
          ? Math.max(minDailyAnki, Number(store.state.planningPrefs?.restDayMinMinutes ?? 30))
          : Math.max(0, Number(store.state.planningPrefs?.restDayMinMinutes ?? 30) - minDailyAnki);
      } else {
        const cap = patterns.capacityByUniLoad;
        const baseCap = liveCount === 0
          ? (cap.freeDaysAvgMin || st.avgActive || store.state.goal || 150)
          : liveCount <= 2
            ? (cap.mediumUniAvgMin || st.avgActive || store.state.goal || 120)
            : (cap.heavyUniAvgMin || Math.round((st.avgActive || 120) * 0.7));
        const adjCap = withAnki ? baseCap : Math.max(30, baseCap - minDailyAnki);
        estDayCapacity = isToday ? Math.max(0, Math.round(adjCap - realLoggedDayMin)) : Math.round(adjCap);
        if (!isRest || isToday) remainingWorkDays++;
      }
      remainingCapacityMin += estDayCapacity;
    }

    totalDoneMin += doneMin;
    totalRealLoggedMin += realLoggedDayMin;
    totalScheduledOpenMin += scheduledOpenMin;
    totalAnkiRemainingMin += ankiRemMin;
    totalAnkiDoneMin += ankiDoneMin;
    totalDoneTaskCount += doneTasks;
    totalOpenTaskCount += openTasks;
    totalUniWeekMin += bdPlan.uniTotalMin;

    days.push({
      d,
      wd,
      isPast,
      isToday,
      isFuture,
      isRest,
      doneMin,
      doneTaskMin,
      ankiDoneMin,
      realLoggedDayMin,
      doneTasks,
      openTasks,
      scheduledOpenMin,
      ankiRemMin,
      uniMin: bdPlan.uniTotalMin,
      liveCount,
      estDayCapacity
    });
  }

  // Unscheduled open items from Wochen-Pensum (timetable rules + backlog not yet placed on a day)
  const openPensumItems = (workload.openItems || []).filter((x) => withAnki || x.kind !== 'a');
  const unscheduledPensumMin = openPensumItems.reduce((s, x) => s + (Number(x.estMin) || 0), 0);
  const totalRemainingMin = totalScheduledOpenMin + unscheduledPensumMin + totalAnkiRemainingMin;
  const totalExpectedMin = totalDoneMin + totalRemainingMin;
  const completionPct = totalExpectedMin > 0 ? Math.min(100, Math.round((totalDoneMin / totalExpectedMin) * 100)) : 100;

  // Build 7-day theoretical Burn-Down trajectory (remaining weekly Soll-Stunden after each day Mo..So)
  const activeBurnDays = sundayFree ? 6 : 7;
  const futureCount = Math.max(1, days.filter((x) => x.isToday || (x.isFuture && (!sundayFree || x.wd !== 'So'))).length);
  const unschedPerRemDay = unscheduledPensumMin / futureCount;

  let runningRem = totalExpectedMin;
  const burndown = days.map((day, idx) => {
    const idealRem = idx >= activeBurnDays - 1
      ? 0
      : Math.max(0, Math.round(totalExpectedMin * (1 - (idx + 1) / activeBurnDays)));

    if (day.isPast || day.isToday) {
      runningRem = Math.max(0, runningRem - day.doneMin);
      return {
        ...day,
        idealRem,
        actualRem: Math.round(runningRem),
        projectedRem: day.isToday ? Math.round(runningRem) : null
      };
    }

    const plannedDrain = day.scheduledOpenMin + day.ankiRemMin + (!sundayFree || day.wd !== 'So' ? unschedPerRemDay : 0);
    runningRem = Math.max(0, runningRem - plannedDrain);
    return {
      ...day,
      idealRem,
      actualRem: null,
      projectedRem: Math.round(runningRem)
    };
  });

  // Feasibility assessment for remaining days of the week
  const activeRemDays = Math.max(1, remainingWorkDays);
  const neededPerDayMin = Math.round(totalRemainingMin / activeRemDays);
  let feasibility = { status: 'done', label: 'Wochen-Pensum geschafft', detail: 'Keine offenen Lernblöcke mehr für diese Woche.' };
  if (totalRemainingMin > 0) {
    if (remainingCapacityMin <= 0) {
      feasibility = {
        status: 'tight',
        label: `Noch ~${fmtHours(totalRemainingMin)} offen`,
        detail: `Für den Rest der Woche liegen noch ~${fmtMin(totalRemainingMin)} an.`
      };
    } else {
      const ratio = totalRemainingMin / remainingCapacityMin;
      if (ratio <= 0.88) {
        feasibility = {
          status: 'comfortable',
          label: 'Gut machbar',
          detail: `~${fmtMin(neededPerDayMin)}/Tag nötig · deine historische Kapazität für diese Resttage liegt bei ~${fmtHours(remainingCapacityMin)}.`
        };
      } else if (ratio <= 1.18) {
        feasibility = {
          status: 'tight',
          label: 'Straff, aber machbar',
          detail: `~${fmtMin(neededPerDayMin)}/Tag nötig · liegt nahe an deiner üblichen Restwochen-Kapazität (~${fmtHours(remainingCapacityMin)}).`
        };
      } else {
        feasibility = {
          status: 'overloaded',
          label: 'Restwoche sehr voll',
          detail: `~${fmtHours(totalRemainingMin)} offen vs. ~${fmtHours(remainingCapacityMin)} übliche Kapazität — ggf. 1–2 Punkte priorisieren oder schieben.`
        };
      }
    }
  }

  return {
    monday,
    sunday,
    basis,
    includeAnki: withAnki,
    days: burndown,
    totalExpectedMin,
    totalDoneMin,
    totalRealLoggedMin,
    totalDoneTaskCount,
    totalOpenTaskCount,
    totalScheduledOpenMin,
    unscheduledPensumMin,
    unscheduledCount: openPensumItems.length,
    totalAnkiRemainingMin,
    totalAnkiDoneMin,
    totalRemainingMin,
    totalUniWeekMin,
    completionPct,
    neededPerDayMin,
    remainingWorkDays: activeRemDays,
    remainingCapacityMin,
    feasibility
  };
}

// ---------- 3. Estimate Accuracy Analytics (Geschätzt vs. Echt) ----------

export function computeEstimateAccuracyAnalytics() {
  const cal = store.getCalibratedTaskCatalog('custom');
  const calById = new Map(cal.map((c) => [c.id, c]));
  const actLabels = { video: 'Video', review: 'Nacharbeit', homework: 'HA', exam: 'Üben/Klausur', anki: 'Anki' };

  const pairs = [];
  const seenSignatures = new Set();

  // Source A: Completed checklist items that have real loggedMin > 0
  for (const it of (store.state.checklist || [])) {
    if (!it || !it.done) continue;
    const actualMin = Math.round(Number(it.loggedMin) || 0);
    if (actualMin < 5 || actualMin > 480) continue;

    const cat = it.catalogId ? calById.get(it.catalogId) : store.matchCatalogItemForText(it.title || '', '', it.moduleId || '');
    const estMin = Number(it.estMin) > 0 ? Math.round(Number(it.estMin)) : (cat ? cat.customMin : 0);
    if (estMin < 5) continue;

    const mod = it.moduleId ? store.state.modules?.[it.moduleId] : null;
    const groupKey = cat ? `cat:${cat.id}` : (mod ? `mod:${mod.id}` : `txt:${(it.title || '').slice(0, 24).toLowerCase()}`);
    const groupLabel = cat ? `${cat.subject}: ${cat.title.replace(/^[^:]+:\s*/, '').slice(0, 28)}` : (mod ? mod.shortName : (it.title || 'Aufgabe').slice(0, 30));

    seenSignatures.add(`${it.d}|${actualMin}|${(it.title || '').toLowerCase().slice(0, 18)}`);
    pairs.push({
      d: it.d || '',
      title: it.title || groupLabel,
      subject: cat?.subject || mod?.shortName || 'Allgemein',
      groupKey,
      groupLabel,
      estMin,
      actualMin,
      diffMin: actualMin - estMin,
      diffPct: Math.round(((actualMin - estMin) / estMin) * 100),
      source: 'checklist'
    });
  }

  // Source B: Completed focus entries matched to catalog item or module rule (excluding partial chunks)
  for (const x of (store.state.e || [])) {
    if (!x || x.k !== 'l' || x.partial) continue;
    const actualMin = Math.round(Number(x.taskTotalMin || x.blockMin || (store.state.mode === 'sum' ? x.m : 0) || 0));
    if (actualMin < 10 || actualMin > 420) continue;

    const sig = `${x.d}|${actualMin}|${(x.note || '').toLowerCase().slice(0, 18)}`;
    if (seenSignatures.has(sig)) continue;

    let cat = x.catalogId ? calById.get(x.catalogId) : null;
    if (!cat && (x.note || x.mod || x.act)) {
      const m = store.matchCatalogItemForText(x.note || '', x.act || '', x.mod || '');
      if (m) cat = calById.get(m.id) || null;
    }

    const mod = x.mod ? store.state.modules?.[x.mod] : null;
    let estMin = 0;
    let groupKey = '';
    let groupLabel = '';
    let subject = 'Allgemein';

    if (cat) {
      estMin = cat.customMin;
      groupKey = `cat:${cat.id}`;
      groupLabel = `${cat.subject}: ${cat.title.replace(/^[^:]+:\s*/, '').slice(0, 26)}`;
      subject = cat.subject || 'Allgemein';
    } else if (mod) {
      const act = x.act || (mod.attendance === 'video' ? 'video' : 'review');
      estMin = act === 'video' ? (mod.videoStudyMinutes || 110) : (mod.liveReviewMinutes || 75);
      groupKey = `mod:${mod.id}:${act}`;
      groupLabel = `${mod.shortName}${actLabels[act] ? ` · ${actLabels[act]}` : ''}`;
      subject = mod.shortName;
    }

    if (estMin < 10) continue;

    pairs.push({
      d: x.d || '',
      title: x.note || groupLabel,
      subject,
      groupKey,
      groupLabel,
      estMin,
      actualMin,
      diffMin: actualMin - estMin,
      diffPct: Math.round(((actualMin - estMin) / estMin) * 100),
      source: 'entry'
    });
  }

  pairs.sort((a, b) => (b.d || '').localeCompare(a.d || ''));

  if (!pairs.length) {
    return {
      ready: false,
      pairCount: 0,
      accuracyScorePct: 0,
      avgBiasPct: 0,
      avgBiasMin: 0,
      exactCount: 0,
      underEstCount: 0,
      overEstCount: 0,
      byGroup: [],
      recentPairs: []
    };
  }

  const absRelErrs = pairs.map((p) => Math.min(1.5, Math.abs(p.actualMin - p.estMin) / Math.max(1, p.estMin)));
  const accuracyScorePct = Math.round(clamp(100 - avg(absRelErrs) * 100, 0, 100));
  const avgBiasPct = Math.round(avg(pairs.map((p) => p.diffPct)));
  const avgBiasMin = Math.round(avg(pairs.map((p) => p.diffMin)));

  let exactCount = 0;
  let underEstCount = 0;
  let overEstCount = 0;
  for (const p of pairs) {
    if (Math.abs(p.diffPct) <= 15) exactCount++;
    else if (p.actualMin > p.estMin) underEstCount++;
    else overEstCount++;
  }

  // Group by task type / subject for dual-bar comparison chart
  const groupMap = new Map();
  for (const p of pairs) {
    if (!groupMap.has(p.groupKey)) {
      groupMap.set(p.groupKey, {
        groupKey: p.groupKey,
        label: p.groupLabel,
        subject: p.subject,
        estVals: [],
        actVals: []
      });
    }
    const g = groupMap.get(p.groupKey);
    g.estVals.push(p.estMin);
    g.actVals.push(p.actualMin);
  }

  const calcP75 = (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    if (s.length === 1) return s[0];
    const pos = 0.75 * (s.length - 1);
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return Math.round(s[lo] + (s[hi] - s[lo]) * (pos - lo));
  };

  const byGroup = Array.from(groupMap.values())
    .map((g) => {
      const estMin = Math.round(avg(g.estVals));
      const avgActualMin = Math.round(avg(g.actVals));
      const p75ActualMin = calcP75(g.actVals);
      const biasMin = avgActualMin - estMin;
      const biasPct = signedPct(avgActualMin, estMin);
      return {
        label: g.label,
        subject: g.subject,
        count: g.actVals.length,
        estMin,
        avgActualMin,
        p75ActualMin,
        biasMin,
        biasPct
      };
    })
    .sort((a, b) => b.count - a.count || Math.abs(b.biasPct) - Math.abs(a.biasPct))
    .slice(0, 8);

  return {
    ready: true,
    pairCount: pairs.length,
    accuracyScorePct,
    avgBiasPct,
    avgBiasMin,
    exactCount,
    underEstCount,
    overEstCount,
    byGroup,
    recentPairs: pairs.slice(0, 10)
  };
}
