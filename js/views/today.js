// Tab 1: "Heute" – Hero Daily Checklist at top + Automatic Lecture Attendance (-> Vorlesung/Produktiv) + Clean Monochrome Fokus-Tracker

import {
  store,
  toDateStr,
  toTimeStr,
  addDays,
  fmtMin,
  fmtHours,
  fmtDateDE,
  fmtDateShort,
  pad2,
  WEEKDAYS_DE,
  parseDateStr,
  compareIds,
  DEFAULT_TODAY_ORDER,
  normalizeTodayOrder,
  escapeHtml as esc
} from '../store.js';
import {
  reconcileBacklogStatus,
  getAutopilotSuggestions,
  acceptAutopilotSuggestion,
  dismissAutopilotSuggestion,
  getChecklistForDay,
  addChecklistItem,
  toggleChecklistItem,
  deleteChecklistItem,
  moveChecklistItemToDate,
  estimateChecklistItemMinutes,
  inferMetaFromChecklistItem,
  getWeekAheadImpact,
  getUnfinishedFromYesterday,
  rolloverYesterdayToToday,
  getDayLectures,
  getDayUniSummaryLabel,
  setLectureAttendance,
  syncDayLecturesToProductive
} from '../checklist.js';
import {
  getAnkiLoadSummary,
  getAnkiReviewAnalytics,
  buildAnkiTimelineSeries,
  syncAnkiConnect,
  syncDayAnkiFromRevlog,
  setManualAnki,
  toggleExcludedAnkiDeck
} from '../anki.js';
import {
  renderDailyRingSVG,
  renderMiniRingSVG,
  renderDayTimelineSVG,
  renderRestOfDaySVG,
  renderTimerProjectionSVG,
  renderCaffeineCurveSVG,
  renderAnkiSyncChartSVG,
  renderWeeklyBurndownSVG,
  bindChartTooltips
} from '../charts.js';
import { computeWeeklyRemainingWorkload } from '../stats-analytics.js';
import { icon } from '../icons.js';

let lastEntryFeedback = '';
let selectedTimerMode = 'countdown';
let selectedTimerKind = 'l';
let selectedTimerMin = 45;
let activeTimerTick = null;
let layoutEditMode = false;
let todayAnkiRange = '7d';

const TODAY_SECTION_LABELS = {
  ring: 'Tagesring',
  checklist: 'Heutige Aufgaben',
  burndown: 'Wochen-Burn-Down',
  anki: 'Anki heute & Details',
  lectures: 'Heutige Vorlesungen',
  autopilot: 'Nacharbeit erkannt',
  live_quote: 'Live-Wachzeit-Quote',
  entry: 'Neuer Zeit-Eintrag',
  caffeine: 'Koffein',
  wake: 'Aufwachen & Einschlafen',
  recent: 'Letzte Einträge',
  timer: 'Fokus-Timer'
};

function fmtHMS(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${pad2(h)}:${pad2(m)}:${pad2(sec)}` : `${pad2(m)}:${pad2(sec)}`;
}

export function renderTodayView(root, ctx) {
  const { toast, navigate, openModal, closeModal, promptLogFromChecklist } = ctx;
  if (activeTimerTick) {
    clearTimeout(activeTimerTick);
    activeTimerTick = null;
  }

  const now = new Date();
  const today = toDateStr(now);
  const tomorrow = addDays(today, 1);
  reconcileBacklogStatus({ todayStr: today });

  // Sync today's attended live lectures automatically to Vorlesung/Produktiv (p) & real Anki revlog time to Anki (a)
  let autoSynced = false;
  if (store.state.autoLogLectures) {
    if (syncDayLecturesToProductive(today, { save: false }).changed) autoSynced = true;
  }
  if (syncDayAnkiFromRevlog(today, { save: false }).changed) autoSynced = true;
  if (autoSynced) store.save({ silent: true });

  const ui = store.state.ui;
  const day = store.getDayBreakdown(today);
  const isRest = store.isRestDay(today);
  const goal = store.getGoalForDay(today);
  const pct = goal > 0 ? Math.round((day.learnTotal / goal) * 100) : 100;
  const streaks = store.getStreakStats(today);
  const live = store.getLiveRatio(today, now);
  const todayEntries = store.getEntriesForDate(today);
  const todayCafItems = store.state.cf.filter((x) => x.d === today);
  const caf = ui.d_caf
    ? store.getCaffeineTodaySummary(now)
    : {
        todayMg: todayCafItems.reduce((s, x) => s + (Number(x.mg) || 0), 0),
        currentMg: store.getCaffeineAtMs(now.getTime()),
        todayItems: todayCafItems
      };
  const anki = getAnkiLoadSummary();
  const ankiRev = ui.d_anki_card ? getAnkiReviewAnalytics(today) : null;
  const todayAnkiTimeline = ui.d_anki_card ? buildAnkiTimelineSeries({ range: todayAnkiRange, nowMs: now.getTime() }) : null;
  const hasTodayAnkiTimeline = Boolean(todayAnkiTimeline && (todayAnkiTimeline.points.length > 0 || todayAnkiTimeline.dailyBars.some((b) => b.cardsDone > 0)));
  const calibratedCatalog = store.getCalibratedTaskCatalog();
  const minDailyAnki = Math.max(10, Number(store.state.anki.minDailyAnkiMin) || 30);
  const ankiSyncedToday = Boolean(anki.lastSyncAt && toDateStr(new Date(anki.lastSyncAt)) === today);
  const ankiDoneToday = store.isAnkiDoneDay(today, anki.totalDue, { syncedToday: ankiSyncedToday });
  const timerStatus = store.getTimerStatus();
  if (timerStatus) ui.tdt = true;

  // Today's checklist & lectures (includes dynamic daily Anki check-off)
  const todayItems = getChecklistForDay(today);
  const openTodayCount = todayItems.filter((x) => !x.done).length;
  const doneCount = todayItems.filter((x) => x.done).length + (ankiDoneToday ? 1 : 0);
  const totalCheckCount = todayItems.length + 1;
  const checkPct = totalCheckCount ? Math.round((doneCount / totalCheckCount) * 100) : 0;
  const yesterdayOpen = getUnfinishedFromYesterday(today);
  const tomorrowItems = getChecklistForDay(tomorrow);
  const weekImpact = getWeekAheadImpact(today);
  const autoOpenAhead = openTodayCount <= 1;

  const todayLectures = getDayLectures(today, now);
  const attendedLectures = todayLectures.filter((l) => l.attended);
  const attendedMin = attendedLectures.reduce((s, l) => s + l.durationMin, 0);
  const dayNote = store.state.dayNotes?.[today] || getDayUniSummaryLabel(today, todayLectures);
  const wdUpper = WEEKDAYS_DE[parseDateStr(today).getDay()].toUpperCase();
  const autopilot = getAutopilotSuggestions(now);
  const load7 = store.getLoadSummary7d(today);

  const moduleOptions = Object.values(store.state.modules)
    .map((m) => `<option value="${esc(m.id)}">${esc(m.shortName)}</option>`)
    .join('');

  const wake14 = [];
  let missingWakes = 0;
  for (let i = 0; i < 14; i++) {
    const d = addDays(today, -i);
    const w = store.state.w[d] || '';
    if (!w) missingWakes++;
    if (ui.d_wake) wake14.push({ d, w, sx: store.state.sx[d] || '' });
  }

  const recentEntriesCount = Math.min(30, store.state.e.length);
  const recentEntries = ui.d_ent
    ? [...store.state.e]
        .sort((a, b) => (b.d + (b.t || '')).localeCompare(a.d + (a.t || '')) || compareIds(b.id, a.id))
        .slice(0, 30)
    : [];
  const countingByDate = {};
  if (ui.d_ent) {
    for (const x of recentEntries) {
      if (!countingByDate[x.d]) countingByDate[x.d] = store.getDayBreakdown(x.d).countingIds;
    }
  }

  const recentCaf = ui.d_caf
    ? [...store.state.cf]
        .sort((a, b) => (b.d + (b.t || '')).localeCompare(a.d + (a.t || '')) || compareIds(b.id, a.id))
        .slice(0, 20)
    : [];

  const timerProj = timerStatus ? renderTimerProjectionSVG(live, timerStatus) : null;
  const todayOrder = normalizeTodayOrder(store.state.ui?.todayOrder);
  const liveOpen = ui.d_live !== false;
  const burndownOpen = ui.d_burndown !== false;
  const todayWl = computeWeeklyRemainingWorkload({ nowDate: now });
  const todayWlTot = Math.max(1, todayWl.totalExpectedMin);
  const todayWlPctDone = (todayWl.totalDoneMin / todayWlTot) * 100;
  const todayWlPctSched = (todayWl.totalScheduledOpenMin / todayWlTot) * 100;
  const todayWlPctUnsched = (todayWl.unscheduledPensumMin / todayWlTot) * 100;
  const todayWlPctAnki = (todayWl.totalAnkiRemainingMin / todayWlTot) * 100;

  const sections = {
    ring: `
      <section class="card">
        <div class="card-header">
          <h2 class="card-title">${icon('target', 15)} Tagesring</h2>
          <div class="row" style="gap:6px;">
            <button class="btn btn-xs ${isRest ? 'btn-primary' : ''}" id="btn-toggle-rest" title="Schützt deine Serie an Ruhe- oder Reset-Tagen">${isRest ? 'Ruhetag aktiv' : 'Ruhetag'}</button>
            ${day.learnTotal >= goal ? '<span class="pill gold">Ziel erreicht</span>' : `<span class="pill learn">${pct} %</span>`}
          </div>
        </div>
        <div class="hero-grid">
          <div class="ring-wrap">
            ${renderDailyRingSVG(day.learnTotal, goal)}
            <div class="ring-center">
              <div class="ring-value" style="${day.learnTotal >= goal ? 'color:var(--gold)' : ''}">${fmtMin(day.learnTotal)}</div>
              <div class="ring-sub">von ${fmtMin(goal)}</div>
            </div>
          </div>
          <div class="kpi-grid">
            <div class="kpi-box">
              <div class="kpi-label">Serie</div>
              <div class="kpi-val gold">${streaks.current} ${streaks.current === 1 ? 'Tag' : 'Tage'}</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">Davon Anki</div>
              <div class="kpi-val anki">${fmtMin(day.a)}</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">Vorlesung / Prod.</div>
              <div class="kpi-val prod">${fmtMin(day.p)}</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">Zusammen</div>
              <div class="kpi-val both">${fmtMin(day.total)}</div>
            </div>
          </div>
        </div>
      </section>
    `,

    checklist: `
      <section class="checklist-section">
        <div class="day-divider is-today" style="padding-top:0;">
          <div class="day-divider-left">
            <span class="day-divider-title">${wdUpper}, ${fmtDateShort(today)} (HEUTE)</span>
            ${dayNote ? `<span class="day-divider-meta">| ${esc(dayNote)}</span>` : ''}
          </div>
          <div class="row" style="gap:8px;">
            <span class="pill ${doneCount === totalCheckCount && totalCheckCount > 0 ? 'kit' : ''}">${doneCount} / ${totalCheckCount} erledigt</span>
          </div>
        </div>

        ${totalCheckCount ? `
          <div class="progress-track" style="margin-bottom:12px;">
            <div class="progress-fill green" style="width:${checkPct}%;"></div>
          </div>
        ` : ''}

        ${yesterdayOpen.length ? `
          <div class="banner info" style="margin-bottom:10px;">
            <span><strong>${yesterdayOpen.length}</strong> offene${yesterdayOpen.length === 1 ? 'r Punkt' : ' Punkte'} von gestern (${esc(yesterdayOpen[0].title)}${yesterdayOpen.length > 1 ? ` +${yesterdayOpen.length - 1}` : ''})</span>
            <button class="btn btn-xs btn-primary" id="btn-rollover">Auf heute schieben</button>
          </div>
        ` : ''}

        <div class="check-list">
          ${todayItems.map((it) => {
            const est = estimateChecklistItemMinutes(it, calibratedCatalog);
            const logged = Math.max(0, Number(it.loggedMin) || 0);
            const remEst = logged > 0 && est > logged ? est - logged : est;
            return `
            <div class="check-item ${it.done ? 'done' : ''}">
              <div class="check-item-main" data-chk-toggle="${esc(it.id)}">
                <span class="check-box">${it.done ? icon('check', 12) : ''}</span>
                <div class="row" style="gap:8px;flex:1;">
                  ${it.timeLabel ? `<span class="check-time">${esc(it.timeLabel)}</span>` : ''}
                  <span class="check-text">${esc(it.title)}</span>
                  ${logged > 0 ? `<span class="pill learn mono" title="Bereits teilgeloggte Lernzeit">${!it.done && est > 0 && logged < est ? `${logged}m / ~${est}m` : `${logged}m geloggt`}</span>` : ''}
                  ${it.kind === 'a' ? '<span class="pill anki">Anki</span>' : ''}
                  ${it.pulledFromDate && it.pulledFromDate > today ? `<span class="pill kit" title="Vorgezogen von ${fmtDateShort(it.pulledFromDate)}">Vorgezogen</span>` : ''}
                </div>
              </div>
              <div class="check-actions">
                ${!it.done ? `<button class="btn btn-xs" data-chk-partial="${esc(it.id)}" title="Teilzeit loggen (Aufgabe bleibt offen)">+ Zeit</button>` : ''}
                <span class="desktop-only" style="gap:4px;align-items:center;">
                  ${!it.done ? `<button class="btn btn-xs btn-ghost" data-chk-tomorrow="${esc(it.id)}" title="Auf morgen verschieben">${icon('arrowRight', 12)}</button>` : ''}
                  ${!it.done ? `<button class="btn btn-xs btn-ghost" data-chk-timer="${esc(it.id)}" data-kind="${esc(it.kind)}" data-dur="${remEst || 45}" title="Mit Timer starten (~${remEst || 45} min)">${icon('play', 12)}</button>` : ''}
                  <button class="btn btn-xs btn-ghost" data-chk-del="${esc(it.id)}" title="Entfernen">${icon('x', 13)}</button>
                </span>
                <button type="button" class="btn btn-xs btn-ghost mobile-only" data-chk-menu="${esc(it.id)}" data-dur="${remEst || 45}" aria-label="Aktionen">•••</button>
              </div>
            </div>
          `;
          }).join('') || `
            <div class="small muted" style="padding:10px 4px;">
              Noch keine Punkte für heute. Füge unten schnell Aufgaben hinzu, plane im <strong>Wochenplan</strong> oder nutze <strong>KI-Planer</strong>.
            </div>
          `}
        </div>

        <!-- Quick-Add for Today -->
        <form id="today-chk-form" class="row" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border);">
          <input type="text" id="tchk-time" class="input mono" style="width:118px;" placeholder="Zeit (opt.)" />
          <input type="text" id="tchk-title" class="input" style="flex:1;min-width:180px;" placeholder="Aufgabe für heute hinzufügen (z. B. HM: 1 VL-Video schauen)..." required />
          <button type="submit" class="btn btn-primary btn-sm">${icon('plus', 14)} Hinzufügen</button>
        </form>

        ${(weekImpact.candidates.length || weekImpact.boughtForwardMin > 0) ? `
          <details style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);" ${autoOpenAhead ? 'open' : ''}>
            <summary class="row-between" style="cursor:pointer;gap:8px;list-style:none;">
              <div class="row" style="gap:7px;">
                <span class="xs mono" style="font-weight:700;letter-spacing:0.04em;color:var(--text);">VORARBEITEN-HEBEL (${esc(weekImpact.horizonLabel || 'NÄCHSTE 5 TAGE')})</span>
                ${weekImpact.boughtForwardMin > 0 ? `<span class="pill kit">+${fmtMin(weekImpact.boughtForwardMin)} vorgearbeitet</span>` : ''}
              </div>
              <span class="xs muted mono">
                ${weekImpact.restWeekOpenCount > 0 ? `Offen: ~${fmtMin(weekImpact.restWeekOpenMin)} (${weekImpact.restWeekOpenCount}) ▾` : 'Alles voraus frei! ▾'}
              </span>
            </summary>
            <div style="margin-top:8px;">
              ${weekImpact.todayOpenMin > 0 && weekImpact.restWeekOpenMin > 0 ? `
                <div class="xs muted" style="margin-bottom:8px;">
                  Wenn du heute alles abhakst (${fmtMin(weekImpact.todayOpenMin)}), erledigst du <strong style="color:var(--kit);">${Math.round((weekImpact.todayOpenMin / (weekImpact.todayOpenMin + weekImpact.restWeekOpenMin)) * 100)} %</strong> deines Pensums der nächsten Tage.
                </div>
              ` : ''}
              ${weekImpact.candidates.length ? `
                <div class="entry-list">
                  ${weekImpact.candidates.map((c) => `
                    <div class="entry-row" style="padding:7px 10px;">
                      <div style="min-width:0;flex:1;">
                        <div class="small" style="font-weight:580;">${esc(c.title)} <span class="xs soft mono">~${fmtMin(c.estMin)}</span></div>
                        <div class="xs" style="color:${c.freesWholeDay ? 'var(--kit)' : 'var(--text-muted)'};margin-top:2px;">
                          Wenn heute vorgezogen → <strong>${esc(c.impactText)}</strong>
                        </div>
                      </div>
                      <button class="btn btn-xs" data-pull-today="${esc(c.id)}" title="Auf heute vorziehen">${icon('arrowLeft', 12)} Vorziehen</button>
                    </div>
                  `).join('')}
                </div>
              ` : ''}
            </div>
          </details>
        ` : tomorrowItems.length ? `
          <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);">
            <div class="xs soft" style="margin-bottom:4px;font-family:var(--mono);">MORGEN (${fmtDateShort(tomorrow)}) · ${tomorrowItems.length} ${tomorrowItems.length === 1 ? 'PUNKT' : 'PUNKTE'}</div>
            <div class="xs muted">${tomorrowItems.slice(0, 3).map((x) => `${x.timeLabel ? `${esc(x.timeLabel)}: ` : ''}${esc(x.title)}`).join(' · ')}${tomorrowItems.length > 3 ? ` (+${tomorrowItems.length - 3})` : ''}</div>
          </div>
        ` : ''}
      </section>
    `,

    anki: `
      <section class="card ${ui.d_anki_card ? '' : 'collapsed'}" data-collapse="d_anki_card" id="anki-detail-card" style="padding:12px 14px;">
        <div class="check-item ${ankiDoneToday ? 'done' : ''}" style="background:var(--bg-soft);border-color:${ankiDoneToday ? 'rgba(16,185,129,0.3)' : 'rgba(244,114,182,0.28)'};">
          <div class="check-item-main" id="anki-row-toggle" title="Anki für heute abhaken (auch wenn noch Karten übrig sind)">
            <span class="check-box">${ankiDoneToday ? icon('check', 12) : ''}</span>
            <div style="min-width:0;flex:1;">
              <div class="row" style="gap:6px;">
                <span class="pill anki">Anki heute</span>
                <span class="check-text" style="font-size:0.88rem;">
                  ${ankiDoneToday
                    ? `Für heute erledigt${day.a > 0 ? ` (${fmtMin(day.a)} geloggt)` : ''}${anki.totalDue > 0 ? ` · ${anki.totalDue} Karten für später` : ''}`
                    : anki.totalDue > 0
                      ? `${anki.totalDue} fällige Karten (alle ~${anki.estMinutes} min · Teilpensum ok)`
                      : (ankiSyncedToday ? '0 fällige Karten' : `Noch kein Sync heute (Puffer ~${minDailyAnki} min)`)}
                </span>
              </div>
              <div class="xs muted mono" style="margin-top:3px;">
                <span class="anki-dot blue"></span>${anki.totalNew} · <span class="anki-dot red"></span>${anki.totalLearn} · <span class="anki-dot green"></span>${anki.totalReview}
                ${day.a > 0 ? ` · heute geloggt: ${fmtMin(day.a)}` : ''}
                ${anki.lastSyncAt ? ` · Sync ${toTimeStr(new Date(anki.lastSyncAt))}` : ''}
              </div>
            </div>
          </div>
          <div class="check-actions">
            <button class="btn btn-xs desktop-only" id="btn-anki-row-sync" title="AnkiConnect jetzt abfragen">${icon('refresh', 12)} Sync</button>
            <button class="btn btn-xs btn-ghost mobile-only" id="btn-anki-mobile-hint" title="AnkiConnect läuft am Laptop">Laptop-Sync</button>
            <button class="btn btn-xs" id="btn-anki-row-log" title="Zwischenzeit loggen (ohne für heute abzuhaken)">+ Zeit</button>
            <button class="btn btn-xs btn-ghost" id="btn-anki-open-details" title="Anki-Stapel & manuelle Eingabe auf-/zuklappen">${icon('layers', 12)} ${ui.d_anki_card ? '▾' : '▸'}</button>
          </div>
        </div>
        <div class="collapsible-body" style="margin-top:${ui.d_anki_card ? '12px' : '0'};">
          ${ui.d_anki_card ? `
            <div class="row-between" style="margin-bottom:10px;">
              <div class="row xs mono" style="gap:10px;">
                <span><span class="anki-dot blue"></span>Neu: ${anki.totalNew}</span>
                <span><span class="anki-dot red"></span>Rot: ${anki.totalLearn}</span>
                <span><span class="anki-dot green"></span>Grün: ${anki.totalReview}</span>
              </div>
              <div class="row" style="gap:6px;">
                <button class="btn btn-xs desktop-only" id="btn-anki-sync">${icon('refresh', 12)} Sync</button>
                <span class="xs soft mobile-only">Sync am Laptop mit Anki</span>
                <button class="btn btn-xs btn-primary" id="btn-anki-timer">${icon('play', 11)} Start</button>
              </div>
            </div>

            ${ankiRev && ankiRev.todayCards > 0 ? `
              <div style="margin-bottom:10px;padding:7px 10px;border-radius:var(--radius-xs);background:var(--bg-soft);border:1px solid var(--border);">
                <div class="xs mono" style="color:var(--anki);font-weight:640;">
                  Heute in Anki geschafft: ${fmtMin(ankiRev.todayMin)} (${ankiRev.todayCards} Karten)
                </div>
                <div class="xs muted" style="margin-top:3px;">
                  ${ankiRev.todayDecks.slice(0, 6).map((d) => `${esc(d.name)} <strong>${fmtMin(d.min)}</strong> (${d.cards})`).join(' · ')}
                </div>
              </div>
            ` : ''}

            ${anki.decks.length ? `
              <div class="entry-list" style="margin-bottom:10px;">
                ${anki.decks.slice(0, 8).map((d) => `
                  <div class="entry-row" style="padding:6px 10px;">
                    <span class="small">${d.group ? `<span class="xs soft">${esc(d.group)} / </span>` : ''}${esc(d.name)}</span>
                    <div class="row" style="gap:6px;flex-wrap:nowrap;">
                      <span class="xs mono muted"><span class="anki-dot blue"></span>${d.newCards} · <span class="anki-dot red"></span>${d.learnCards || 0} · <span class="anki-dot green"></span>${d.reviewCards}</span>
                      <button class="btn btn-xs btn-ghost" data-anki-hide="${esc(d.fullName || d.name)}" title="Stapel aus Zählung ausblenden">${icon('x', 11)}</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : ''}

            ${hasTodayAnkiTimeline ? `
              <div style="margin-bottom:10px;">
                <div class="row-between xs soft" style="margin-bottom:6px;gap:6px;flex-wrap:wrap;">
                  <span>Anki-Verlauf (Zeitachse · inkl. 04:00 &amp; AnkiDroid)</span>
                  <div class="segmented">
                    <button type="button" data-today-anki-rng="1d" class="${todayAnkiRange === '1d' ? 'active' : ''}">Heute</button>
                    <button type="button" data-today-anki-rng="7d" class="${todayAnkiRange === '7d' ? 'active' : ''}">7T</button>
                    <button type="button" data-today-anki-rng="14d" class="${todayAnkiRange === '14d' ? 'active' : ''}">14T</button>
                    <button type="button" data-today-anki-rng="30d" class="${todayAnkiRange === '30d' ? 'active' : ''}">30T</button>
                  </div>
                </div>
                <div class="chart-box">${renderAnkiSyncChartSVG(todayAnkiTimeline, { mode: 'all', compact: true })}</div>
                <div class="chart-tooltip">Tippe auf einen Punkt oder Balken für Fällig- &amp; AnkiDroid-Zahlen.</div>
              </div>
            ` : ''}

            ${anki.hasLegacyDecks ? `
              <div class="xs soft" style="margin-bottom:8px;">
                Tipp: Bei geöffnetem Anki einmal <strong>Sync</strong> klicken, um Übergruppen automatisch zu trennen — oder Übergruppe per <strong>×</strong> ausblenden.
              </div>
            ` : ''}

            ${(anki.excludedDecks || []).length ? `
              <div class="chip-row" style="margin-bottom:10px;">
                ${anki.excludedDecks.map((name) => `
                  <button class="chip" data-anki-unhide="${esc(name)}" title="Wieder einblenden">Ausgeblendet: ${esc(name)} ↺</button>
                `).join('')}
              </div>
            ` : ''}

            <div class="row" style="align-items:flex-end;">
              <div class="field" style="flex:1;min-width:68px;">
                <label><span class="anki-dot blue"></span>Neu (${anki.weights.secNew}s)</label>
                <input type="number" min="0" class="input mono" id="anki-m-new" value="${anki.totalNew}" />
              </div>
              <div class="field" style="flex:1;min-width:68px;">
                <label><span class="anki-dot red"></span>Rot (${anki.weights.secLearn}s)</label>
                <input type="number" min="0" class="input mono" id="anki-m-learn" value="${anki.totalLearn}" />
              </div>
              <div class="field" style="flex:1;min-width:68px;">
                <label><span class="anki-dot green"></span>Grün (${anki.weights.secReview}s)</label>
                <input type="number" min="0" class="input mono" id="anki-m-rev" value="${anki.totalReview}" />
              </div>
              <button class="btn btn-sm" id="btn-anki-manual-save">OK</button>
            </div>
          ` : ''}
        </div>
      </section>
    `,

    lectures: `
      <section class="card">
        <div class="card-header">
          <h2 class="card-title">${icon('building', 15)} Heutige Vorlesungen</h2>
          ${attendedMin > 0 ? `<span class="pill prod">${attendedLectures.length} besucht · ${fmtMin(attendedMin)}</span>` : '<span class="pill">0 min gebucht</span>'}
        </div>
        ${todayLectures.length ? `
          <div class="entry-list">
            ${todayLectures.map((l) => `
              <div class="lecture-row ${l.mode === 'video' ? 'video-mode' : ''} ${l.cancelled || l.override === 'skipped' ? 'skipped' : ''}">
                <div>
                  <div style="font-weight:600;font-size:0.88rem;" class="${l.cancelled ? 'strike' : ''}">${esc(l.shortName)}</div>
                  <div class="xs muted mono">${l.start}–${l.end} · ${l.durationMin} min${l.cancelled ? ' · Fällt aus' : l.mode === 'video' ? ' · Video-Regel' : l.typeOverride === 'exercise' ? ' · Übung' : ''}${l.hasSlotRule ? ' · Slot-Regel' : ''}${l.location ? ` · ${esc(l.location)}` : ''}</div>
                </div>
                <div class="row" style="gap:5px;flex-wrap:nowrap;">
                  ${!l.cancelled ? `
                    <button class="btn btn-xs ${l.attended ? 'btn-primary' : ''}" data-lec-att="${esc(l.uid)}" data-next="${l.attended ? 'skipped' : 'attended'}">
                      ${l.attended ? `${icon('check', 12)} Besucht` : 'Als besucht'}
                    </button>
                  ` : '<span class="pill danger">Fällt aus</span>'}
                </div>
              </div>
            `).join('')}
          </div>
          <div class="xs soft" style="margin-top:8px;">
            Besuchte Live-Vorlesungen werden automatisch als <strong>Vorlesung / Produktiv</strong> gezählt.
          </div>
        ` : `
          <div class="small muted">Heute keine Termine im Stundenplan. ${!store.state.icsRaw ? 'Lade deine .ics-Datei unter Wochenplan oder Einstellungen.' : ''}</div>
        `}
      </section>
    `,

    autopilot: autopilot.length ? `
      <section class="card" style="padding:12px 16px;">
        <div class="row-between" style="margin-bottom:8px;">
          <span class="small" style="font-weight:620;">${icon('refresh', 14)} Nacharbeit erkannt (${autopilot.length})</span>
          ${autopilot.length > 1 ? '<button class="btn btn-xs btn-primary" id="btn-ap-all">Alle in Rückstand</button>' : ''}
        </div>
        <div class="entry-list">
          ${autopilot.map((s, idx) => `
            <div class="entry-row" style="padding:7px 10px;">
              <div>
                <div class="small" style="font-weight:560;">${esc(s.title)}</div>
                <div class="xs soft">${esc(s.reason)} · ~${fmtMin(s.estMin)}</div>
              </div>
              <div class="row" style="gap:5px;flex-wrap:nowrap;">
                <button class="btn btn-xs btn-primary" data-ap-accept="${idx}">+ Rückstand</button>
                <button class="btn btn-xs btn-ghost" data-ap-dismiss="${esc(s.uid)}" title="Ignorieren">${icon('x', 13)}</button>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    ` : (layoutEditMode ? `
      <section class="card" style="padding:10px 14px;opacity:0.7;">
        <div class="xs muted">${icon('refresh', 13)} Nacharbeit erkannt (erscheint automatisch nach beendeten Vorlesungen)</div>
      </section>
    ` : ''),

    burndown: `
      <section class="card ${burndownOpen ? '' : 'collapsed'}" data-collapse="d_burndown" id="today-burndown-card">
        <button class="collapsible-header" data-toggle="d_burndown">
          <h2 class="card-title">
            ${icon('chart', 15)} Wochen-Burn-Down
            <span class="pill ${todayWl.totalRemainingMin === 0 ? 'kit' : 'learn'} mono">${todayWl.completionPct} % · noch ~${fmtHours(todayWl.totalRemainingMin)}</span>
          </h2>
          <span class="chevron">${icon('chevron', 16)}</span>
        </button>
        <div class="collapsible-body">
          ${burndownOpen ? `
            <div class="row-between" style="gap:10px;margin-bottom:10px;flex-wrap:wrap;">
              <div class="row" style="gap:10px;align-items:center;min-width:0;">
                ${renderMiniRingSVG(todayWl.completionPct, todayWl.completionPct >= 90 ? 'var(--kit)' : 'var(--learn)', {
                  size: 56, stroke: 6, centerTop: `${todayWl.completionPct}%`, centerSub: ''
                })}
                <div style="min-width:0;">
                  <div class="small" style="font-weight:640;">
                    <span style="color:var(--kit);">${fmtHours(todayWl.totalDoneMin)}</span>
                    <span class="muted"> / ${fmtHours(todayWl.totalExpectedMin)} Soll abgehakt</span>
                  </div>
                  <div class="xs muted">
                    Noch ~<strong>${fmtHours(todayWl.totalRemainingMin)}</strong> (~${fmtMin(todayWl.neededPerDayMin)}/Tag) · real ${fmtMin(todayWl.totalRealLoggedMin)}
                  </div>
                </div>
              </div>
              <div class="row" style="gap:6px;flex-shrink:0;">
                <button type="button" class="btn btn-xs ${todayWl.includeAnki ? 'btn-primary' : ''}" id="btn-today-wl-anki" title="Anki-Puffer im Burn-Down ein- oder ausschalten">
                  ${todayWl.includeAnki ? '✓ Anki drin' : '+ Anki'}
                </button>
                <button type="button" class="btn btn-xs" id="btn-today-wl-stats" title="Details in Statistik öffnen">Statistik</button>
              </div>
            </div>

            <div class="progress-stack" style="height:7px;margin-bottom:8px;">
              ${todayWlPctDone > 0 ? `<div class="progress-seg" style="width:${todayWlPctDone.toFixed(1)}%;background:var(--kit);"></div>` : ''}
              ${todayWlPctSched > 0 ? `<div class="progress-seg" style="width:${todayWlPctSched.toFixed(1)}%;background:var(--learn);"></div>` : ''}
              ${todayWlPctUnsched > 0 ? `<div class="progress-seg" style="width:${todayWlPctUnsched.toFixed(1)}%;background:var(--purple);"></div>` : ''}
              ${todayWlPctAnki > 0 ? `<div class="progress-seg" style="width:${todayWlPctAnki.toFixed(1)}%;background:var(--anki);"></div>` : ''}
            </div>

            <div class="row-between xs soft" style="margin-bottom:4px;gap:6px;flex-wrap:wrap;">
              <span>Rest-Pensum Mo → So${todayWl.includeAnki ? ' · inkl. Anki' : ' · ohne Anki'}</span>
              <div class="row" style="gap:10px;">
                <span class="legend-item"><span class="legend-dot" style="background:var(--learn)"></span>Restberg</span>
                <span class="legend-item"><span class="legend-dot" style="background:var(--purple)"></span>Prognose</span>
                <span class="legend-item"><span class="legend-dot" style="background:var(--text-soft)"></span>Ideal</span>
              </div>
            </div>
            <div class="chart-box">${renderWeeklyBurndownSVG(todayWl, { compact: true })}</div>
            <div class="chart-tooltip">Tippe auf einen Tag für abgehakte Soll-Stunden &amp; Restberg.</div>
          ` : ''}
        </div>
      </section>
    `,

    live_quote: `
      <section class="card ${liveOpen ? '' : 'collapsed'}" data-collapse="d_live">
        <button class="collapsible-header" data-toggle="d_live">
          <h2 class="card-title">
            ${icon('clock', 15)} Live-Wachzeit-Quote
            ${live.hasWake
              ? `<span class="pill kit" id="live-awake-badge">Wach: ${fmtMin(live.span.elapsedMin)}</span>`
              : '<span class="pill prod">Aufwachzeit fehlt</span>'}
          </h2>
          <span class="chevron">${icon('chevron', 16)}</span>
        </button>
        <div class="collapsible-body">
          ${liveOpen ? `
            <div id="live-quote-area">
              ${live.hasWake ? `
                <div class="grid-3" style="margin-bottom:10px;">
                  <div class="kpi-box">
                    <div class="kpi-label">Lernen</div>
                    <div class="kpi-val learn" id="lq-learn">${live.learnPct.toFixed(1)} %</div>
                    <div class="xs muted">Prognose: ${live.endLearnPct.toFixed(1)} %</div>
                  </div>
                  <div class="kpi-box">
                    <div class="kpi-label">Vorlesung</div>
                    <div class="kpi-val prod" id="lq-prod">${live.prodPct.toFixed(1)} %</div>
                    <div class="xs muted">Prognose: ${live.endProdPct.toFixed(1)} %</div>
                  </div>
                  <div class="kpi-box">
                    <div class="kpi-label">Zusammen</div>
                    <div class="kpi-val both" id="lq-both">${live.bothPct.toFixed(1)} %</div>
                    <div class="xs muted">bis ${live.span.sleepStr}: ${live.endBothPct.toFixed(1)} %</div>
                  </div>
                </div>
                <div class="xs muted" style="margin-bottom:4px;">Tages-Zeitachse (${live.span.wakeStr}–${live.span.sleepStr}):</div>
                <div class="chart-box" style="margin-bottom:8px;">${renderDayTimelineSVG({ span: live.span, lectures: todayLectures, entries: todayEntries, caffeine: caf.todayItems })}</div>
                <div class="xs muted" style="margin-bottom:4px;">Rest des Tages (Prognose):</div>
                <div class="chart-box">${renderRestOfDaySVG(live)}</div>
                <div class="legend" style="margin-top:4px;">
                  <span class="legend-item"><span class="legend-dot" style="background:var(--both)"></span>Zusammen</span>
                  <span class="legend-item"><span class="legend-dot" style="background:var(--learn)"></span>Lernen</span>
                  <span class="legend-item"><span class="legend-dot" style="background:var(--anki)"></span>Anki</span>
                  <span class="legend-item"><span class="legend-dot" style="background:var(--prod)"></span>Vorlesung</span>
                  <span class="legend-item"><span class="legend-dot" style="background:var(--caf)"></span>Koffein</span>
                </div>
              ` : `
                <p class="small muted" style="margin:4px 0 12px;">
                  Trage deine heutige Aufwachzeit ein, um deine Live-Quote und die Rest-des-Tages-Kurve zu berechnen.
                </p>
                <div class="row">
                  <input type="time" id="quick-wake-input" class="input mono" style="max-width:140px;" value="08:30" />
                  <button class="btn btn-primary btn-sm" id="quick-wake-save">Speichern</button>
                </div>
              `}
            </div>
          ` : ''}
        </div>
      </section>
    `,

    entry: `
      <section class="card ${ui.d_entry_open ? '' : 'collapsed'}" data-collapse="d_entry_open">
        <button class="collapsible-header" data-toggle="d_entry_open">
          <h2 class="card-title">${icon('plus', 15)} Neuer Zeit-Eintrag</h2>
          <span class="chevron">${icon('chevron', 16)}</span>
        </button>
        <div class="collapsible-body">
          <form id="entry-form">
            ${store.state.mode !== 'sum' ? `
              <div class="row-between" style="margin-bottom:10px;gap:8px;flex-wrap:wrap;">
                <div class="segmented" role="group" aria-label="Eingabe-Modus">
                  <button type="button" class="active" data-en-mode="add">+ Dauer dieser Session</button>
                  <button type="button" data-en-mode="total">Focus-Friend Stand</button>
                </div>
                <span class="xs muted" id="en-mode-hint">Wird auf bisherigen Tageswert addiert.</span>
              </div>
            ` : ''}
            <div class="field-grid">
              <div class="field">
                <label>Datum</label>
                <input type="date" id="en-date" class="input mono" value="${today}" max="${today}" required />
              </div>
              <div class="field">
                <label>Uhrzeit</label>
                <input type="time" id="en-time" class="input mono" value="${toTimeStr(now)}" required />
              </div>
              <div class="field">
                <label>Art</label>
                <select id="en-kind" class="input">
                  <option value="l">Lernzeit</option>
                  <option value="a">Anki-Lernzeit</option>
                  <option value="p">Vorlesung / Produktiv</option>
                </select>
              </div>
              <div class="field">
                <label id="en-min-label">${store.state.mode !== 'sum' ? 'Dauer (Minuten)' : 'Minuten'}</label>
                <input type="number" id="en-min" class="input mono" min="1" max="1440" placeholder="${store.state.mode !== 'sum' ? 'z. B. 45' : 'z. B. 90'}" required />
              </div>
              <div class="field">
                <label>Fach (optional)</label>
                <select id="en-mod" class="input">
                  <option value="">Allgemein</option>
                  ${moduleOptions}
                </select>
              </div>
              <div class="field" id="en-act-field">
                <label>Tätigkeit (für KI)</label>
                <select id="en-act" class="input">
                  <option value="">Allgemein</option>
                  <option value="video">VL-Video durcharbeiten</option>
                  <option value="review">VL nacharbeiten & Ankis</option>
                  <option value="homework">Hausaufgabe (Verständnis)</option>
                  <option value="exam">Altklausur / Üben</option>
                  <option value="anki" hidden>Anki-Reviews (fest)</option>
                  <option value="prod" hidden>Vorlesung / Produktiv (fest)</option>
                </select>
              </div>
            </div>
            <div class="field" style="margin-top:10px;">
              <label>Was genau gelernt? (optional – wird strukturiert an Gemini weitergegeben)</label>
              <input type="text" id="en-note" class="input" placeholder="z. B. HM Video 7 (Reihen) oder WK Kap. 4 + 35 Ankis" />
            </div>
            <div class="row-between" style="margin-top:12px;">
              <div class="small muted" id="entry-feedback">${esc(lastEntryFeedback)}</div>
              <button type="submit" class="btn btn-primary btn-sm">Eintragen</button>
            </div>
          </form>
        </div>
      </section>
    `,

    caffeine: `
      <section class="card ${ui.d_caf ? '' : 'collapsed'}" data-collapse="d_caf">
        <button class="collapsible-header" data-toggle="d_caf">
          <h2 class="card-title">${icon('coffee', 15)} Koffein <span class="pill caf">${caf.todayMg} mg heute · ~${Math.round(caf.currentMg)} mg aktiv</span></h2>
          <span class="chevron">${icon('chevron', 16)}</span>
        </button>
        <div class="collapsible-body">
          ${ui.d_caf ? `
          <div class="grid-3" style="margin-bottom:10px;">
            <div class="kpi-box"><div class="kpi-label">Aktiv</div><div class="kpi-val caf">${Math.round(caf.currentMg)} mg</div></div>
            <div class="kpi-box"><div class="kpi-label">Schlafzeit</div><div class="kpi-val">${Math.round(caf.sleepMg)} mg</div></div>
            <div class="kpi-box"><div class="kpi-label">&lt; 50 mg ab</div><div class="kpi-val kit" style="font-size:0.9rem;">${esc(caf.under50Str)}</div></div>
          </div>
          <div class="chart-box" style="margin-bottom:10px;">${renderCaffeineCurveSVG(caf)}</div>
          <form id="caf-form" class="field-grid" style="margin-bottom:10px;">
            <div class="field"><label>Menge (mg)</label><input type="number" id="caf-mg" class="input mono" min="5" max="1000" value="100" required /></div>
            <div class="field"><label>Uhrzeit</label><input type="time" id="caf-time" class="input mono" value="${toTimeStr(now)}" required /></div>
            <div class="field"><label>Datum</label><input type="date" id="caf-date" class="input mono" value="${today}" max="${today}" required /></div>
            <div class="field"><button type="submit" class="btn btn-primary btn-sm">Hinzufügen</button></div>
          </form>
          <div class="chip-row" style="margin-bottom:10px;">
            <button type="button" class="chip" data-caf-preset="80">Espresso 80</button>
            <button type="button" class="chip" data-caf-preset="100">Kaffee 100</button>
            <button type="button" class="chip" data-caf-preset="160">Energy 160</button>
            <button type="button" class="chip" data-caf-preset="50">Mate 50</button>
          </div>
          <details>
            <summary class="xs muted" style="cursor:pointer;">Historie (${recentCaf.length})</summary>
            <div class="entry-list" style="margin-top:8px;">
              ${recentCaf.map((c) => `
                <div class="entry-row" style="padding:6px 10px;">
                  <span class="small mono"><strong>${c.mg} mg</strong> · ${fmtDateShort(c.d)} ${esc(c.t)}</span>
                  <button class="btn btn-xs btn-ghost" data-del-caf="${esc(c.id)}">${icon('x', 12)}</button>
                </div>
              `).join('') || '<div class="xs muted">Keine Einträge.</div>'}
            </div>
          </details>
          ` : ''}
        </div>
      </section>
    `,

    wake: `
      <section class="card ${ui.d_wake ? '' : 'collapsed'}" data-collapse="d_wake">
        <button class="collapsible-header" data-toggle="d_wake">
          <h2 class="card-title">${icon('sun', 15)} Aufwachen & Einschlafen ${missingWakes > 0 ? `<span class="pill prod">${missingWakes} offen</span>` : '<span class="pill kit">Komplett</span>'}</h2>
          <span class="chevron">${icon('chevron', 16)}</span>
        </button>
        <div class="collapsible-body">
          ${ui.d_wake ? `
          <form id="wake-form" class="field-grid" style="margin-bottom:12px;">
            <div class="field"><label>Datum</label><input type="date" id="wk-date" class="input mono" value="${today}" max="${today}" required /></div>
            <div class="field"><label>Aufwachen</label><input type="time" id="wk-wake" class="input mono" value="${store.state.w[today] || '08:30'}" /></div>
            <div class="field"><label>Schlaf (Std. ${store.state.sl})</label><input type="time" id="wk-sleep" class="input mono" value="${store.state.sx[today] || ''}" /></div>
            <div class="field"><button type="submit" class="btn btn-primary btn-sm">Speichern</button></div>
          </form>
          <details>
            <summary class="xs muted" style="cursor:pointer;">Letzte 14 Tage</summary>
            <div class="entry-list" style="margin-top:8px;">
              ${wake14.map((row) => `
                <div class="entry-row" style="padding:6px 10px;">
                  <span class="small">${fmtDateDE(row.d)}</span>
                  <div class="row" style="gap:6px;">
                    ${row.w ? `<span class="pill kit mono">${row.w}</span>` : '<span class="pill danger">Fehlt</span>'}
                    <span class="pill mono">${row.sx || store.state.sl}</span>
                    <button class="btn btn-xs btn-ghost" data-pick-wake="${row.d}">${icon('edit', 12)}</button>
                  </div>
                </div>
              `).join('')}
            </div>
          </details>
          ` : ''}
        </div>
      </section>
    `,

    recent: `
      <section class="card ${ui.d_ent ? '' : 'collapsed'}" data-collapse="d_ent">
        <button class="collapsible-header" data-toggle="d_ent">
          <h2 class="card-title">${icon('activity', 15)} Letzte Einträge (${recentEntriesCount})</h2>
          <span class="chevron">${icon('chevron', 16)}</span>
        </button>
        <div class="collapsible-body">
          ${ui.d_ent ? `
          <div class="entry-list">
            ${recentEntries.map((x) => {
              const counts = countingByDate[x.d]?.has(x.id);
              const badge = x.k === 'a'
                ? `<span class="pill anki">${x.autoAnki ? 'Anki (Auto)' : 'Anki'}</span>`
                : x.k === 'p'
                  ? `<span class="pill prod">${x.autoLecture ? 'Vorlesung (Auto)' : 'Vorlesung / Prod.'}</span>`
                  : '<span class="pill learn">Lernen</span>';
              const modObj = x.mod ? store.state.modules[x.mod] : null;
              const actMap = { video: 'Video', review: 'Nacharbeit', homework: 'HA', anki: 'Anki', exam: 'Klausur' };
              return `
                <div class="entry-row ${counts ? '' : 'non-counting'}">
                  <div class="row" style="gap:8px;">
                    ${badge}
                    <strong class="mono ${counts ? '' : 'strike'}">${fmtMin(x.m)}</strong>
                    <span class="small muted mono">${fmtDateShort(x.d)} ${esc(x.t || '')}</span>
                    ${modObj ? `<span class="pill">${esc(modObj.shortName)}</span>` : ''}
                    ${x.act && actMap[x.act] ? `<span class="pill">${actMap[x.act]}</span>` : ''}
                    ${x.note ? `<span class="xs muted">${esc(x.note)}</span>` : ''}
                    ${!counts ? '<span class="xs soft">(zählt nicht)</span>' : ''}
                  </div>
                  <button class="btn btn-xs btn-ghost" data-del-entry="${esc(x.id)}" title="Löschen">${icon('x', 13)}</button>
                </div>
              `;
            }).join('') || '<div class="small muted">Noch keine Einträge vorhanden.</div>'}
          </div>
          ` : ''}
        </div>
      </section>
    `,

    timer: `
      <section class="card ${ui.tdt ? '' : 'collapsed'}" data-collapse="tdt" id="timer-card">
        <button class="collapsible-header" data-toggle="tdt">
          <h2 class="card-title">${icon('clock', 15)} Fokus-Timer ${timerStatus ? '<span class="pill gold">AKTIV</span>' : ''}</h2>
          <span class="chevron">${icon('chevron', 16)}</span>
        </button>
        <div class="collapsible-body">
          ${timerStatus ? `
            <div class="row-between">
              <span class="pill ${timerStatus.kind === 'a' ? 'anki' : timerStatus.kind === 'p' ? 'prod' : 'learn'}">
                ${timerStatus.kind === 'a' ? 'Anki' : timerStatus.kind === 'p' ? 'Vorlesung / Prod.' : 'Lernen'} · ${timerStatus.mode === 'countdown' ? 'Countdown' : 'Hochzählen'}
              </span>
              <span class="xs muted">Wird zum heutigen Tageswert addiert</span>
            </div>
            <div class="timer-display" id="timer-clock">
              ${timerStatus.mode === 'countdown' ? fmtHMS(timerStatus.remainingSec) : fmtHMS(timerStatus.elapsedSec)}
            </div>
            <div class="row" style="justify-content:center;margin-bottom:14px;">
              <button class="btn btn-primary btn-sm" id="btn-timer-stop-save">${icon('check', 14)} Stopp & speichern</button>
              <button class="btn btn-danger btn-sm" id="btn-timer-discard">${icon('x', 14)} Verwerfen</button>
            </div>
            ${timerProj ? `
              <div class="small muted" style="margin-bottom:6px;">
                Prognose bei Abschluss (+${timerProj.totalAdd} min): Lernen <strong>${timerProj.endLearn.toFixed(1)} %</strong> · Vorlesung <strong>${timerProj.endProd.toFixed(1)} %</strong> · Zusammen <strong>${timerProj.endBoth.toFixed(1)} %</strong>
              </div>
              <div class="chart-box">${timerProj.svg}</div>
            ` : ''}
          ` : `
            <div class="row-between" style="margin-bottom:12px;">
              <div class="segmented">
                <button type="button" data-tmode="countdown" class="${selectedTimerMode === 'countdown' ? 'active' : ''}">Countdown</button>
                <button type="button" data-tmode="up" class="${selectedTimerMode === 'up' ? 'active' : ''}">Hochzählen</button>
              </div>
              <div class="segmented">
                <button type="button" data-tkind="l" class="${selectedTimerKind === 'l' ? 'active' : ''}">Lernen</button>
                <button type="button" data-tkind="a" class="${selectedTimerKind === 'a' ? 'active' : ''}">Anki</button>
                <button type="button" data-tkind="p" class="${selectedTimerKind === 'p' ? 'active' : ''}">Vorlesung</button>
              </div>
            </div>
            ${selectedTimerMode === 'countdown' ? `
              <div class="chip-row" style="margin-bottom:10px;">
                ${[15, 30, 45, 60, 90].map((m) => `<button type="button" class="chip ${selectedTimerMin === m ? 'active' : ''}" data-tmin="${m}">${m} min</button>`).join('')}
                <input type="number" id="tm-custom-min" class="input mono" style="width:88px;padding:4px 8px;" min="1" max="360" value="${selectedTimerMin}" />
              </div>
            ` : ''}
            <button class="btn btn-primary" id="btn-timer-start" style="width:100%;">${icon('play', 13)} Timer starten</button>
          `}
        </div>
      </section>
    `
  };

  const orderedHtml = todayOrder.map((key, idx) => {
    const html = sections[key];
    if (!html) return '';
    if (!layoutEditMode) return `<div class="today-mod-wrap" data-today-mod="${key}">${html}</div>`;
    return `
      <div class="today-mod-wrap is-editing" draggable="true" data-today-mod="${key}">
        <div class="today-mod-bar">
          <span class="xs mono" style="font-weight:650;">${idx + 1}. ${esc(TODAY_SECTION_LABELS[key] || key)}</span>
          <div class="row" style="gap:4px;">
            <button type="button" class="btn btn-xs" data-mod-move="${key}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} title="Nach oben">${icon('arrowUp', 12)}</button>
            <button type="button" class="btn btn-xs" data-mod-move="${key}" data-dir="1" ${idx === todayOrder.length - 1 ? 'disabled' : ''} title="Nach unten">${icon('arrowDown', 12)}</button>
          </div>
        </div>
        ${html}
      </div>
    `;
  }).join('');

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">${fmtDateDE(today)}</h1>
        <div class="small muted">${dayNote ? esc(dayNote) : 'Keine Live-Vorlesungen'} · Ziel ${fmtMin(goal)} · <span title="${esc(load7.hint)}">7T: ${load7.total7Hours.toFixed(1)} h (${load7.label})</span></div>
      </div>
      <div class="row" style="gap:6px;">
        <button class="btn btn-sm ${layoutEditMode ? 'btn-primary' : ''}" id="btn-today-layout" title="Boxen-Reihenfolge auf Heute anpassen">${icon('sliders', 14)} ${layoutEditMode ? 'Fertig' : 'Layout'}</button>
        <button class="btn btn-sm" id="btn-goto-week">${icon('calendar', 14)} Wochenplan</button>
        <button class="btn btn-sm btn-primary" id="btn-goto-planner">${icon('spark', 14)} KI-Planer</button>
      </div>
    </div>

    <div class="stack" id="today-sections-stack">
      ${layoutEditMode ? `
        <div class="banner info" style="margin-bottom:0;">
          <span><strong>Layout-Modus aktiv:</strong> Sortiere deine Boxen mit <strong>↑ / ↓</strong> (am Desktop auch per Ziehen).</span>
          <div class="row" style="gap:6px;">
            <button type="button" class="btn btn-xs" id="btn-today-layout-reset">Standard</button>
            <button type="button" class="btn btn-xs btn-primary" id="btn-today-layout-done">Fertig</button>
          </div>
        </div>
      ` : ''}

      ${!live.hasWake ? `
        <div class="checkin-bar">
          <div class="row" style="gap:8px;">
            <span class="small" style="font-weight:640;">${icon('sun', 14)} Morgen-Check-in</span>
            <input type="time" id="ci-wake" class="input mono" style="width:104px;padding:5px 8px;" value="${toTimeStr(now)}" />
            <button class="btn btn-xs" id="ci-now">Jetzt</button>
          </div>
          <div class="row" style="gap:8px;">
            <div class="segmented">
              <button type="button" data-ci-em="reset" class="${(store.state.ai.energyMode || 'normal') === 'reset' ? 'active' : ''}">Reset</button>
              <button type="button" data-ci-em="normal" class="${(store.state.ai.energyMode || 'normal') === 'normal' ? 'active' : ''}">Normal</button>
              <button type="button" data-ci-em="fokus" class="${(store.state.ai.energyMode || 'normal') === 'fokus' ? 'active' : ''}">Fokus</button>
            </div>
            <button class="btn btn-primary btn-sm" id="ci-start">Tag starten</button>
          </div>
        </div>
      ` : ''}

      ${orderedHtml}
    </div>
  `;

  // ---------- Layout Reorder Controls ----------
  root.querySelector('#btn-today-layout')?.addEventListener('click', () => {
    layoutEditMode = !layoutEditMode;
    renderTodayView(root, ctx);
  });
  root.querySelector('#btn-today-layout-done')?.addEventListener('click', () => {
    layoutEditMode = false;
    renderTodayView(root, ctx);
  });
  root.querySelector('#btn-today-layout-reset')?.addEventListener('click', () => {
    store.state.ui.todayOrder = [...DEFAULT_TODAY_ORDER];
    store.save({ skipSync: true, silent: true });
    toast('Standard-Reihenfolge wiederhergestellt.', 'ok');
    renderTodayView(root, ctx);
  });
  root.querySelectorAll('[data-mod-move]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-mod-move');
      const dir = Number(btn.getAttribute('data-dir'));
      const order = normalizeTodayOrder(store.state.ui.todayOrder);
      const idx = order.indexOf(key);
      const nextIdx = idx + dir;
      if (idx < 0 || nextIdx < 0 || nextIdx >= order.length) return;
      [order[idx], order[nextIdx]] = [order[nextIdx], order[idx]];
      store.state.ui.todayOrder = order;
      store.save({ skipSync: true, silent: true });
      renderTodayView(root, ctx);
    });
  });
  if (layoutEditMode) {
    let draggedMod = null;
    root.querySelectorAll('.today-mod-wrap.is-editing').forEach((wrap) => {
      wrap.addEventListener('dragstart', (e) => {
        draggedMod = wrap.getAttribute('data-today-mod');
        wrap.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', draggedMod);
        }
      });
      wrap.addEventListener('dragend', () => {
        wrap.classList.remove('dragging');
        draggedMod = null;
        root.querySelectorAll('.today-mod-wrap.drag-over').forEach((w) => w.classList.remove('drag-over'));
      });
      wrap.addEventListener('dragover', (e) => {
        if (!draggedMod || draggedMod === wrap.getAttribute('data-today-mod')) return;
        e.preventDefault();
        wrap.classList.add('drag-over');
      });
      wrap.addEventListener('dragleave', (e) => {
        if (!wrap.contains(e.relatedTarget)) wrap.classList.remove('drag-over');
      });
      wrap.addEventListener('drop', (e) => {
        e.preventDefault();
        wrap.classList.remove('drag-over');
        const targetMod = wrap.getAttribute('data-today-mod');
        if (!draggedMod || !targetMod || draggedMod === targetMod) return;
        const order = normalizeTodayOrder(store.state.ui.todayOrder);
        const fromIdx = order.indexOf(draggedMod);
        const toIdx = order.indexOf(targetMod);
        if (fromIdx < 0 || toIdx < 0) return;
        order.splice(fromIdx, 1);
        order.splice(toIdx, 0, draggedMod);
        store.state.ui.todayOrder = order;
        store.save({ skipSync: true, silent: true });
        renderTodayView(root, ctx);
      });
    });
  }

  // ---------- Event Binding ----------
  root.querySelector('#btn-goto-week')?.addEventListener('click', () => navigate('week'));
  root.querySelector('#btn-goto-planner')?.addEventListener('click', () => navigate('planner'));
  root.querySelector('#btn-toggle-rest')?.addEventListener('click', () => {
    const active = store.toggleRestDay(today);
    toast(active ? `Ruhetag aktiviert (Ziel ${store.getGoalForDay(today)} min · Serie geschützt).` : 'Normaler Lerntag aktiviert.', 'ok');
  });

  // 10s Morning Check-in (#3)
  root.querySelector('#ci-now')?.addEventListener('click', () => {
    const el = root.querySelector('#ci-wake');
    if (el) el.value = toTimeStr(new Date());
  });
  root.querySelectorAll('[data-ci-em]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.state.ai.energyMode = btn.getAttribute('data-ci-em');
      store.state.aiPrefsUpdatedAt = Date.now();
      root.querySelectorAll('[data-ci-em]').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
  root.querySelector('#ci-start')?.addEventListener('click', () => {
    const val = root.querySelector('#ci-wake')?.value || toTimeStr(new Date());
    store.setWakeTime(today, val);
    toast(`Aufwachzeit ${val} gesetzt (${store.state.ai.energyMode || 'normal'}).`, 'ok');
  });

  // Checklist actions + Checklist -> Log-Bar (#1) + Undo Toast (#7)
  root.querySelector('#btn-rollover')?.addEventListener('click', () => {
    const n = rolloverYesterdayToToday(today);
    toast(`${n} ${n === 1 ? 'Punkt' : 'Punkte'} auf heute geschoben.`, 'ok');
  });

  root.querySelectorAll('[data-chk-toggle]').forEach((el) => {
    el.addEventListener('click', () => {
      const updated = toggleChecklistItem(el.getAttribute('data-chk-toggle'));
      if (updated && updated.done && promptLogFromChecklist) {
        promptLogFromChecklist(updated);
      }
    });
  });

  root.querySelectorAll('[data-chk-tomorrow]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const res = moveChecklistItemToDate(btn.getAttribute('data-chk-tomorrow'), tomorrow);
      if (res.ok) toast(`Auf morgen (${fmtDateShort(tomorrow)}) verschoben.`, 'ok');
    });
  });

  root.querySelectorAll('[data-pull-today]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const res = moveChecklistItemToDate(btn.getAttribute('data-pull-today'), today);
      if (res.ok) {
        const fromWd = WEEKDAYS_DE[parseDateStr(res.oldDate).getDay()];
        toast(`Vorgezogen auf heute — ${fromWd} (${fmtDateShort(res.oldDate)}) ist jetzt ~${fmtMin(res.estMin)} leichter!`, 'ok');
      }
    });
  });

  root.querySelectorAll('[data-chk-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      deleteChecklistItem(btn.getAttribute('data-chk-del'));
      toast('Punkt gelöscht.', '', { undo: true });
    });
  });

  const startTimerForChecklistItem = (chkId, fallbackKind = 'l', durMin = 45) => {
    const it = store.state.checklist.find((x) => x.id === chkId);
    const meta = it ? inferMetaFromChecklistItem(it) : { kind: fallbackKind || 'l', mod: '', act: '' };
    const catId = it?.catalogId || (meta.kind !== 'a' ? (store.matchCatalogItemForText(it?.title || '', meta.act, meta.mod)?.id || '') : '');
    store.startTimer({
      mode: 'countdown',
      kind: fallbackKind || meta.kind || 'l',
      durationMin: Number(durMin) || 45,
      planBlockId: chkId,
      mod: meta.mod || '',
      note: it?.title || '',
      act: meta.act || '',
      catalogId: catId
    });
    toast('Timer gestartet.', 'ok');
    setTimeout(() => document.getElementById('timer-card')?.scrollIntoView({ behavior: 'smooth' }), 60);
  };

  root.querySelectorAll('[data-chk-timer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      startTimerForChecklistItem(
        btn.getAttribute('data-chk-timer'),
        btn.getAttribute('data-kind'),
        btn.getAttribute('data-dur')
      );
    });
  });

  root.querySelectorAll('[data-chk-partial]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const it = store.state.checklist.find((x) => x.id === btn.getAttribute('data-chk-partial'));
      if (it && promptLogFromChecklist) promptLogFromChecklist(it, { partial: true });
    });
  });

  // Mobile safe action menu (•••) so thumb taps never accidentally hit Delete (×)
  root.querySelectorAll('[data-chk-menu]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-chk-menu');
      const dur = Number(btn.getAttribute('data-dur')) || 45;
      const it = store.state.checklist.find((x) => x.id === id);
      if (!it || !openModal) return;
      openModal(`
        <div class="card-header">
          <h3 class="card-title">Aufgaben-Aktionen</h3>
          <button class="icon-btn" id="tm-close">${icon('x', 15)}</button>
        </div>
        <div class="small" style="font-weight:600;margin-bottom:12px;">${esc(it.title)}</div>
        <div class="stack" style="gap:8px;">
          ${!it.done ? `<button type="button" class="btn btn-primary" id="tm-partial">${icon('clock', 14)} + Teilzeit loggen (bleibt offen)</button>` : ''}
          ${!it.done ? `<button type="button" class="btn" id="tm-timer">${icon('play', 14)} Fokus-Timer starten (~${dur} min)</button>` : ''}
          ${!it.done ? `<button type="button" class="btn" id="tm-tomorrow">${icon('arrowRight', 14)} Auf morgen (${fmtDateShort(tomorrow)}) verschieben</button>` : ''}
          <button type="button" class="btn btn-danger" id="tm-del">${icon('x', 14)} Aufgabe löschen</button>
        </div>
      `, (modalEl) => {
        modalEl.querySelector('#tm-close')?.addEventListener('click', closeModal);
        modalEl.querySelector('#tm-partial')?.addEventListener('click', () => {
          closeModal();
          if (promptLogFromChecklist) promptLogFromChecklist(it, { partial: true });
        });
        modalEl.querySelector('#tm-timer')?.addEventListener('click', () => {
          closeModal();
          startTimerForChecklistItem(id, it.kind, dur);
        });
        modalEl.querySelector('#tm-tomorrow')?.addEventListener('click', () => {
          closeModal();
          const res = moveChecklistItemToDate(id, tomorrow);
          if (res.ok) toast(`Auf morgen (${fmtDateShort(tomorrow)}) verschoben.`, 'ok');
        });
        modalEl.querySelector('#tm-del')?.addEventListener('click', () => {
          closeModal();
          deleteChecklistItem(id);
          toast('Punkt gelöscht.', '', { undo: true });
        });
      });
    });
  });

  root.querySelector('#today-chk-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const titleEl = root.querySelector('#tchk-title');
    const timeEl = root.querySelector('#tchk-time');
    if (addChecklistItem({ d: today, title: titleEl.value, timeLabel: timeEl.value })) {
      titleEl.value = '';
      timeEl.value = '';
    }
  });

  // Autopilot actions
  root.querySelectorAll('[data-ap-accept]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const s = autopilot[Number(btn.getAttribute('data-ap-accept'))];
      if (s) { acceptAutopilotSuggestion(s); toast('Zum Rückstand hinzugefügt.', 'ok'); }
    });
  });
  root.querySelectorAll('[data-ap-dismiss]').forEach((btn) => {
    btn.addEventListener('click', () => dismissAutopilotSuggestion(btn.getAttribute('data-ap-dismiss')));
  });
  root.querySelector('#btn-ap-all')?.addEventListener('click', () => {
    autopilot.forEach((s) => acceptAutopilotSuggestion(s));
    toast(`${autopilot.length} Punkte in den Rückstand übernommen.`, 'ok');
  });

  // Lecture attendance toggles
  root.querySelectorAll('[data-lec-att]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = btn.getAttribute('data-lec-att');
      const next = btn.getAttribute('data-next');
      setLectureAttendance(uid, today, next);
      toast(next === 'attended' ? 'Vorlesung als besucht verbucht.' : 'Vorlesung als nicht besucht markiert.', 'ok');
    });
  });

  // Collapsibles (lazy cards render on expand so collapsed cards stay zero-cost!)
  const lazyCollapseKeys = new Set(['d_anki_card', 'd_live', 'd_burndown', 'd_caf', 'd_wake', 'd_ent']);
  root.querySelectorAll('[data-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-toggle');
      const curOpen = (key === 'd_live' || key === 'd_burndown') ? store.state.ui[key] !== false : Boolean(store.state.ui[key]);
      const nextOpen = !curOpen;
      store.state.ui[key] = nextOpen;
      store.save({ skipSync: true, silent: true });
      if (nextOpen && lazyCollapseKeys.has(key)) {
        renderTodayView(root, ctx);
      } else {
        btn.closest('.card')?.classList.toggle('collapsed', !nextOpen);
      }
    });
  });

  root.querySelector('#btn-today-wl-anki')?.addEventListener('click', () => {
    store.state.ui.burndownIncludeAnki = !store.state.ui.burndownIncludeAnki;
    store.save({ skipSync: true, silent: true });
    renderTodayView(root, ctx);
  });
  root.querySelector('#btn-today-wl-stats')?.addEventListener('click', () => navigate('stats'));

  root.querySelector('#quick-wake-save')?.addEventListener('click', () => {
    const val = root.querySelector('#quick-wake-input')?.value;
    if (val) { store.setWakeTime(today, val); toast(`Aufwachzeit ${val} gespeichert.`, 'ok'); }
  });

  // Anki (both Hero Auto-Anki row & Anki card)
  const triggerAnkiSync = async () => {
    try {
      const res = await syncAnkiConnect();
      const parentInfo = res.filteredParents?.length ? ` · Übergruppe ${res.filteredParents.join(', ')} gefiltert` : '';
      const todayInfo = res.todayRealMin > 0 ? ` · Heute gelernt: ${fmtMin(res.todayRealMin)} (${res.todayRealCards} K.)` : '';
      toast(`AnkiConnect: ${res.totalDue} fällige Karten (${res.deckCount} Stapel${parentInfo})${todayInfo}.`, 'ok');
    } catch (err) {
      toast(`AnkiConnect nicht erreichbar (${err.message}).`, 'err');
    }
  };
  root.querySelectorAll('[data-anki-hide]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.getAttribute('data-anki-hide');
      toggleExcludedAnkiDeck(name);
      toast(`„${name}“ aus der Anki-Zählung ausgeblendet.`, 'ok');
    });
  });
  root.querySelectorAll('[data-anki-unhide]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.getAttribute('data-anki-unhide');
      toggleExcludedAnkiDeck(name);
      toast(`„${name}“ wieder eingeblendet.`, 'ok');
    });
  });
  root.querySelector('#btn-anki-sync')?.addEventListener('click', triggerAnkiSync);
  root.querySelector('#btn-anki-row-sync')?.addEventListener('click', triggerAnkiSync);
  root.querySelectorAll('[data-today-anki-rng]').forEach((btn) => {
    btn.addEventListener('click', () => {
      todayAnkiRange = btn.getAttribute('data-today-anki-rng') || '7d';
      renderTodayView(root, ctx);
    });
  });
  root.querySelector('#btn-anki-mobile-hint')?.addEventListener('click', () => {
    toast('Sync am Laptop mit geöffnetem Anki — am Handy wird der Stand per Cloud-Sync übernommen (oder unter Anki-Details manuell eintragen).');
  });
  root.querySelector('#btn-anki-open-details')?.addEventListener('click', () => {
    const nextOpen = !store.state.ui.d_anki_card;
    store.state.ui.d_anki_card = nextOpen;
    store.save({ skipSync: true, silent: true });
    renderTodayView(root, ctx);
  });
  root.querySelector('#anki-row-toggle')?.addEventListener('click', () => {
    const nextDone = !ankiDoneToday;
    store.setAnkiDoneDay(today, nextDone);
    if (nextDone) {
      if (day.a > 0) {
        toast(`Anki für heute erledigt (${fmtMin(day.a)} übernommen).`, 'ok');
      } else if (ankiSyncedToday && anki.totalDue === 0) {
        toast('Anki für heute erledigt (0 fällige Karten).', 'ok');
      } else if (promptLogFromChecklist) {
        promptLogFromChecklist({
          id: 'anki_daily',
          title: 'Anki für heute abhaken',
          kind: 'a',
          estMin: 0,
          done: true,
          isAnkiDaily: true,
          remainingCards: anki.totalDue,
          alreadyLoggedMin: day.a
        });
      }
    } else {
      toast('Anki für heute wieder geöffnet.');
    }
  });
  root.querySelector('#btn-anki-row-log')?.addEventListener('click', () => {
    if (promptLogFromChecklist) {
      promptLogFromChecklist({
        id: 'anki_session',
        title: 'Anki-Zwischenzeit loggen',
        kind: 'a',
        estMin: 0,
        done: true,
        isAnkiDaily: true,
        remainingCards: anki.totalDue,
        alreadyLoggedMin: day.a
      });
    }
  });

  root.querySelector('#btn-anki-timer')?.addEventListener('click', () => {
    store.startTimer({ mode: 'countdown', kind: 'a', durationMin: Math.max(10, Math.min(90, anki.estMinutes || 30)) });
    toast('Anki-Timer gestartet.', 'ok');
  });

  root.querySelector('#btn-anki-manual-save')?.addEventListener('click', () => {
    setManualAnki({
      newCards: root.querySelector('#anki-m-new')?.value,
      learnCards: root.querySelector('#anki-m-learn')?.value,
      reviewCards: root.querySelector('#anki-m-rev')?.value
    });
    toast('Anki-Karten (Blau/Rot/Grün) gespeichert.', 'ok');
  });

  // Entry form: lock Tätigkeit when Art is Anki ('a') or Vorlesung ('p')
  const enKindEl = root.querySelector('#en-kind');
  const enActEl = root.querySelector('#en-act');
  let lastLearnAct = '';

  const syncEntryActLock = () => {
    if (!enKindEl || !enActEl) return;
    const kind = enKindEl.value;
    if (kind === 'a') {
      if (enActEl.value !== 'anki' && enActEl.value !== 'prod') lastLearnAct = enActEl.value;
      enActEl.value = 'anki';
      enActEl.disabled = true;
      enActEl.style.opacity = '0.55';
    } else if (kind === 'p') {
      if (enActEl.value !== 'anki' && enActEl.value !== 'prod') lastLearnAct = enActEl.value;
      enActEl.value = 'prod';
      enActEl.disabled = true;
      enActEl.style.opacity = '0.55';
    } else {
      enActEl.disabled = false;
      enActEl.style.opacity = '';
      if (enActEl.value === 'anki' || enActEl.value === 'prod') {
        enActEl.value = lastLearnAct || '';
      }
    }
  };
  enKindEl?.addEventListener('change', syncEntryActLock);
  syncEntryActLock();

  let entryLogMode = 'add';
  const enDateEl = root.querySelector('#en-date');
  const enMinLabel = root.querySelector('#en-min-label');
  const enMinInput = root.querySelector('#en-min');
  const enModeHint = root.querySelector('#en-mode-hint');
  const updateEntryModeUi = () => {
    if (store.state.mode === 'sum') return;
    const dVal = enDateEl?.value || today;
    const kVal = enKindEl?.value || 'l';
    const curVal = store.getDayBreakdown(dVal)[kVal] || 0;
    if (entryLogMode === 'add') {
      if (enMinLabel) enMinLabel.textContent = 'Dauer (Minuten)';
      if (enMinInput) enMinInput.placeholder = 'z. B. 45';
      if (enModeHint) enModeHint.textContent = curVal > 0 ? `Wird auf ${fmtMin(curVal)} addiert.` : 'Wird als Session-Dauer addiert.';
    } else {
      if (enMinLabel) enMinLabel.textContent = 'Tages-Gesamtstand (min)';
      if (enMinInput) enMinInput.placeholder = curVal > 0 ? `z. B. ${curVal + 45}` : 'z. B. 135';
      if (enModeHint) enModeHint.textContent = curVal > 0 ? `Aktueller Stand: ${fmtMin(curVal)} (${store.getModeLabel()}).` : `Direkter Tagesstand (${store.getModeLabel()}).`;
    }
  };
  root.querySelectorAll('[data-en-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      entryLogMode = btn.getAttribute('data-en-mode') || 'add';
      root.querySelectorAll('[data-en-mode]').forEach((b) => b.classList.toggle('active', b === btn));
      updateEntryModeUi();
    });
  });
  enDateEl?.addEventListener('change', updateEntryModeUi);
  enKindEl?.addEventListener('change', updateEntryModeUi);
  updateEntryModeUi();

  root.querySelector('#entry-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const dVal = root.querySelector('#en-date').value;
    const kind = root.querySelector('#en-kind').value;
    const act = kind === 'a' ? 'anki' : kind === 'p' ? '' : root.querySelector('#en-act').value;
    const rawMin = Math.round(Number(root.querySelector('#en-min').value) || 0);
    const useAdd = store.state.mode !== 'sum' && entryLogMode === 'add';
    const before = useAdd ? store.getDayBreakdown(dVal)[kind] : 0;
    const finalM = useAdd ? before + rawMin : rawMin;
    const res = store.addEntry({
      d: dVal,
      t: root.querySelector('#en-time').value,
      k: kind,
      m: finalM,
      sessionMin: useAdd ? rawMin : 0,
      mod: root.querySelector('#en-mod').value,
      act,
      note: root.querySelector('#en-note').value
    });
    lastEntryFeedback = res.message;
    toast(res.message, res.ok ? 'ok' : 'err');
  });

  // Caffeine
  root.querySelectorAll('[data-caf-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mgInput = root.querySelector('#caf-mg');
      if (mgInput) mgInput.value = btn.getAttribute('data-caf-preset');
    });
  });

  root.querySelector('#caf-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const item = store.addCaffeine({
      mg: root.querySelector('#caf-mg').value,
      t: root.querySelector('#caf-time').value,
      d: root.querySelector('#caf-date').value
    });
    if (item) toast(`${item.mg} mg Koffein eingetragen.`, 'ok');
  });

  root.querySelectorAll('[data-del-caf]').forEach((btn) => {
    btn.addEventListener('click', () => { store.deleteCaffeine(btn.getAttribute('data-del-caf')); toast('Koffein gelöscht.', '', { undo: true }); });
  });

  // Wake / Sleep
  const wkDateEl = root.querySelector('#wk-date');
  wkDateEl?.addEventListener('change', () => {
    const d = wkDateEl.value;
    root.querySelector('#wk-wake').value = store.state.w[d] || '';
    root.querySelector('#wk-sleep').value = store.state.sx[d] || '';
  });

  root.querySelector('#wake-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = root.querySelector('#wk-date').value;
    if (d > today) { toast('Zukünftige Tage sind gesperrt.', 'err'); return; }
    store.setWakeTime(d, root.querySelector('#wk-wake').value);
    store.setSleepTime(d, root.querySelector('#wk-sleep').value);
    toast(`Schlafzeiten für ${fmtDateShort(d)} gespeichert.`, 'ok');
  });

  root.querySelectorAll('[data-pick-wake]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const d = btn.getAttribute('data-pick-wake');
      if (wkDateEl) {
        wkDateEl.value = d;
        root.querySelector('#wk-wake').value = store.state.w[d] || '08:30';
        root.querySelector('#wk-sleep').value = store.state.sx[d] || '';
        root.querySelector('#wk-wake').focus();
      }
    });
  });

  root.querySelectorAll('[data-del-entry]').forEach((btn) => {
    btn.addEventListener('click', () => { store.deleteEntry(btn.getAttribute('data-del-entry')); toast('Eintrag gelöscht.', '', { undo: true }); });
  });

  // Timer controls
  root.querySelectorAll('[data-tmode]').forEach((btn) => {
    btn.addEventListener('click', () => { selectedTimerMode = btn.getAttribute('data-tmode'); renderTodayView(root, ctx); });
  });
  root.querySelectorAll('[data-tkind]').forEach((btn) => {
    btn.addEventListener('click', () => { selectedTimerKind = btn.getAttribute('data-tkind'); renderTodayView(root, ctx); });
  });
  root.querySelectorAll('[data-tmin]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedTimerMin = Number(btn.getAttribute('data-tmin'));
      const inp = root.querySelector('#tm-custom-min');
      if (inp) inp.value = selectedTimerMin;
      root.querySelectorAll('[data-tmin]').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
  root.querySelector('#btn-timer-start')?.addEventListener('click', () => {
    const custom = Number(root.querySelector('#tm-custom-min')?.value) || selectedTimerMin;
    selectedTimerMin = custom;
    store.startTimer({ mode: selectedTimerMode, kind: selectedTimerKind, durationMin: custom });
    toast('Timer gestartet.', 'ok');
  });
  root.querySelector('#btn-timer-stop-save')?.addEventListener('click', () => {
    const res = store.stopAndSaveTimer();
    if (res) toast(res.message, res.saved ? 'ok' : '');
  });
  root.querySelector('#btn-timer-discard')?.addEventListener('click', () => {
    store.discardTimer();
    toast('Timer verworfen.');
  });

  // Adaptive tick: 1s only while timer is running & tab visible; 30s otherwise; auto-rerenders at midnight rollover!
  const renderedDate = today;
  const scheduleTick = () => {
    const running = Boolean(store.getTimerStatus());
    const hidden = document.visibilityState === 'hidden';
    const delayMs = (!hidden && running) ? 1000 : 30000;
    activeTimerTick = setTimeout(() => {
      activeTimerTick = null;
      if (document.visibilityState === 'hidden') {
        scheduleTick();
        return;
      }
      const nowDay = toDateStr();
      if (nowDay !== renderedDate) {
        renderTodayView(root, ctx);
        return;
      }
      const expired = store.checkExpiredTimer();
      if (expired) { toast(expired.message, 'ok'); return; }
      const st = store.getTimerStatus();
      const clockEl = document.getElementById('timer-clock');
      if (st && clockEl) clockEl.textContent = st.mode === 'countdown' ? fmtHMS(st.remainingSec) : fmtHMS(st.elapsedSec);
      const lr = store.getLiveRatio(nowDay, new Date());
      if (lr.hasWake) {
        const aEl = document.getElementById('live-awake-badge');
        const lEl = document.getElementById('lq-learn');
        const pEl = document.getElementById('lq-prod');
        const bEl = document.getElementById('lq-both');
        if (aEl) aEl.textContent = `Wach: ${fmtMin(lr.span.elapsedMin)}`;
        if (lEl) lEl.textContent = `${lr.learnPct.toFixed(1)} %`;
        if (pEl) pEl.textContent = `${lr.prodPct.toFixed(1)} %`;
        if (bEl) bEl.textContent = `${lr.bothPct.toFixed(1)} %`;
      }
      scheduleTick();
    }, delayMs);
  };
  bindChartTooltips(root);
  scheduleTick();
}

export function cleanupTodayView() {
  if (activeTimerTick) {
    clearTimeout(activeTimerTick);
    activeTimerTick = null;
  }
}
