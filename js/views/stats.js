// Tab 4: "Statistik" – Visuelles Wochen-Cockpit:
// Dynamisches Wochen-Radar (15+ Hintergrund-Vergleiche + Stummschalten + Alle ausklappen),
// Wochen-Restaufwand & Burn-Down-Graph, Schätz-Genauigkeit (Geschätzt vs. Echt),
// sowie komplett flexibel sortier- (Drag & Drop / ↑↓) und einzeln ein-/ausklappbare Karten.

import {
  store,
  toDateStr,
  addDays,
  fmtMin,
  fmtHours,
  fmtDateShort,
  WEEKDAYS_MON,
  parseDateStr,
  DEFAULT_STATS_ORDER,
  DEFAULT_STATS_COLLAPSED,
  normalizeStatsOrder,
  escapeHtml as esc
} from '../store.js';
import {
  renderWakeRatioBarsSVG,
  renderHistoryBarsSVG,
  renderCaffeine14dSVG,
  renderHeatmap20WeeksSVG,
  renderSimpleBarsSVG,
  renderAnkiSyncChartSVG,
  renderMiniRingSVG,
  renderWeekPaceSparkSVG,
  renderWeeklyBurndownSVG,
  renderEstimateAccuracySVG,
  renderSubjectSpectrumSVG,
  bindChartTooltips
} from '../charts.js';
import {
  computeWeeklyRadarSignals,
  computeWeeklyRemainingWorkload,
  computeEstimateAccuracyAnalytics
} from '../stats-analytics.js';
import { getAnkiReviewAnalytics, buildAnkiTimelineSeries } from '../anki.js';
import { getAttendedUniMinutesBySubject } from '../checklist.js';
import { icon } from '../icons.js';

let historyRange = 14;
let subjectRangeDays = 0; // 0 = Gesamt, 30 = 30T, 7 = 7T
let includeUniInSubject = false;
let ankiGraphMode = 'all';   // 'all' | 'brg' | 'total'
let ankiGraphRange = '7d';   // '1d' | '7d' | '14d' | '30d' | 'all'
let statsLayoutEdit = false;
let radarShowAllOpen = false;
let workloadBasisOverride = null; // null = store.getEstBasis()

const TONE_COLOR_MAP = {
  kit: 'var(--kit)',
  learn: 'var(--learn)',
  anki: 'var(--anki)',
  prod: 'var(--prod)',
  gold: 'var(--gold)',
  purple: 'var(--purple)',
  danger: 'var(--danger)',
  both: 'var(--both)'
};

function renderSignalCardHtml(sig, { isHero = false } = {}) {
  const accent = TONE_COLOR_MAP[sig.tone] || 'var(--learn)';
  const dirArrow = sig.direction === 'up' ? '↗' : sig.direction === 'down' ? '↘' : '•';
  return `
    <div class="radar-tile tone-${esc(sig.tone || 'learn')} ${isHero ? 'is-hero' : ''}">
      <div class="radar-tile-top">
        <div class="row" style="gap:6px;min-width:0;">
          <span class="pill ${sig.tone === 'both' ? 'both' : sig.tone || 'learn'}">${esc(sig.category)}</span>
          ${isHero ? '<span class="xs mono" style="color:var(--text-muted);font-weight:650;">STÄRKSTE ABWEICHUNG</span>' : ''}
        </div>
        <button type="button" class="radar-mute-btn" data-mute-sig="${esc(sig.id)}" title="Diese Statistik oben ausblenden (jederzeit unter ‚Alle Vergleiche‘ wieder aktivierbar)" aria-label="Statistik oben ausblenden">
          ${icon('eyeOff', 12)}
        </button>
      </div>

      <div class="radar-tile-body">
        <div style="min-width:0;flex:1;">
          <div class="radar-tile-title">${esc(sig.title)}</div>
          <div class="radar-tile-val mono" style="color:${accent};">
            <span>${esc(sig.headlineValue)}</span>
            <span class="radar-dir">${dirArrow}</span>
          </div>
          <div class="xs muted mono" style="margin-top:2px;">${esc(sig.comparisonText)}</div>
        </div>
        ${sig.spark ? `<div class="radar-spark-wrap">${renderWeekPaceSparkSVG(sig.spark, accent)}</div>` : ''}
      </div>

      <div class="xs radar-tile-insight">${esc(sig.insight)}</div>
    </div>
  `;
}

export function renderStatsView(root, { toast } = {}) {
  const now = new Date();
  const today = toDateStr(now);
  const goal = store.state.goal || 120;
  const st = store.getOverallStats();
  const rec = store.getRecordsAndMilestones(today, st);

  const statsOrder = normalizeStatsOrder(store.state.ui?.statsOrder);
  const collapsedMap = { ...DEFAULT_STATS_COLLAPSED, ...(store.state.ui?.statsCollapsed || {}) };
  const isCollapsed = (key) => Boolean(collapsedMap[key]);

  // 1. Dynamic Weekly Radar (all background comparisons)
  const radar = computeWeeklyRadarSignals(today, now);

  // 2. Weekly Expected Workload, Burn-Down & Feasibility
  const activeBasis = workloadBasisOverride || store.getEstBasis();
  const wl = computeWeeklyRemainingWorkload({ weekOffset: 0, basisOverride: activeBasis, nowDate: now });

  // 3. Estimate Accuracy Analytics
  const acc = computeEstimateAccuracyAnalytics();

  // 4. Existing Rich Data Series
  const wakeRows = Object.keys(store.state.w)
    .filter((d) => d <= today)
    .sort((a, b) => b.localeCompare(a))
    .slice(0, 14)
    .map((d) => {
      const sp = store.getAwakeSpan(d, now);
      const b = store.getDayBreakdown(d);
      const awakeMin = Math.max(1, sp ? sp.elapsedMin : 1);
      let lPct = Math.min(100, (b.l / awakeMin) * 100);
      let aPct = Math.min(100, (b.a / awakeMin) * 100);
      let pPct = Math.min(100, (b.p / awakeMin) * 100);
      const rawSum = lPct + aPct + pPct;
      if (rawSum > 100) {
        const scale = 100 / rawSum;
        lPct *= scale;
        aPct *= scale;
        pPct *= scale;
      }
      return { d, awakeMin, lMin: b.l, aMin: b.a, pMin: b.p, lPct, aPct, pPct, totalPct: Math.min(100, rawSum) };
    });

  const hasCaffeineData = (store.state.cf || []).length > 0;
  const caf14 = [];
  if (hasCaffeineData) {
    for (let i = 13; i >= 0; i--) {
      const d = addDays(today, -i);
      caf14.push({ d, mg: st.cafStats.cafByDay[d] || 0 });
    }
  }

  const histRows = [];
  for (let i = historyRange - 1; i >= 0; i--) {
    const d = addDays(today, -i);
    const b = store.getDayBreakdown(d);
    histRows.push({
      d,
      lMin: b.l,
      aMin: b.a,
      learnTotal: b.learnTotal,
      goalMin: store.getGoalForDay(d),
      isRest: store.isRestDay(d)
    });
  }
  const histAvgMin = histRows.length
    ? Math.round(histRows.reduce((s, r) => s + r.learnTotal, 0) / histRows.length)
    : 0;

  const todayDow = parseDateStr(today).getDay();
  const todayMonIdx = todayDow === 0 ? 6 : todayDow - 1;
  const endOfThisWeek = addDays(today, 6 - todayMonIdx);
  const startHeat = addDays(endOfThisWeek, -(20 * 7 - 1));
  const heatCells = [];
  for (let i = 0; i < 140; i++) {
    const d = addDays(startHeat, i);
    const col = Math.floor(i / 7);
    const row = i % 7;
    const min = d <= today ? store.getDayBreakdown(d).learnTotal : 0;
    heatCells.push({
      d,
      col,
      row,
      min,
      goalMin: store.getGoalForDay(d),
      isRest: store.isRestDay(d)
    });
  }

  const weekdayItems = WEEKDAYS_MON.map((lbl, i) => ({
    label: lbl,
    value: st.weekdayAvgs[i],
    tip: `${lbl}: Ø ${fmtMin(st.weekdayAvgs[i])}`
  }));

  const lectureUnits = (st.totalProd / 90).toFixed(1);
  const totalChk = (store.state.checklist || []).length;
  const doneChk = (store.state.checklist || []).filter((c) => c.done).length;
  const canCompareCaf = st.cafStats.withCafCount >= 2 && st.cafStats.withoutCafCount >= 2;
  const calibration = store.getCalibrationSummary();
  const load7 = store.getLoadSummary7d(today);
  const ankiRev = getAnkiReviewAnalytics(today);
  const ankiTimeline = buildAnkiTimelineSeries({ range: ankiGraphRange, nowMs: now.getTime() });
  const hasAnkiTimelineData = ankiTimeline.points.length > 0 || ankiTimeline.dailyBars.some((b) => b.cardsDone > 0);
  const ps = ankiRev.paceStats;
  const hasRealPace = Boolean(ps && (ps.cntNew + ps.cntLearn + ps.cntRev) >= 10);

  const rawSubjectBalance = store.getSubjectBalance({ days: subjectRangeDays, todayStr: today });
  const uniBySubj = includeUniInSubject ? getAttendedUniMinutesBySubject({ days: subjectRangeDays, todayStr: today, nowDate: now }) : {};
  const subjMap = new Map();
  for (const s of rawSubjectBalance) {
    subjMap.set(s.subject, { ...s, uniMin: 0 });
  }
  if (includeUniInSubject) {
    for (const [subjName, uMin] of Object.entries(uniBySubj)) {
      if (uMin <= 0) continue;
      if (subjMap.has(subjName)) {
        subjMap.get(subjName).uniMin += uMin;
      } else {
        subjMap.set(subjName, {
          subject: subjName,
          focusMin: 0, ankiMin: 0, learnMin: 0, uniMin: uMin,
          ankiReviewedCards: 0, ankiAvgSec: 0, sessions: 0, openBacklog: 0,
          chkDone: 0, chkTotal: 0, ankiNew: 0, ankiLearn: 0, ankiReview: 0, ankiTotal: 0
        });
      }
    }
  }
  const subjectRows = Array.from(subjMap.values())
    .map((s) => ({ ...s, investMin: s.focusMin + s.ankiMin + (s.uniMin || 0) }))
    .sort((a, b) => b.investMin - a.investMin || b.openBacklog - a.openBacklog || a.subject.localeCompare(b.subject));

  const maxSubjMin = Math.max(60, ...subjectRows.map((s) => s.investMin));
  const totalSubjFocusMin = subjectRows.reduce((acc, s) => acc + s.focusMin, 0);
  const totalSubjAnkiMin = subjectRows.reduce((acc, s) => acc + s.ankiMin, 0);
  const totalSubjUniMin = subjectRows.reduce((acc, s) => acc + (s.uniMin || 0), 0);
  const totalSubjInvestMin = totalSubjFocusMin + totalSubjAnkiMin + totalSubjUniMin;

  const patterns = store.getPersonalPatterns(today);
  const actMap = { video: 'Video', review: 'Nacharbeit', homework: 'HA', anki: 'Anki', exam: 'Klausur' };

  // Build individual modular cards (every single card is collapsible + drag-and-drop reorderable!)
  const renderCardShell = ({ key, title, ico, badgeHtml = '', bodyHtml = '' }) => {
    const collapsed = isCollapsed(key);
    const idx = statsOrder.indexOf(key);
    return `
      <div class="stats-mod-wrap ${statsLayoutEdit ? 'is-editing' : ''}" draggable="true" data-stats-mod="${key}">
        <section class="card stats-card ${collapsed ? 'collapsed' : ''}" id="stats-card-${key}">
          <div class="stats-card-head">
            <span class="stats-drag-handle" title="Ziehen zum Verschieben" aria-hidden="true">${icon('grip', 14)}</span>
            <button type="button" class="stats-card-toggle" data-stats-toggle="${key}" aria-expanded="${String(!collapsed)}">
              <h2 class="card-title" style="min-width:0;">
                ${icon(ico, 15)} <span>${title}</span>
              </h2>
              <div class="row" style="gap:6px;flex-wrap:wrap;justify-content:flex-end;">
                ${badgeHtml}
                <span class="chevron">${icon('chevron', 16)}</span>
              </div>
            </button>
            ${statsLayoutEdit ? `
              <div class="row" style="gap:3px;flex-shrink:0;margin-left:4px;">
                <button type="button" class="btn btn-xs" data-smod-move="${key}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} title="Nach oben">${icon('arrowUp', 12)}</button>
                <button type="button" class="btn btn-xs" data-smod-move="${key}" data-dir="1" ${idx === statsOrder.length - 1 ? 'disabled' : ''} title="Nach unten">${icon('arrowDown', 12)}</button>
              </div>
            ` : ''}
          </div>
          <div class="collapsible-body stats-card-body">
            ${collapsed ? '' : bodyHtml}
          </div>
        </section>
      </div>
    `;
  };

  // Compute progress percentages for weekly workload stacked bar
  const wlTot = Math.max(1, wl.totalExpectedMin);
  const pctDone = (wl.totalDoneMin / wlTot) * 100;
  const pctSched = (wl.totalScheduledOpenMin / wlTot) * 100;
  const pctUnsched = (wl.unscheduledPensumMin / wlTot) * 100;
  const pctAnkiRem = (wl.totalAnkiRemainingMin / wlTot) * 100;

  const accColor = acc.accuracyScorePct >= 80 ? 'var(--kit)' : acc.accuracyScorePct >= 62 ? 'var(--learn)' : 'var(--prod)';
  const accExactPct = acc.pairCount ? (acc.exactCount / acc.pairCount) * 100 : 0;
  const accUnderPct = acc.pairCount ? (acc.underEstCount / acc.pairCount) * 100 : 0;
  const accOverPct = acc.pairCount ? (acc.overEstCount / acc.pairCount) * 100 : 0;

  const cards = {
    radar: renderCardShell({
      key: 'radar',
      ico: 'spark',
      title: 'Wochen-Radar &amp; Extremwerte',
      badgeHtml: `
        <span class="pill learn mono">${radar.allSignals.length} Vergleiche · ${esc(radar.elapsedLabel)}</span>
        ${radar.mutedSignals.length ? `<span class="pill">${radar.mutedSignals.length} ausgeblendet</span>` : ''}
      `,
      bodyHtml: `
        <div class="xs muted" style="margin-bottom:10px;">
          Automatisch aus <strong>${radar.allSignals.length} Hintergrund-Vergleichen</strong> deiner aktuellen Woche (${esc(radar.elapsedLabel)}) gegen ${radar.pastWeeksCount} Vorwochen sortiert — die stärksten Ausreißer stehen ganz oben.
        </div>

        ${radar.topSignals.length ? `
          <div class="radar-grid ${radar.topSignals.length === 3 ? 'is-2col' : ''}">
            ${radar.topSignals.map((sig, i) => renderSignalCardHtml(sig, { isHero: i === 0 })).join('')}
          </div>
        ` : `
          <div class="small muted" style="padding:8px 0;">
            ${radar.mutedSignals.length
              ? 'Alle aktuellen Highlights sind stummgeschaltet — klappe unten „Alle Vergleiche“ auf, um einzelne wieder einzublenden.'
              : 'Sobald mindestens 2 Wochen Lern- oder Plan-Daten vorliegen, erscheinen hier automatisch deine extremsten Wochen-Abweichungen.'}
          </div>
        `}

        ${radar.allSignals.length > 0 ? `
          <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);">
            <button type="button" class="btn btn-xs" id="btn-radar-toggle-all" style="width:100%;justify-content:space-between;">
              <span>Alle ${radar.allSignals.length} Vergleiche auf einen Blick ${radar.mutedSignals.length ? `(${radar.mutedSignals.length} oben ausgeblendet)` : ''}</span>
              <span>${radarShowAllOpen ? '▾ Zuklappen' : '▸ Alle aufklappen'}</span>
            </button>
            ${radarShowAllOpen ? `
              <div class="radar-all-list">
                ${radar.allSignals.map((sig) => {
                  const accent = TONE_COLOR_MAP[sig.tone] || 'var(--learn)';
                  return `
                    <div class="radar-all-row ${sig.muted ? 'is-muted' : ''}">
                      <div style="min-width:0;flex:1;">
                        <div class="row" style="gap:6px;flex-wrap:wrap;">
                          <span class="pill ${sig.tone === 'both' ? 'both' : sig.tone || 'learn'}">${esc(sig.category)}</span>
                          <strong class="small">${esc(sig.title)}</strong>
                          <span class="mono small" style="color:${accent};font-weight:700;">${esc(sig.headlineValue)}</span>
                          <span class="xs soft mono">· ${esc(sig.comparisonText)}</span>
                        </div>
                        <div class="radar-compare-bars" aria-hidden="true">
                          <div class="radar-cbar-track" title="Aktuelle Woche"><div class="radar-cbar-fill" style="width:${(sig.currentRatio || 50).toFixed(0)}%;background:${accent};"></div></div>
                          <div class="radar-cbar-track is-base" title="Bisheriger Schnitt"><div class="radar-cbar-fill" style="width:${(sig.baselineRatio || 50).toFixed(0)}%;background:var(--text-soft);"></div></div>
                        </div>
                        <div class="xs muted" style="margin-top:3px;">${esc(sig.insight)}</div>
                      </div>
                      <div class="row" style="gap:6px;flex-shrink:0;">
                        <span class="xs mono soft" title="Abweichungs-Score">${sig.extremeness}</span>
                        <button type="button" class="btn btn-xs ${sig.muted ? 'btn-primary' : ''}" data-toggle-mute-sig="${esc(sig.id)}">
                          ${sig.muted ? 'Oben zeigen' : 'Ausblenden'}
                        </button>
                      </div>
                    </div>
                  `;
                }).join('')}
                ${radar.mutedSignals.length ? `
                  <div class="row" style="justify-content:flex-end;margin-top:6px;">
                    <button type="button" class="btn btn-xs" id="btn-radar-unmute-all">Alle stummgeschalteten zurücksetzen</button>
                  </div>
                ` : ''}
              </div>
            ` : ''}
          </div>
        ` : ''}
      `
    }),

    workload: renderCardShell({
      key: 'workload',
      ico: 'target',
      title: 'Wochen-Pensum &amp; Rest-Aufwand',
      badgeHtml: `
        <span class="pill ${wl.totalRemainingMin === 0 ? 'kit' : 'learn'} mono">${wl.completionPct} % · noch ~${fmtHours(wl.totalRemainingMin)}</span>
      `,
      bodyHtml: `
        <div class="row-between" style="margin-bottom:12px;gap:8px;flex-wrap:wrap;">
          <div class="xs muted">
            Woche <strong>${fmtDateShort(wl.monday)}–${fmtDateShort(wl.sunday)}</strong> · Theoretisches Pensum: <strong class="mono">${fmtHours(wl.totalExpectedMin)}</strong>${wl.includeAnki ? ' (inkl. Anki)' : ' (ohne Anki)'} · + ${fmtHours(wl.totalUniWeekMin)} Live-Uni
          </div>
          <div class="row" style="gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-xs ${wl.includeAnki ? 'btn-primary' : ''}" id="btn-wl-toggle-anki" title="Anki-Tagespuffer im Burn-Down ein- oder ausschalten">
              ${wl.includeAnki ? '✓ Anki drin' : '+ Anki'}
            </button>
            <div class="segmented" title="Zeitbasis für geschätzte Aufgaben-Stunden">
              <button type="button" data-wl-basis="custom" class="${activeBasis === 'custom' ? 'active' : ''}">Eigene</button>
              <button type="button" data-wl-basis="avg" class="${activeBasis === 'avg' ? 'active' : ''}">Ø</button>
              <button type="button" data-wl-basis="p75" class="${activeBasis === 'p75' ? 'active' : ''}">P75</button>
            </div>
          </div>
        </div>

        <div class="stats-hero-strip">
          <div class="stats-ring-col">
            ${renderMiniRingSVG(wl.completionPct, wl.completionPct >= 90 ? 'var(--kit)' : 'var(--learn)', {
              size: 92, stroke: 9, centerTop: `${wl.completionPct}%`, centerSub: 'abgehakt'
            })}
          </div>
          <div class="grid-3" style="flex:1;min-width:220px;">
            <div class="kpi-box">
              <div class="kpi-label">Abgehakt (Soll)</div>
              <div class="kpi-val kit">${fmtHours(wl.totalDoneMin)}</div>
              <div class="xs muted">Real geloggt: ${fmtMin(wl.totalRealLoggedMin)}</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">Noch übrig</div>
              <div class="kpi-val learn">~${fmtHours(wl.totalRemainingMin)}</div>
              <div class="xs muted">~${fmtMin(wl.neededPerDayMin)} / Resttag</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">Davon unverteilt</div>
              <div class="kpi-val purple">~${fmtMin(wl.unscheduledPensumMin)}</div>
              <div class="xs muted">${wl.unscheduledCount} im Pensum${wl.includeAnki ? ` · Anki ~${fmtMin(wl.totalAnkiRemainingMin)}` : ' · ohne Anki'}</div>
            </div>
          </div>
        </div>

        <!-- Stacked Breakdown Bar -->
        <div style="margin:12px 0 6px;">
          <div class="progress-stack" style="height:10px;">
            ${pctDone > 0 ? `<div class="progress-seg" style="width:${pctDone.toFixed(1)}%;background:var(--kit);" title="Abgehakt (Soll): ${fmtMin(wl.totalDoneMin)}"></div>` : ''}
            ${pctSched > 0 ? `<div class="progress-seg" style="width:${pctSched.toFixed(1)}%;background:var(--learn);" title="Geplant & offen: ${fmtMin(wl.totalScheduledOpenMin)}"></div>` : ''}
            ${pctUnsched > 0 ? `<div class="progress-seg" style="width:${pctUnsched.toFixed(1)}%;background:var(--purple);" title="Unverteiltes Wochen-Pensum: ${fmtMin(wl.unscheduledPensumMin)}"></div>` : ''}
            ${pctAnkiRem > 0 ? `<div class="progress-seg" style="width:${pctAnkiRem.toFixed(1)}%;background:var(--anki);" title="Anki-Puffer Restwoche: ${fmtMin(wl.totalAnkiRemainingMin)}"></div>` : ''}
          </div>
          <div class="legend" style="margin-top:6px;">
            <span class="legend-item"><span class="legend-dot" style="background:var(--kit)"></span>Abgehakt (${fmtMin(wl.totalDoneMin)})</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--learn)"></span>Geplant offen (${fmtMin(wl.totalScheduledOpenMin)})</span>
            ${wl.unscheduledPensumMin > 0 ? `<span class="legend-item"><span class="legend-dot" style="background:var(--purple)"></span>Unverteilt (${fmtMin(wl.unscheduledPensumMin)})</span>` : ''}
            ${wl.includeAnki && wl.totalAnkiRemainingMin > 0 ? `<span class="legend-item"><span class="legend-dot" style="background:var(--anki)"></span>Anki-Puffer (${fmtMin(wl.totalAnkiRemainingMin)})</span>` : ''}
          </div>
        </div>

        <!-- Burn-Down SVG Graph -->
        <div style="margin-top:12px;">
          <div class="row-between xs soft" style="margin-bottom:4px;gap:6px;flex-wrap:wrap;">
            <span>Wochen-Burn-Down (theoretisches Rest-Pensum Mo → So${wl.includeAnki ? ' · inkl. Anki' : ' · ohne Anki'})</span>
            <div class="row" style="gap:10px;">
              <span class="legend-item"><span class="legend-dot" style="background:var(--learn)"></span>Restberg</span>
              <span class="legend-item"><span class="legend-dot" style="background:var(--purple)"></span>Prognose</span>
              <span class="legend-item"><span class="legend-dot" style="background:var(--text-soft)"></span>Ideal</span>
            </div>
          </div>
          <div class="chart-box">${renderWeeklyBurndownSVG(wl)}</div>
          <div class="chart-tooltip">Tippe oder fahre über einen Wochentag für abgehakte Soll-Stunden, Offen &amp; Restberg.</div>
        </div>

        <!-- Feasibility Verdict -->
        <div class="feasibility-bar status-${esc(wl.feasibility.status)}">
          <strong class="small">${esc(wl.feasibility.label)}:</strong>
          <span class="xs muted">${esc(wl.feasibility.detail)}</span>
        </div>
      `
    }),

    accuracy: renderCardShell({
      key: 'accuracy',
      ico: 'check',
      title: 'Schätz-Genauigkeit (Geschätzt vs. Echt)',
      badgeHtml: acc.ready
        ? `<span class="pill ${acc.accuracyScorePct >= 78 ? 'kit' : acc.accuracyScorePct >= 60 ? 'learn' : 'prod'} mono">${acc.accuracyScorePct} % · Ø ${acc.avgBiasPct >= 0 ? '+' : ''}${acc.avgBiasPct} %</span>`
        : '<span class="pill">Noch zu wenig Daten</span>',
      bodyHtml: acc.ready ? `
        <div class="stats-hero-strip">
          <div class="stats-ring-col">
            ${renderMiniRingSVG(acc.accuracyScorePct, accColor, {
              size: 92, stroke: 9, centerTop: `${acc.accuracyScorePct}%`, centerSub: 'Treffer'
            })}
          </div>
          <div class="grid-3" style="flex:1;min-width:220px;">
            <div class="kpi-box">
              <div class="kpi-label">Mittlere Abweichung</div>
              <div class="kpi-val ${Math.abs(acc.avgBiasPct) <= 15 ? 'kit' : acc.avgBiasMin > 0 ? 'prod' : 'learn'}">${acc.avgBiasPct >= 0 ? '+' : ''}${acc.avgBiasPct} %</div>
              <div class="xs muted">Ø ${acc.avgBiasMin >= 0 ? '+' : ''}${acc.avgBiasMin} min / Aufgabe</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">Punktlandung (±15 %)</div>
              <div class="kpi-val kit">${acc.exactCount} / ${acc.pairCount}</div>
              <div class="xs muted">${Math.round(accExactPct)} % genau getroffen</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">Unterschätzt / Schneller</div>
              <div class="kpi-val">${acc.underEstCount} / ${acc.overEstCount}</div>
              <div class="xs muted">${acc.underEstCount > acc.overEstCount ? 'Eher zu optimistisch' : acc.overEstCount > acc.underEstCount ? 'Eher Puffer eingeplant' : 'Ausgeglichen'}</div>
            </div>
          </div>
        </div>

        <div style="margin:10px 0 12px;">
          <div class="progress-stack" style="height:8px;">
            ${accExactPct > 0 ? `<div class="progress-seg" style="width:${accExactPct.toFixed(1)}%;background:var(--kit);"></div>` : ''}
            ${accUnderPct > 0 ? `<div class="progress-seg" style="width:${accUnderPct.toFixed(1)}%;background:var(--prod);"></div>` : ''}
            ${accOverPct > 0 ? `<div class="progress-seg" style="width:${accOverPct.toFixed(1)}%;background:var(--learn);"></div>` : ''}
          </div>
          <div class="legend" style="margin-top:5px;">
            <span class="legend-item"><span class="legend-dot" style="background:var(--kit)"></span>Punktlandung ±15 % (${acc.exactCount})</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--prod)"></span>Länger gebraucht (${acc.underEstCount})</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--learn)"></span>Schneller fertig (${acc.overEstCount})</span>
          </div>
        </div>

        ${acc.byGroup.length ? `
          <div class="row-between xs soft" style="margin-bottom:4px;">
            <span>Deine Schätzung (oben) vs. Echte Ø-Dauer (unten) &amp; P75-Punkt</span>
            <div class="row" style="gap:8px;">
              <span class="legend-item"><span class="legend-dot" style="background:var(--text-soft)"></span>Geschätzt</span>
              <span class="legend-item"><span class="legend-dot" style="background:var(--kit)"></span>Echt Ø</span>
              <span class="legend-item"><span class="legend-dot" style="background:var(--purple)"></span>P75</span>
            </div>
          </div>
          <div class="chart-box">${renderEstimateAccuracySVG(acc.byGroup)}</div>
          <div class="chart-tooltip">Tippe auf eine Zeile für exakte Schätzung, echten Schnitt &amp; P75-Puffer.</div>
        ` : ''}

        ${acc.recentPairs.length ? `
          <details style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border);">
            <summary class="xs muted" style="cursor:pointer;">Letzte ${acc.recentPairs.length} verglichene Aufgaben (Geschätzt → Echt)</summary>
            <div class="entry-list" style="margin-top:8px;">
              ${acc.recentPairs.map((p) => {
                const badgeCls = Math.abs(p.diffPct) <= 15 ? 'kit' : p.diffMin > 0 ? (p.diffPct >= 30 ? 'danger' : 'prod') : 'learn';
                return `
                  <div class="entry-row" style="padding:6px 9px;">
                    <div style="min-width:0;flex:1;">
                      <div class="small" style="font-weight:580;">${esc(p.title)}</div>
                      <div class="xs soft mono">${p.d ? fmtDateShort(p.d) : ''} · ${esc(p.subject)} · Geschätzt ${p.estMin}m → Echt ${p.actualMin}m</div>
                    </div>
                    <span class="pill ${badgeCls} mono">${p.diffMin >= 0 ? '+' : ''}${p.diffMin}m (${p.diffPct >= 0 ? '+' : ''}${p.diffPct}%)</span>
                  </div>
                `;
              }).join('')}
            </div>
          </details>
        ` : ''}
      ` : `
        <div class="small muted">
          Noch keine abgeschlossenen Aufgaben mit sowohl Schätzung als auch echter Zeitmessung gefunden. Sobald du Aufgaben mit <strong>+ Zeit</strong> / beim Abhaken oder mit Fach + Tätigkeit einträgst, erscheint hier dein persönlicher <strong>Geschätzt-vs.-Echt-Graph</strong>!
        </div>
      `
    }),

    subjects: renderCardShell({
      key: 'subjects',
      ico: 'layers',
      title: 'Investierte Zeit pro Fach',
      badgeHtml: `<span class="pill both mono">${fmtHours(totalSubjInvestMin)}</span>`,
      bodyHtml: `
        <div class="row-between" style="margin-bottom:10px;gap:8px;flex-wrap:wrap;">
          <div class="xs muted">
            Lernen <span class="mono" style="color:var(--learn);">${fmtHours(totalSubjFocusMin)}</span>
            · Anki (echt) <span class="mono" style="color:var(--anki);">${fmtHours(totalSubjAnkiMin)}</span>
            ${includeUniInSubject ? ` · Live-Uni <span class="mono" style="color:var(--prod);">${fmtHours(totalSubjUniMin)}</span>` : ''}
          </div>
          <div class="row" style="gap:6px;">
            <div class="segmented">
              <button type="button" data-subj-days="0" class="${subjectRangeDays === 0 ? 'active' : ''}">Gesamt</button>
              <button type="button" data-subj-days="30" class="${subjectRangeDays === 30 ? 'active' : ''}">30 T</button>
              <button type="button" data-subj-days="7" class="${subjectRangeDays === 7 ? 'active' : ''}">7 T</button>
            </div>
            <button type="button" class="btn btn-xs ${includeUniInSubject ? 'btn-primary' : ''}" id="btn-subj-uni" title="Besuchte Live-Vorlesungen & Übungen mit einrechnen">
              + Live-Uni
            </button>
          </div>
        </div>

        ${totalSubjInvestMin > 0 ? `
          <div style="margin-bottom:10px;">
            <div class="chart-box" style="padding:4px 0;">${renderSubjectSpectrumSVG(subjectRows, totalSubjInvestMin)}</div>
            <div class="chart-tooltip">Anteil pro Fach am Gesamt-Invest (tippen für Details).</div>
          </div>
        ` : ''}

        <div class="legend" style="margin-bottom:10px;">
          <span class="legend-item"><span class="legend-dot" style="background:var(--learn)"></span>Lernen (Videos / HA / Nacharbeit)</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--anki)"></span>Anki (echte Zeit pro Stapel)</span>
          ${includeUniInSubject ? `<span class="legend-item"><span class="legend-dot" style="background:var(--prod)"></span>Live-Vorlesung / Übung</span>` : ''}
        </div>

        ${!ankiRev.hasRevlog ? `
          <div class="xs muted" style="margin-bottom:10px;padding:7px 10px;border-radius:var(--radius-xs);background:var(--bg-soft);border:1px solid var(--border);">
            Tipp: Klicke am Laptop bei geöffnetem Anki einmal auf <strong>Sync</strong> — dann lädt StudyFlow automatisch deine echten Anki-Minuten pro Stapel.
          </div>
        ` : ''}

        ${subjectRows.length ? `
          <div class="entry-list">
            ${subjectRows.map((s) => {
              const focusW = maxSubjMin > 0 ? Math.min(100, (s.focusMin / maxSubjMin) * 100) : 0;
              const ankiW = maxSubjMin > 0 ? Math.min(100 - focusW, (s.ankiMin / maxSubjMin) * 100) : 0;
              const uniW = includeUniInSubject && maxSubjMin > 0 ? Math.min(100 - focusW - ankiW, ((s.uniMin || 0) / maxSubjMin) * 100) : 0;
              const sharePct = totalSubjInvestMin > 0 ? Math.round((s.investMin / totalSubjInvestMin) * 100) : 0;
              return `
                <div class="entry-row" style="flex-direction:column;align-items:stretch;gap:6px;">
                  <div class="row-between" style="gap:8px;flex-wrap:wrap;">
                    <div class="row" style="gap:6px;">
                      <strong class="small">${esc(s.subject)}</strong>
                      ${s.investMin > 0 ? `<span class="xs soft mono">${sharePct} %</span>` : ''}
                      <span class="pill both mono">${fmtMin(s.investMin)}</span>
                    </div>
                    <div class="row xs mono" style="gap:5px;">
                      ${s.focusMin > 0 ? `<span class="pill learn">Lernen ${fmtMin(s.focusMin)}</span>` : ''}
                      ${s.ankiMin > 0 || s.ankiReviewedCards > 0 ? `<span class="pill anki" title="${s.ankiReviewedCards} Karten${s.ankiAvgSec > 0 ? ` · Ø ${s.ankiAvgSec}s/K.` : ''}">Anki ${fmtMin(s.ankiMin)}${s.ankiReviewedCards > 0 ? ` (${s.ankiReviewedCards})` : ''}</span>` : ''}
                      ${includeUniInSubject && s.uniMin > 0 ? `<span class="pill prod">Uni ${fmtMin(s.uniMin)}</span>` : ''}
                      ${s.openBacklog > 0 ? `<span class="pill prod">${s.openBacklog} offen</span>` : ''}
                      ${s.ankiTotal > 0 ? `<span class="pill">${s.ankiNew}B·${s.ankiLearn}R·${s.ankiReview}G</span>` : ''}
                    </div>
                  </div>
                  <div class="progress-stack">
                    ${focusW > 0 ? `<div class="progress-seg" style="width:${focusW.toFixed(1)}%;background:var(--learn);"></div>` : ''}
                    ${ankiW > 0 ? `<div class="progress-seg" style="width:${ankiW.toFixed(1)}%;background:var(--anki);"></div>` : ''}
                    ${uniW > 0 ? `<div class="progress-seg" style="width:${uniW.toFixed(1)}%;background:var(--prod);"></div>` : ''}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        ` : '<div class="xs muted">Importiere deinen Stundenplan (.ics) oder synchronisiere Anki, um deine investierte Zeit pro Fach zu sehen.</div>'}
      `
    }),

    history: renderCardShell({
      key: 'history',
      ico: 'chart',
      title: `Verlauf (${historyRange} Tage)`,
      badgeHtml: `<span class="pill learn mono">Ø ${fmtMin(histAvgMin)}/Tag</span>`,
      bodyHtml: `
        <div class="row-between" style="margin-bottom:8px;gap:8px;flex-wrap:wrap;">
          <div class="legend">
            <span class="legend-item"><span class="legend-dot" style="background:var(--learn)"></span>Lernen (kräftig = Ziel)</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--anki)"></span>Anki</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--gold)"></span>Ziel (${fmtMin(goal)})</span>
          </div>
          <div class="segmented">
            <button data-hr="14" class="${historyRange === 14 ? 'active' : ''}">14 T</button>
            <button data-hr="30" class="${historyRange === 30 ? 'active' : ''}">30 T</button>
            <button data-hr="90" class="${historyRange === 90 ? 'active' : ''}">90 T</button>
          </div>
        </div>
        <div class="chart-box">${renderHistoryBarsSVG(histRows, goal)}</div>
        <div class="chart-tooltip">Tippe auf einen Tag im Verlauf für den genauen Wert.</div>
      `
    }),

    anki: renderCardShell({
      key: 'anki',
      ico: 'activity',
      title: 'Anki-Verlauf &amp; Tempo',
      badgeHtml: `<span class="pill anki mono">7T: ${fmtMin(ankiRev.weekMin)}${ankiRev.avgSecPerCard > 0 ? ` · Ø ${ankiRev.avgSecPerCard}s` : ''}</span>`,
      bodyHtml: `
        <div class="row-between" style="margin-bottom:10px;gap:8px;flex-wrap:wrap;">
          <div class="segmented" role="group" aria-label="Anki Zeitfenster">
            <button type="button" data-anki-rng="1d" class="${ankiGraphRange === '1d' ? 'active' : ''}">Heute</button>
            <button type="button" data-anki-rng="7d" class="${ankiGraphRange === '7d' ? 'active' : ''}">7 T</button>
            <button type="button" data-anki-rng="14d" class="${ankiGraphRange === '14d' ? 'active' : ''}">14 T</button>
            <button type="button" data-anki-rng="30d" class="${ankiGraphRange === '30d' ? 'active' : ''}">30 T</button>
            <button type="button" data-anki-rng="all" class="${ankiGraphRange === 'all' ? 'active' : ''}">Alle</button>
          </div>
          <div class="segmented" role="group" aria-label="Anki Kurven-Modus">
            <button type="button" data-anki-gm="all" class="${ankiGraphMode === 'all' ? 'active' : ''}">Alle + Ges.</button>
            <button type="button" data-anki-gm="brg" class="${ankiGraphMode === 'brg' ? 'active' : ''}">Nur B·R·G</button>
            <button type="button" data-anki-gm="total" class="${ankiGraphMode === 'total' ? 'active' : ''}">Nur Ges.</button>
          </div>
        </div>

        <div class="grid-4" style="margin-bottom:12px;">
          <div class="kpi-box">
            <div class="kpi-label">Heute in Anki (echt)</div>
            <div class="kpi-val anki">${fmtMin(ankiRev.todayMin)}</div>
            <div class="xs muted">${ankiRev.todayCards} Karten</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-label">Letzte 7 Tage</div>
            <div class="kpi-val anki">${fmtMin(ankiRev.weekMin)}</div>
            <div class="xs muted">${ankiRev.weekCards} Karten</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-label">Anki-DB Gesamt</div>
            <div class="kpi-val">${fmtHours(ankiRev.totalMin)}</div>
            <div class="xs muted">${ankiRev.totalCards} Karten</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-label">Echtes Tempo (30T)</div>
            <div class="kpi-val kit">${ankiRev.avgSecPerCard > 0 ? `Ø ${ankiRev.avgSecPerCard} s` : '–'}</div>
            <div class="xs muted">${hasRealPace ? `B:${ps.secNewReal || '–'}s · R:${ps.secLearnReal || '–'}s · G:${ps.secRevReal || '–'}s` : 'pro Karte'}</div>
          </div>
        </div>

        ${hasRealPace ? `
          <div class="row-between" style="margin-bottom:10px;padding:6px 10px;border-radius:var(--radius-xs);background:var(--bg-soft);border:1px solid var(--border);gap:8px;flex-wrap:wrap;">
            <span class="xs muted">Gemessen (30T): <strong>Blau ${ps.secNewReal || store.state.anki.secNew}s</strong> · <strong>Rot ${ps.secLearnReal || store.state.anki.secLearn}s</strong> · <strong>Grün ${ps.secRevReal || store.state.anki.secReview}s</strong></span>
            <button type="button" class="btn btn-xs" id="btn-apply-anki-pace">Als Schätzgewicht übernehmen</button>
          </div>
        ` : ''}

        ${hasAnkiTimelineData ? `
          <div class="legend" style="margin-bottom:6px;">
            ${ankiGraphMode !== 'brg' ? `<span class="legend-item"><span class="legend-dot" style="background:var(--anki)"></span>Fällig gesamt</span>` : ''}
            ${ankiGraphMode !== 'total' ? `
              <span class="legend-item"><span class="legend-dot" style="background:var(--learn)"></span>Blau</span>
              <span class="legend-item"><span class="legend-dot" style="background:var(--danger)"></span>Rot</span>
              <span class="legend-item"><span class="legend-dot" style="background:var(--kit)"></span>Grün</span>
            ` : ''}
            <span class="legend-item"><span class="legend-dot" style="background:var(--kit);opacity:0.35;border:1px dashed var(--kit);"></span>Erledigt/Tag (inkl. AnkiDroid)</span>
            ${ankiTimeline.reconstructedCount > 0 ? `<span class="xs soft">○ = 04:00-Start / AnkiDroid rekonstruiert</span>` : ''}
          </div>
          <div class="chart-box">${renderAnkiSyncChartSVG(ankiTimeline, { mode: ankiGraphMode })}</div>
          <div class="chart-tooltip">Proportionale Zeitachse · Tippe auf Punkte oder Tagesbalken für exakte Fällig- &amp; AnkiDroid-Zahlen.</div>
        ` : '<div class="small muted">Noch keine Anki-Daten vorhanden. Starte einmal den Sync bei geöffnetem Anki.</div>'}
      `
    }),

    wake: renderCardShell({
      key: 'wake',
      ico: 'clock',
      title: 'Anteil an der Wachzeit',
      badgeHtml: `<span class="xs muted mono">Lernen ${st.wakeStats.learnQuote.toFixed(1)} % · inkl. VL ${st.wakeStats.bothQuote.toFixed(1)} %</span>`,
      bodyHtml: `
        <div class="grid-4" style="margin-bottom:12px;">
          <div class="kpi-box"><div class="kpi-label">Lern-Quote</div><div class="kpi-val learn">${st.wakeStats.learnQuote.toFixed(1)} %</div></div>
          <div class="kpi-box"><div class="kpi-label">Zusammen (inkl. VL)</div><div class="kpi-val both">${st.wakeStats.bothQuote.toFixed(1)} %</div></div>
          <div class="kpi-box"><div class="kpi-label">Wachzeit gesamt</div><div class="kpi-val">${fmtHours(st.wakeStats.wakeTotalMin)}</div></div>
          <div class="kpi-box"><div class="kpi-label">Ø Wachzeit / Tag</div><div class="kpi-val">${fmtMin(st.wakeStats.avgWakeMin)}</div></div>
          <div class="kpi-box"><div class="kpi-label">Lernzeit inkl. Anki</div><div class="kpi-val learn">${fmtHours(st.wakeStats.wakeLearnMin)}</div></div>
          <div class="kpi-box"><div class="kpi-label">Davon Anki</div><div class="kpi-val anki">${fmtHours(st.wakeStats.wakeAnkiMin)}</div></div>
          <div class="kpi-box"><div class="kpi-label">Vorlesung / Prod.</div><div class="kpi-val prod">${fmtHours(st.wakeStats.wakeProdMin)}</div></div>
          <div class="kpi-box"><div class="kpi-label">VL-Blöcke (à 90 min)</div><div class="kpi-val prod">~${lectureUnits}</div></div>
        </div>
        ${wakeRows.length ? `
          <div class="legend" style="margin-bottom:6px;">
            <span class="legend-item"><span class="legend-dot" style="background:var(--learn)"></span>Lernen</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--anki)"></span>Anki</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--prod)"></span>Vorlesung / Prod.</span>
            <span class="xs soft">(Neuester Tag zuerst)</span>
          </div>
          <div class="chart-box">${renderWakeRatioBarsSVG(wakeRows)}</div>
          <div class="chart-tooltip">Tippe oder fahre über einen Balken für Datum, Wachzeit und genaue Prozentwerte.</div>
        ` : '<div class="small muted">Noch keine Tage mit Aufwachzeit vorhanden.</div>'}
      `
    }),

    records: renderCardShell({
      key: 'records',
      ico: 'award',
      title: 'Allzeit-Rekorde, Meilenstein &amp; Heatmap',
      badgeHtml: `<span class="xs muted mono">${fmtHours(st.totalLearn)} · Rekord ${fmtMin(st.recordDay.min)}</span>`,
      bodyHtml: `
        <div class="stack">
          <div class="grid-4">
            <div class="kpi-box"><div class="kpi-label">Lernen gesamt</div><div class="kpi-val learn">${fmtHours(st.totalLearn)}</div></div>
            <div class="kpi-box"><div class="kpi-label">Aktive Tage</div><div class="kpi-val">${st.activeLearnDays}</div></div>
            <div class="kpi-box"><div class="kpi-label">Median</div><div class="kpi-val">${fmtMin(st.median)}</div></div>
            <div class="kpi-box"><div class="kpi-label">Rekordtag</div><div class="kpi-val gold">${fmtMin(st.recordDay.min)}${st.recordDay.d ? ` <span class="xs muted">(${fmtDateShort(st.recordDay.d)})</span>` : ''}</div></div>
            <div class="kpi-box"><div class="kpi-label">Ø letzte 30 Tage</div><div class="kpi-val">${fmtMin(st.avg30)}</div></div>
            <div class="kpi-box"><div class="kpi-label">Dieser Monat</div><div class="kpi-val">${fmtHours(st.thisMonth)}</div></div>
            <div class="kpi-box"><div class="kpi-label">Anki gesamt</div><div class="kpi-val anki">${fmtMin(st.totalAnki)}</div></div>
            <div class="kpi-box"><div class="kpi-label">Checkliste</div><div class="kpi-val">${totalChk > 0 ? `${doneChk}/${totalChk}` : '–'}</div></div>
          </div>

          <div class="grid-3">
            <div class="kpi-box">
              <div class="kpi-label">Stärkste Woche</div>
              <div class="kpi-val gold">${fmtMin(rec.bestWeek.min)}${rec.bestWeek.mon ? ` <span class="xs muted">(ab ${fmtDateShort(rec.bestWeek.mon)})</span>` : ''}</div>
              <div class="xs muted">${rec.isCurrentBestWeek ? 'Aktuell auf Wochenrekord!' : rec.bestWeek.min > 0 ? `Noch ${fmtMin(rec.toBeatWeekMin)} für neuen Rekord` : '–'}</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">Höchste Wachzeit-Quote</div>
              <div class="kpi-val learn">${rec.bestQuote.pct.toFixed(1)} %${rec.bestQuote.d ? ` <span class="xs muted">(${fmtDateShort(rec.bestQuote.d)})</span>` : ''}</div>
              <div class="xs muted">${rec.bestQuote.d ? `${fmtMin(rec.bestQuote.learnMin)} von ${fmtMin(rec.bestQuote.awakeMin)} Wachzeit` : '–'}</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">Stärkster Monat</div>
              <div class="kpi-val kit">${fmtHours(rec.bestMonth.min)}${rec.bestMonth.ym ? ` <span class="xs muted">(${rec.bestMonth.ym})</span>` : ''}</div>
              <div class="xs muted">Meilenstein ${rec.nextMilestoneH} h: ${rec.milestonePct.toFixed(0)} %</div>
            </div>
          </div>

          <div>
            <div class="row-between xs" style="margin-bottom:5px;">
              <span class="muted">Nächster Meilenstein: <strong>${rec.nextMilestoneH} Stunden</strong></span>
              <span class="mono">Noch ${fmtMin(rec.remainingMin)} (${rec.milestonePct.toFixed(0)} %)</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill green" style="width:${rec.milestonePct.toFixed(1)}%;"></div>
            </div>
          </div>

          <div>
            <div class="row-between xs soft" style="margin-bottom:6px;">
              <span>Aktivität (20 Wochen)</span>
              <span>Intensität relativ zum Tagesziel</span>
            </div>
            <div class="heatmap-wrap chart-box">${renderHeatmap20WeeksSVG(heatCells, goal)}</div>
            <div class="chart-tooltip">Tippe auf ein Feld der Heatmap für Datum &amp; Lernzeit.</div>
          </div>
        </div>
      `
    }),

    patterns: renderCardShell({
      key: 'patterns',
      ico: 'sliders',
      title: 'Lern-Muster, Wochentage &amp; P75-Kalibrierung',
      badgeHtml: `<span class="xs muted mono">${calibration.byModule.length} Fächer kalibriert</span>`,
      bodyHtml: `
        <div class="stack">
          <div class="grid-${hasCaffeineData ? '3' : '2'}" style="gap:10px;">
            <div class="kpi-box">
              <div class="kpi-label">Kapazität nach Uni-Last (Lernzeit / Tag)</div>
              <div class="grid-3" style="margin-top:6px;">
                <div>
                  <div class="xs soft">Freie Tage (${patterns.capacityByUniLoad.freeDaysCount})</div>
                  <div class="mono" style="font-weight:700;color:var(--kit);">${patterns.capacityByUniLoad.freeDaysCount ? fmtMin(patterns.capacityByUniLoad.freeDaysAvgMin) : '–'}</div>
                </div>
                <div>
                  <div class="xs soft">1–2 VL (${patterns.capacityByUniLoad.mediumUniCount})</div>
                  <div class="mono" style="font-weight:700;color:var(--learn);">${patterns.capacityByUniLoad.mediumUniCount ? fmtMin(patterns.capacityByUniLoad.mediumUniAvgMin) : '–'}</div>
                </div>
                <div>
                  <div class="xs soft">3+ VL (${patterns.capacityByUniLoad.heavyUniCount})</div>
                  <div class="mono" style="font-weight:700;color:var(--prod);">${patterns.capacityByUniLoad.heavyUniCount ? fmtMin(patterns.capacityByUniLoad.heavyUniAvgMin) : '–'}</div>
                </div>
              </div>
            </div>

            <div class="kpi-box">
              <div class="kpi-label">Früh (&lt; 09:30) vs. Spät (&ge; 09:30)</div>
              ${patterns.wakeCompare.ready ? `
                <div class="stack" style="gap:4px;margin-top:6px;">
                  <div class="small"><strong>Früh (${patterns.wakeCompare.earlyCount}T):</strong> ${fmtMin(patterns.wakeCompare.earlyAvgMin)} <span class="xs muted">(${patterns.wakeCompare.earlyAvgQuote} %)</span></div>
                  <div class="small"><strong>Spät (${patterns.wakeCompare.lateCount}T):</strong> ${fmtMin(patterns.wakeCompare.lateAvgMin)} <span class="xs muted">(${patterns.wakeCompare.lateAvgQuote} %)</span></div>
                </div>
              ` : `<div class="xs muted" style="margin-top:4px;">Benötigt mind. je 2 Tage früh (&lt; 09:30) und spät (&ge; 09:30).</div>`}
            </div>

            ${hasCaffeineData ? `
              <div class="kpi-box">
                <div class="kpi-label">Spätes Koffein (&ge; 15:00) vs. Aufwachzeit</div>
                ${patterns.lateCaffeineWake.ready ? `
                  <div class="stack" style="gap:4px;margin-top:6px;">
                    <div class="small"><strong>Mit (&ge;15h, ${patterns.lateCaffeineWake.withCount}T):</strong> Ø ${patterns.lateCaffeineWake.withAvgWake}</div>
                    <div class="small"><strong>Ohne (${patterns.lateCaffeineWake.withoutCount}T):</strong> Ø ${patterns.lateCaffeineWake.withoutAvgWake}</div>
                  </div>
                ` : `<div class="xs muted" style="margin-top:4px;">Benötigt mind. je 2 Tage mit und ohne Koffein ab 15:00 Uhr.</div>`}
              </div>
            ` : ''}
          </div>

          <div class="grid-2">
            <div>
              <div class="xs soft" style="margin-bottom:6px;">Durchschnitt pro Wochentag (inkl. Tagen ohne Lernzeit)</div>
              <div class="chart-box">${renderSimpleBarsSVG(weekdayItems, { valueFormatter: (v) => fmtMin(v), color: 'var(--kit)' })}</div>
              <div class="chart-tooltip">Tippe auf einen Wochentag.</div>
            </div>

            <div>
              <div class="xs soft" style="margin-bottom:6px;">Echte Dauer pro Fach (P75 für KI-Planung)</div>
              ${calibration.byModule.length ? `
                <div class="entry-list" style="margin-bottom:8px;">
                  ${calibration.byModule.map((c) => `
                    <div class="entry-row" style="padding:7px 10px;">
                      <div>
                        <div class="small" style="font-weight:600;">${esc(c.fach)}${actMap[c.taetigkeit] ? ` · ${actMap[c.taetigkeit]}` : ''}</div>
                        <div class="xs soft">${c.anzahl} ${c.anzahl === 1 ? 'Session' : 'Sessions'} · Regel: ${c.regelMin} min</div>
                      </div>
                      <span class="pill ${c.suggestAdjust ? 'prod' : 'kit'} mono" title="P75-Puffer · Ø: ${c.echterSchnittMin} min">P75 ${c.p75Min} min</span>
                    </div>
                  `).join('')}
                </div>
              ` : '<div class="xs muted" style="margin-bottom:8px;">Wähle beim Eintragen optional Fach + Tätigkeit, dann kalibriert die App deine echten Zeiten.</div>'}
              ${calibration.recentSessions.length ? `
                <details>
                  <summary class="xs muted" style="cursor:pointer;">Letzte protokollierte Themen (${calibration.recentSessions.length})</summary>
                  <div class="entry-list" style="margin-top:8px;">
                    ${calibration.recentSessions.slice(0, 8).map((s) => `
                      <div class="entry-row" style="padding:6px 9px;">
                        <span class="xs"><strong>${fmtDateShort(s.d)}</strong>${s.fach ? ` · ${esc(s.fach)}` : ''}${s.was ? ` – ${esc(s.was)}` : ''}</span>
                        <span class="xs mono muted">${s.dauerMin} min</span>
                      </div>
                    `).join('')}
                  </div>
                </details>
              ` : ''}
            </div>
          </div>
        </div>
      `
    }),

    caffeine: (hasCaffeineData || statsLayoutEdit) ? renderCardShell({
      key: 'caffeine',
      ico: 'coffee',
      title: 'Koffein-Statistik',
      badgeHtml: `<span class="xs muted mono">${st.cafStats.cafDayCount} Tage · 7T: ${load7.caf7Mg} mg</span>`,
      bodyHtml: hasCaffeineData ? `
        <div class="grid-3" style="margin-bottom:12px;">
          <div class="kpi-box"><div class="kpi-label">Ø an Koffein-Tagen</div><div class="kpi-val caf">${Math.round(st.cafStats.cafAvgOnDays)} mg</div></div>
          <div class="kpi-box"><div class="kpi-label">Höchsttag</div><div class="kpi-val">${st.cafStats.cafMaxDay.mg} mg${st.cafStats.cafMaxDay.d ? ` <span class="xs muted">(${fmtDateShort(st.cafStats.cafMaxDay.d)})</span>` : ''}</div></div>
          <div class="kpi-box"><div class="kpi-label">Koffein 7T</div><div class="kpi-val caf">${load7.caf7Mg} mg</div></div>
        </div>
        <div class="chart-box">${renderCaffeine14dSVG(caf14, store.state.cl || 400)}</div>
        <div class="chart-tooltip">14-Tage Koffeinverlauf (Limit ${store.state.cl || 400} mg).</div>
        <div class="kpi-box" style="margin-top:12px;">
          <div class="kpi-label">Lernzeit: Tage mit vs. ohne Koffein</div>
          ${canCompareCaf ? `
            <div class="row-between" style="margin-top:6px;">
              <div><strong>Mit Koffein (${st.cafStats.withCafCount} T):</strong> ${fmtMin(st.cafStats.withCafAvg)} / Tag</div>
              <div><strong>Ohne Koffein (${st.cafStats.withoutCafCount} T):</strong> ${fmtMin(st.cafStats.withoutCafAvg)} / Tag</div>
            </div>
            <div class="xs soft" style="margin-top:5px;">Zeigt nur einen Zusammenhang, keine Ursache.</div>
          ` : `<div class="small muted" style="margin-top:4px;">Mindestens je 2 Tage mit und ohne Koffein benötigt.</div>`}
        </div>
      ` : '<div class="xs muted">Noch keine Koffein-Einträge vorhanden.</div>'
    }) : ''
  };

  const orderedCardsHtml = statsOrder.map((k) => cards[k] || '').join('');

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">Statistik</h1>
        <div class="small muted">Wochen-Radar, Rest-Aufwand &amp; Schätz-Genauigkeit · jede Karte zieh- &amp; einklappbar</div>
      </div>
      <div class="row" style="gap:6px;flex-wrap:wrap;">
        <button class="btn btn-sm ${statsLayoutEdit ? 'btn-primary' : ''}" id="btn-stats-layout" title="Karten flexibel sortieren & ein-/ausklappen">${icon('sliders', 14)} ${statsLayoutEdit ? 'Fertig' : 'Layout'}</button>
        <button class="btn btn-sm" id="btn-copy-report">${icon('copy', 14)} Bericht (MD)</button>
      </div>
    </div>

    ${statsLayoutEdit ? `
      <div class="banner info" style="margin-bottom:12px;">
        <span><strong>Layout-Modus:</strong> Ziehe Karten am Griff (⋮⋮) an die gewünschte Stelle oder nutze <strong>↑ / ↓</strong>.</span>
        <div class="row" style="gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-xs" id="btn-stats-collapse-all">Alle zu</button>
          <button type="button" class="btn btn-xs" id="btn-stats-expand-all">Alle auf</button>
          <button type="button" class="btn btn-xs" id="btn-stats-reset-layout">Standard</button>
          <button type="button" class="btn btn-xs btn-primary" id="btn-stats-layout-done">Fertig</button>
        </div>
      </div>
    ` : ''}

    <div class="stack" id="stats-cards-stack">
      ${orderedCardsHtml}
    </div>
  `;

  // ---------- Layout, Collapse & Direct Drag-and-Drop Reordering ----------
  root.querySelector('#btn-stats-layout')?.addEventListener('click', () => {
    statsLayoutEdit = !statsLayoutEdit;
    renderStatsView(root, { toast });
  });
  root.querySelector('#btn-stats-layout-done')?.addEventListener('click', () => {
    statsLayoutEdit = false;
    renderStatsView(root, { toast });
  });
  root.querySelector('#btn-stats-collapse-all')?.addEventListener('click', () => {
    const next = {};
    for (const k of DEFAULT_STATS_ORDER) next[k] = true;
    store.state.ui.statsCollapsed = next;
    store.save({ skipSync: true, silent: true });
    renderStatsView(root, { toast });
  });
  root.querySelector('#btn-stats-expand-all')?.addEventListener('click', () => {
    const next = {};
    for (const k of DEFAULT_STATS_ORDER) next[k] = false;
    store.state.ui.statsCollapsed = next;
    store.save({ skipSync: true, silent: true });
    renderStatsView(root, { toast });
  });
  root.querySelector('#btn-stats-reset-layout')?.addEventListener('click', () => {
    store.state.ui.statsOrder = [...DEFAULT_STATS_ORDER];
    store.state.ui.statsCollapsed = { ...DEFAULT_STATS_COLLAPSED };
    store.save({ skipSync: true, silent: true });
    if (toast) toast('Standard-Layout wiederhergestellt.', 'ok');
    renderStatsView(root, { toast });
  });

  root.querySelectorAll('[data-stats-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-stats-toggle');
      if (!store.state.ui.statsCollapsed) store.state.ui.statsCollapsed = { ...DEFAULT_STATS_COLLAPSED };
      store.state.ui.statsCollapsed[key] = !isCollapsed(key);
      store.save({ skipSync: true, silent: true });
      renderStatsView(root, { toast });
    });
  });

  root.querySelectorAll('[data-smod-move]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-smod-move');
      const dir = Number(btn.getAttribute('data-dir'));
      const order = normalizeStatsOrder(store.state.ui.statsOrder);
      const idx = order.indexOf(key);
      const nextIdx = idx + dir;
      if (idx < 0 || nextIdx < 0 || nextIdx >= order.length) return;
      [order[idx], order[nextIdx]] = [order[nextIdx], order[idx]];
      store.state.ui.statsOrder = order;
      store.save({ skipSync: true, silent: true });
      renderStatsView(root, { toast });
    });
  });

  // Always-on Desktop Drag & Drop via Handle (or anywhere on card in Layout mode)
  let draggedStatsKey = null;
  let allowDrag = false;
  root.querySelectorAll('.stats-mod-wrap').forEach((wrap) => {
    const key = wrap.getAttribute('data-stats-mod');
    const handle = wrap.querySelector('.stats-drag-handle');
    handle?.addEventListener('pointerdown', () => { allowDrag = true; });
    wrap.addEventListener('pointerup', () => { allowDrag = false; });

    wrap.addEventListener('dragstart', (e) => {
      if (!statsLayoutEdit && !allowDrag) {
        e.preventDefault();
        return;
      }
      draggedStatsKey = key;
      wrap.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', key);
      }
    });
    wrap.addEventListener('dragend', () => {
      allowDrag = false;
      draggedStatsKey = null;
      wrap.classList.remove('dragging');
      root.querySelectorAll('.stats-mod-wrap').forEach((w) => {
        w.classList.remove('drop-before', 'drop-after');
      });
    });
    wrap.addEventListener('dragover', (e) => {
      if (!draggedStatsKey || draggedStatsKey === key) return;
      e.preventDefault();
      const rect = wrap.getBoundingClientRect();
      const after = (e.clientY - rect.top) > rect.height / 2;
      wrap.classList.toggle('drop-before', !after);
      wrap.classList.toggle('drop-after', after);
    });
    wrap.addEventListener('dragleave', (e) => {
      if (!wrap.contains(e.relatedTarget)) {
        wrap.classList.remove('drop-before', 'drop-after');
      }
    });
    wrap.addEventListener('drop', (e) => {
      e.preventDefault();
      const wasAfter = wrap.classList.contains('drop-after');
      wrap.classList.remove('drop-before', 'drop-after');
      if (!draggedStatsKey || draggedStatsKey === key) return;
      const order = normalizeStatsOrder(store.state.ui.statsOrder);
      const fromIdx = order.indexOf(draggedStatsKey);
      let toIdx = order.indexOf(key);
      if (fromIdx < 0 || toIdx < 0) return;
      order.splice(fromIdx, 1);
      toIdx = order.indexOf(key);
      if (wasAfter) toIdx += 1;
      order.splice(toIdx, 0, draggedStatsKey);
      store.state.ui.statsOrder = order;
      store.save({ skipSync: true, silent: true });
      renderStatsView(root, { toast });
    });
  });

  // ---------- Radar Mute / Unmute & Expand All ----------
  const toggleMuteSignal = (sigId, forceMute = null) => {
    const cur = Array.isArray(store.state.ui.statsMutedSignals) ? [...store.state.ui.statsMutedSignals] : [];
    const exists = cur.includes(sigId);
    const shouldMute = forceMute !== null ? forceMute : !exists;
    const next = shouldMute ? Array.from(new Set([...cur, sigId])) : cur.filter((x) => x !== sigId);
    store.state.ui.statsMutedSignals = next;
    store.save({ skipSync: true, silent: true });
    if (toast) toast(shouldMute ? 'Statistik oben ausgeblendet (unter „Alle Vergleiche“ wieder aktivierbar).' : 'Statistik wieder für oben freigegeben.', 'ok');
    renderStatsView(root, { toast });
  };

  root.querySelectorAll('[data-mute-sig]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleMuteSignal(btn.getAttribute('data-mute-sig'), true);
    });
  });
  root.querySelectorAll('[data-toggle-mute-sig]').forEach((btn) => {
    btn.addEventListener('click', () => {
      toggleMuteSignal(btn.getAttribute('data-toggle-mute-sig'));
    });
  });
  root.querySelector('#btn-radar-unmute-all')?.addEventListener('click', () => {
    store.state.ui.statsMutedSignals = [];
    store.save({ skipSync: true, silent: true });
    if (toast) toast('Alle Vergleiche wieder aktiviert.', 'ok');
    renderStatsView(root, { toast });
  });
  root.querySelector('#btn-radar-toggle-all')?.addEventListener('click', () => {
    radarShowAllOpen = !radarShowAllOpen;
    renderStatsView(root, { toast });
  });

  // ---------- Workload Basis, Anki Toggle, History, Subjects, Anki & Report ----------
  root.querySelector('#btn-wl-toggle-anki')?.addEventListener('click', () => {
    store.state.ui.burndownIncludeAnki = !store.state.ui.burndownIncludeAnki;
    store.save({ skipSync: true, silent: true });
    renderStatsView(root, { toast });
  });

  root.querySelectorAll('[data-wl-basis]').forEach((btn) => {
    btn.addEventListener('click', () => {
      workloadBasisOverride = btn.getAttribute('data-wl-basis');
      renderStatsView(root, { toast });
    });
  });

  root.querySelector('#btn-copy-report')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(store.buildMarkdownStudyReport(today));
      if (toast) toast('Studienbericht (Markdown) kopiert.', 'ok');
    } catch {
      if (toast) toast('Kopieren fehlgeschlagen.', 'err');
    }
  });

  root.querySelectorAll('[data-hr]').forEach((btn) => {
    btn.addEventListener('click', () => {
      historyRange = Number(btn.getAttribute('data-hr'));
      renderStatsView(root, { toast });
    });
  });

  root.querySelectorAll('[data-subj-days]').forEach((btn) => {
    btn.addEventListener('click', () => {
      subjectRangeDays = Number(btn.getAttribute('data-subj-days')) || 0;
      renderStatsView(root, { toast });
    });
  });

  root.querySelector('#btn-subj-uni')?.addEventListener('click', () => {
    includeUniInSubject = !includeUniInSubject;
    renderStatsView(root, { toast });
  });

  root.querySelectorAll('[data-anki-gm]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ankiGraphMode = btn.getAttribute('data-anki-gm') || 'all';
      renderStatsView(root, { toast });
    });
  });

  root.querySelectorAll('[data-anki-rng]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ankiGraphRange = btn.getAttribute('data-anki-rng') || '7d';
      renderStatsView(root, { toast });
    });
  });

  root.querySelector('#btn-apply-anki-pace')?.addEventListener('click', () => {
    if (!ps) return;
    if (ps.secNewReal >= 5) store.state.anki.secNew = ps.secNewReal;
    if (ps.secLearnReal >= 5) store.state.anki.secLearn = ps.secLearnReal;
    if (ps.secRevReal >= 5) store.state.anki.secReview = ps.secRevReal;
    store.state.anki.updatedAt = Date.now();
    store.save();
    if (toast) toast('Echte Anki-Antwortzeiten als Schätzgewicht übernommen.', 'ok');
    renderStatsView(root, { toast });
  });

  bindChartTooltips(root);
}
