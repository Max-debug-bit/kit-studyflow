// Tab 2: "Wochenplan" – Selbstbestimmte Wochenplanung (Liste <-> 7-Spalten-Kalender),
// Wochen-Pensum aus Stundenplan, Zeitbasis-Umschalter (Eigene | Ø | P75),
// getrennte Vorlesungs- vs. Lernzeit, nicht-wöchentliche Termine (Workshops) & Aufgaben-Katalog.

import {
  store,
  toDateStr,
  addDays,
  getMondayOfWeek,
  fmtDateShort,
  fmtMin,
  WEEKDAYS_DE,
  parseDateStr,
  pad2,
  escapeHtml as esc
} from '../store.js';
import {
  reconcileBacklogStatus,
  addBacklogItem,
  toggleBacklogDone,
  deleteBacklogItem,
  scheduleBacklogToDay,
  addChecklistItem,
  toggleChecklistItem,
  updateChecklistItem,
  deleteChecklistItem,
  estimateChecklistItemMinutes,
  inferMetaFromChecklistItem,
  moveChecklistItemToDate,
  shiftChecklistItemByDays,
  moveChecklistItemToBacklog,
  addReminder,
  toggleReminder,
  deleteReminder,
  upsertCustomEvent,
  deleteCustomEvent,
  setEventOverride,
  getSlotRule,
  setSlotRule,
  deleteSlotRule,
  getModuleRecurringSlots,
  getDayLectures,
  getDayUniSummaryLabel,
  getDayTimeBreakdownForPlan,
  getWeeklyExpectedWorkload,
  scheduleWorkloadItemToDay,
  dismissWeeklyWorkloadItem,
  restoreWeeklyWorkloadItem,
  setLectureAttendance,
  applySemesterScanResult,
  exportWeekChecklistAsText
} from '../checklist.js';
import {
  renderWeekCalendarHtml,
  bindWeekCalendarInteractions,
  formatTimeRangeFromMinutes
} from './week-calendar.js';
import {
  scanSemesterPlanImage,
  buildSemesterScanBridgePrompt,
  parseSemesterScanReply,
  buildAuditBridgePrompt,
  getPendingPlanComparison,
  getPendingComparisonDisabledSet,
  toggleComparisonDiffId,
  clearPendingPlanComparison,
  computePlanDiff,
  applySelectedPlanDiff
} from '../gemini.js';
import { syncModulesFromIcs } from '../ics.js';
import { icon } from '../icons.js';

let weekOffset = 0;
let activeToolsMenuClose = null;

export function getActiveWeekOffset() {
  return weekOffset;
}

function renderTimeBadgesHtml({ customMin, avgRealMin, p75RealMin, sampleCount, basis }) {
  const parts = [
    `<span class="pensum-time-tag ${basis === 'custom' || (!avgRealMin && !p75RealMin) ? 'is-active' : ''}" title="Deine eigene Richtzeit">Eigene ${customMin}m</span>`
  ];
  if (avgRealMin > 0) {
    parts.push(`<span class="pensum-time-tag ${basis === 'avg' ? 'is-active' : ''}" title="Echter Durchschnitt aus ${sampleCount} Sessions">Ø ${avgRealMin}m</span>`);
  }
  if (p75RealMin > 0) {
    parts.push(`<span class="pensum-time-tag ${basis === 'p75' ? 'is-active' : ''}" title="Oberes Ende (P75-Puffer) aus ${sampleCount} Sessions">P75 ${p75RealMin}m</span>`);
  }
  return `<span class="pensum-times">${parts.join('')}</span>`;
}

function formatCustomEventSchedule(c) {
  if (c.recurrence === 'weekly') return `Jeden ${WEEKDAYS_DE[c.weekday]}`;
  if (c.recurrence === 'biweekly') return `14-tägig ab ${fmtDateShort(c.anchorDate || c.date)}`;
  if (c.recurrence === 'dates') {
    const arr = Array.isArray(c.dates) ? c.dates : [];
    if (!arr.length) return 'Einzeltermine';
    const shown = arr.slice(0, 4).map(fmtDateShort).join(', ');
    return arr.length > 4 ? `${shown} (+${arr.length - 4})` : shown;
  }
  return c.date ? fmtDateShort(c.date) : 'Einmalig';
}

export function renderWeekView(root, { toast, navigate, openModal, closeModal, promptLogFromChecklist }) {
  const now = new Date();
  const today = toDateStr(now);
  reconcileBacklogStatus({ todayStr: today });

  const monday = addDays(getMondayOfWeek(today), weekOffset * 7);
  const sunday = addDays(monday, 6);
  const estBasis = store.getEstBasis();
  const viewMode = store.state.ui?.weekViewMode === 'calendar' ? 'calendar' : 'list';
  const modules = Object.values(store.state.modules).sort((a, b) => a.shortName.localeCompare(b.shortName));
  const reminders = store.state.reminders || [];
  const backlog = store.state.backlog || [];
  const customEvents = store.state.customEvents || [];
  const calibratedCatalog = store.getCalibratedTaskCatalog(estBasis);
  const minAnki = Math.max(10, Number(store.state.anki?.minDailyAnkiMin) || 30);

  const days = [];
  let weekUniTotalMin = 0;
  let weekOpenLearnMin = 0;

  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i);
    const wd = WEEKDAYS_DE[parseDateStr(d).getDay()].toUpperCase();
    const bd = getDayTimeBreakdownForPlan(d, calibratedCatalog, estBasis, now);
    const autoUni = getDayUniSummaryLabel(d, bd.lectures);
    const note = store.state.dayNotes?.[d] || autoUni || (bd.lectures.filter((l) => !l.cancelled).length === 0 ? 'Frei' : '');
    weekUniTotalMin += bd.uniTotalMin;
    weekOpenLearnMin += bd.openLearnMin;
    days.push({
      d,
      wd,
      note,
      lectures: bd.lectures,
      items: bd.items,
      uniTotalMin: bd.uniTotalMin,
      uniRemainingMin: bd.uniRemainingMin,
      openLearnMin: bd.openLearnMin,
      doneLearnMin: bd.doneLearnMin
    });
  }

  const workload = getWeeklyExpectedWorkload(monday, { catalog: calibratedCatalog, estBasis });
  const pensumOpen = store.state.ui?.weekPensumOpen !== false;
  const eventsOpen = store.state.ui?.weekEventsOpen !== false;
  const catalogOpen = Boolean(store.state.ui?.weekCatalogOpen);
  const modulesOpen = Boolean(store.state.ui?.weekModulesOpen);
  const openBacklogCount = backlog.filter((b) => b.status === 'open' || b.status === 'overdue').length;
  const calibration = store.getCalibrationSummary();
  const calByMod = {};
  for (const c of calibration.byModule) {
    if (c.suggestAdjust) calByMod[c.modId] = c;
  }
  const slotRuleCountByMod = {};
  for (const sk of Object.keys(store.state.slotRules || {})) {
    const m = /^(.+)_\d_\d{2}:\d{2}$/.exec(sk);
    if (m) slotRuleCountByMod[m[1]] = (slotRuleCountByMod[m[1]] || 0) + 1;
  }

  // Active Gemini Plan Comparison (Diff view across Liste & Kalender)
  const pendingProposal = getPendingPlanComparison();
  const disabledDiffIds = getPendingComparisonDisabledSet();
  const currentWeekItems = days.flatMap((d) => d.items || []);
  const planDiff = pendingProposal ? computePlanDiff(currentWeekItems, pendingProposal) : null;
  const diffRemovedById = new Map((planDiff?.removed || []).map((r) => [r.before.id, r]));
  const diffMovedFromById = new Map((planDiff?.moved || []).map((m) => [m.before.id, m]));
  const diffAddedByDay = {};
  const diffMovedToByDay = {};
  for (const a of (planDiff?.added || [])) {
    if (!diffAddedByDay[a.item.d]) diffAddedByDay[a.item.d] = [];
    diffAddedByDay[a.item.d].push(a);
  }
  for (const m of (planDiff?.moved || [])) {
    if (!diffMovedToByDay[m.item.d]) diffMovedToByDay[m.item.d] = [];
    diffMovedToByDay[m.item.d].push(m);
  }
  const selectedDiffCount = planDiff
    ? [...planDiff.added, ...planDiff.moved, ...planDiff.removed].filter((x) => !disabledDiffIds.has(x.diffId)).length
    : 0;

  const basisLabels = {
    custom: 'Deine eigenen Richtzeiten',
    avg: 'Echter Durchschnitt (Ø)',
    p75: 'Oberes Ende (P75-Puffer)'
  };

  root.innerHTML = `
    <div class="page-header" style="gap:10px;">
      <div>
        <h1 class="page-title">Wochenplan · ${fmtDateShort(monday)}–${fmtDateShort(sunday)}</h1>
        <div class="small muted">Du planst selbst · ${store.state.icsRaw ? `${modules.length} Fächer` : 'Kein .ics geladen'} · Zeitbasis: ${basisLabels[estBasis]}</div>
      </div>
      <div class="row" style="gap:6px;flex-wrap:wrap;">
        <div class="row" style="gap:4px;">
          <button class="btn btn-sm" id="wk-prev" title="Vorherige Woche">${icon('arrowLeft', 14)}</button>
          <button class="btn btn-sm" id="wk-now">Heute</button>
          <button class="btn btn-sm" id="wk-next" title="Nächste Woche">${icon('arrowRight', 14)}</button>
        </div>

        <div class="segmented" role="group" aria-label="Plan-Ansicht">
          <button type="button" data-wk-view="list" class="${viewMode === 'list' ? 'active' : ''}">${icon('list', 13)} Liste</button>
          <button type="button" data-wk-view="calendar" class="${viewMode === 'calendar' ? 'active' : ''}">${icon('calendar', 13)} Kalender</button>
        </div>

        <div class="segmented" role="group" aria-label="Zeitbasis für Planung" title="Umschalten zwischen deiner eigenen Richtzeit, echtem Durchschnitt (Ø) und P75-Puffer">
          <button type="button" data-est-basis="custom" class="${estBasis === 'custom' ? 'active' : ''}">Eigene</button>
          <button type="button" data-est-basis="avg" class="${estBasis === 'avg' ? 'active' : ''}">Ø</button>
          <button type="button" data-est-basis="p75" class="${estBasis === 'p75' ? 'active' : ''}">P75</button>
        </div>

        <button class="btn btn-sm btn-primary" id="wk-quick-event">${icon('plus', 13)} Termin</button>
        <button class="btn btn-sm" id="wk-jump-catalog">${icon('layers', 13)} Katalog</button>

        <div class="menu-wrap">
          <button class="btn btn-sm" id="wk-tools-btn" aria-haspopup="true" aria-expanded="false">${icon('sliders', 13)} Tools</button>
          <div class="menu-pop hidden" id="wk-tools-menu" role="menu">
            <button type="button" class="menu-item" id="wk-pro-opt">${icon('spark', 14)} Mit Gemini Pro optimieren</button>
            <button type="button" class="menu-item" id="wk-scan-sem">${icon('video', 14)} Semesterplan scannen</button>
            <button type="button" class="menu-item" id="wk-copy-text">${icon('copy', 14)} Checkliste kopieren</button>
            <label class="menu-item" style="cursor:pointer;">
              ${icon('upload', 14)} Stundenplan (.ics) laden
              <input type="file" accept=".ics,text/calendar" id="wk-ics-upload-menu" class="hidden" />
            </label>
          </div>
        </div>
      </div>
    </div>

    <div class="stack">
      ${!store.state.icsRaw ? `
        <div class="banner info">
          <span><strong>Stundenplan laden:</strong> Importiere deine <code>.ics</code>-Datei aus dem Campus-Portal.</span>
          <label class="btn btn-sm btn-primary" style="cursor:pointer;">
            ${icon('upload', 14)} .ics laden
            <input type="file" accept=".ics,text/calendar" id="wk-ics-upload" class="hidden" />
          </label>
        </div>
      ` : ''}

      <!-- Getrennte Wochen-Zeitbilanz: Vorlesungen vs. Lernzeit vs. Noch offen -->
      <div class="week-summary-strip">
        <div class="row" style="gap:8px;flex-wrap:wrap;">
          <span class="pill prod mono" title="Summe aller Live-Vorlesungen, Übungen & Workshops dieser Woche">Vorlesungen / Uni: ${fmtMin(weekUniTotalMin)}</span>
          <span class="pill learn mono" title="Offene eingeplante Lern-, Video- & HA-Zeit dieser Woche">Lernzeit offen: ~${fmtMin(weekOpenLearnMin)}</span>
          ${workload.openItems.length > 0
            ? `<button type="button" class="pill mono" id="wk-jump-pensum" style="cursor:pointer;border:1px solid var(--border-strong);background:var(--bg-soft);" title="Zum Wochen-Pensum unten springen">Noch zu verteilen: ~${fmtMin(workload.totalOpenMin)} (${workload.openItems.length}) ↓</button>`
            : '<span class="pill kit mono">Wochen-Pensum komplett verteilt</span>'}
        </div>
        <span class="xs soft mono">Anki-Puffer: ~${minAnki}m/Tag</span>
      </div>

      <!-- Plan-Vergleichs-Leiste (aktiv, sobald Gemini Pro / API eine Optimierung liefert) -->
      ${pendingProposal && planDiff ? `
        <section class="card diff-banner" id="week-diff-mount">
          <div class="row-between" style="gap:10px;flex-wrap:wrap;">
            <div style="min-width:200px;flex:1;">
              <div class="row" style="gap:6px;flex-wrap:wrap;">
                <span class="pill purple">${icon('spark', 11)} Plan-Vergleich (${esc(pendingProposal._source || 'Gemini Pro')})</span>
                <strong class="small">${esc(pendingProposal.summary || 'Optimierungsvorschlag')}</strong>
              </div>
              <div class="row" style="gap:6px;margin-top:5px;flex-wrap:wrap;">
                ${planDiff.added.length ? `<span class="pill kit mono">+${planDiff.added.length} Neu</span>` : ''}
                ${planDiff.moved.length ? `<span class="pill gold mono">⇄ ${planDiff.moved.length} Geändert/Verschoben</span>` : ''}
                ${planDiff.removed.length ? `<span class="pill danger mono">−${planDiff.removed.length} Entfällt</span>` : ''}
                ${planDiff.totalChanges === 0 ? '<span class="pill mono">Keine Änderungen an offenen Aufgaben</span>' : ''}
                ${pendingProposal.reminders?.length ? `<span class="pill">+${pendingProposal.reminders.length} Vormerkungen</span>` : ''}
                ${pendingProposal.newCatalogItems?.length ? `<span class="pill">+${pendingProposal.newCatalogItems.length} Katalog</span>` : ''}
              </div>
              ${pendingProposal._notes ? `<div class="xs muted" style="margin-top:6px;white-space:pre-wrap;max-height:76px;overflow-y:auto;">${esc(pendingProposal._notes)}</div>` : ''}
            </div>
            <div class="row" style="gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm" id="wk-diff-cancel">${icon('x', 13)} Verwerfen</button>
              <button type="button" class="btn btn-sm btn-primary" id="wk-diff-apply">${icon('check', 13)} ${selectedDiffCount < planDiff.totalChanges ? `Auswahl übernehmen (${selectedDiffCount}/${planDiff.totalChanges})` : 'Alle Änderungen übernehmen'}</button>
            </div>
          </div>
          <div class="xs soft" style="margin-top:6px;">
            Tipp: Klicke in Liste oder Kalender auf einzelne markierte Vorschläge, um sie vor dem Übernehmen an- oder abzuwählen. Mit <code>Strg+Z</code> / <code>↶</code> kannst du alles in 1 Schritt rückgängig machen.
          </div>
        </section>
      ` : '<div id="week-diff-mount"></div>'}

      <!-- 1. Hauptansicht direkt oben: Entweder 7-Spalten-Kalender ODER 7-Tage-Checkliste -->
      ${viewMode === 'calendar' ? renderWeekCalendarHtml({ days, calibratedCatalog, estBasis, today, now, planDiff, disabledDiffIds }) : `
        <section class="checklist-section">
          ${days.map((day) => {
            const isToday = day.d === today;
            const uniLabel = isToday && day.uniRemainingMin > 0 && day.uniRemainingMin < day.uniTotalMin
              ? `Uni ${fmtMin(day.uniTotalMin)} (noch ${fmtMin(day.uniRemainingMin)})`
              : `Uni ${fmtMin(day.uniTotalMin)}`;
            return `
              <div class="day-drop-zone" data-drop-day="${day.d}" style="margin-bottom:18px;">
                <div class="day-divider ${isToday ? 'is-today' : ''}">
                  <div class="day-divider-left" style="flex-wrap:wrap;gap:6px;">
                    <span class="day-divider-title">${day.wd}, ${fmtDateShort(day.d)}${isToday ? ' (HEUTE)' : ''}</span>
                    <span class="day-divider-meta" data-edit-note="${day.d}" style="cursor:pointer;" title="Tages-Hinweis bearbeiten">
                      ${day.note ? `| ${esc(day.note)}` : '| + Hinweis'}
                    </span>
                    ${day.uniTotalMin > 0 ? `<span class="pill prod mono" style="font-size:0.7rem;" title="Live-Vorlesungen, Übungen & Workshops">${uniLabel}</span>` : ''}
                    ${day.openLearnMin > 0 ? `<span class="pill learn mono" style="font-size:0.7rem;" title="Offene Lern-, Video- & HA-Zeit">Lernen ~${fmtMin(day.openLearnMin)} offen</span>` : ''}
                  </div>
                  <button class="btn btn-xs btn-ghost" data-add-day="${day.d}">${icon('plus', 12)} Punkt</button>
                </div>

                ${day.lectures.length ? `
                  <div class="row" style="margin-bottom:8px;gap:6px;">
                    ${day.lectures.map((l) => {
                      const cls = l.cancelled ? 'danger' : l.mode === 'video' ? 'purple' : l.effectiveType === 'workshop' ? 'kit' : l.attended ? 'prod' : '';
                      const suffix = l.cancelled
                        ? ' · Fällt aus'
                        : l.mode === 'video'
                          ? ' · Video'
                          : l.effectiveType === 'workshop'
                            ? ' · Workshop'
                            : l.typeOverride === 'exercise'
                              ? ' · Übung'
                              : l.typeOverride === 'lecture'
                                ? ' · VL'
                                : l.attended
                                  ? ' · Besucht'
                                  : '';
                      return `
                        <span class="pill ${cls} ${l.cancelled ? 'strike' : ''}" style="cursor:pointer;"
                          data-lec-open="${esc(l.uid)}" data-lec-date="${day.d}"
                          title="Klicken: Einzeltag-Ausnahme oder Wochentags-Slot-Regel bearbeiten${l.hasSlotRule ? ' (eigene Slot-Regel aktiv)' : ''}">
                          ${l.mode === 'video' ? icon('video', 11) : icon('building', 11)}
                          ${esc(l.shortName)} ${l.start}–${l.end}${suffix}${l.hasSlotRule ? ' · Slot' : ''}
                        </span>
                      `;
                    }).join('')}
                  </div>
                ` : ''}

                <div class="check-list">
                  ${day.items.map((it) => {
                    const est = estimateChecklistItemMinutes(it, calibratedCatalog, estBasis);
                    const logged = Math.max(0, Number(it.loggedMin) || 0);
                    const remEst = logged > 0 && est > logged ? est - logged : est;
                    const remDiff = diffRemovedById.get(it.id);
                    const movFromDiff = diffMovedFromById.get(it.id);
                    const isRemActive = remDiff && !disabledDiffIds.has(remDiff.diffId);
                    const isMovActive = movFromDiff && !disabledDiffIds.has(movFromDiff.diffId);
                    return `
                    <div class="check-item ${it.done ? 'done' : ''} ${isRemActive ? 'diff-removed' : ''} ${isMovActive ? 'diff-moved-from' : ''}" draggable="true" data-drag-chk="${esc(it.id)}">
                      <div class="check-item-main" data-chk-toggle="${esc(it.id)}">
                        <span class="check-box">${it.done ? icon('check', 12) : ''}</span>
                        <div class="row" style="gap:8px;flex:1;">
                          ${it.timeLabel ? `<span class="check-time">${esc(it.timeLabel)}</span>` : ''}
                          <span class="check-text">${esc(it.title)}</span>
                          ${logged > 0 ? `<span class="pill learn mono" title="Bereits teilgeloggte Lernzeit">${!it.done && est > 0 && logged < est ? `${logged}m / ~${est}m` : `${logged}m geloggt`}</span>` : (!it.done && est > 0 ? `<span class="xs soft mono">~${fmtMin(est)}</span>` : '')}
                          ${it.kind === 'a' ? '<span class="pill anki">Anki</span>' : ''}
                          ${it.backlogId ? '<span class="pill">Rückstand</span>' : ''}
                          ${it.pulledFromDate && it.pulledFromDate > it.d ? '<span class="pill kit">Vorgezogen</span>' : ''}
                          ${remDiff ? `<button type="button" class="pill ${isRemActive ? 'danger' : ''}" data-diff-toggle="${esc(remDiff.diffId)}" style="cursor:pointer;border:none;" title="Klicken zum An-/Abwählen">${isRemActive ? '− Entfällt (klick = behalten)' : 'Behalten'}</button>` : ''}
                          ${movFromDiff ? `<span class="pill gold">${isMovActive ? `→ ${WEEKDAYS_DE[parseDateStr(movFromDiff.item.d).getDay()]} ${fmtDateShort(movFromDiff.item.d)}${movFromDiff.item.timeLabel ? ` ${esc(movFromDiff.item.timeLabel)}` : ''}` : 'Verschiebung abgewählt'}</span>` : ''}
                        </div>
                      </div>
                      <div class="check-actions">
                        <span class="desktop-only" style="gap:4px;align-items:center;">
                          ${!it.done ? `<button class="btn btn-xs" data-chk-partial="${esc(it.id)}" title="Teilzeit loggen (Aufgabe bleibt offen)">+ Zeit</button>` : ''}
                          ${!it.done ? `<button class="btn btn-xs btn-ghost" data-chk-shift="${esc(it.id)}" data-delta="-1" title="1 Tag vorziehen">${icon('arrowLeft', 12)}</button>` : ''}
                          ${!it.done ? `<button class="btn btn-xs btn-ghost" data-chk-shift="${esc(it.id)}" data-delta="1" title="1 Tag nach hinten">${icon('arrowRight', 12)}</button>` : ''}
                          ${!it.done ? `<button class="btn btn-xs btn-ghost" data-chk-timer="${esc(it.id)}" data-kind="${esc(it.kind)}" data-dur="${remEst || 45}" title="Timer starten">${icon('play', 12)}</button>` : ''}
                          <button class="btn btn-xs btn-ghost" data-chk-edit="${esc(it.id)}" title="Bearbeiten / Auf anderen Tag legen">${icon('edit', 12)}</button>
                          <button class="btn btn-xs btn-ghost" data-chk-del="${esc(it.id)}" title="Löschen">${icon('x', 13)}</button>
                        </span>
                        <button type="button" class="btn btn-xs btn-ghost mobile-only" data-chk-menu="${esc(it.id)}" aria-label="Aktionen">•••</button>
                      </div>
                    </div>
                  `;
                  }).join('')}
                  ${(diffMovedToByDay[day.d] || []).map((m) => {
                    const checked = !disabledDiffIds.has(m.diffId);
                    const fromWd = WEEKDAYS_DE[parseDateStr(m.before.d).getDay()];
                    return `
                      <div class="check-item diff-row diff-moved ${checked ? '' : 'diff-skipped'}" data-diff-toggle="${esc(m.diffId)}" style="cursor:pointer;" title="Klicken zum An-/Abwählen">
                        <div class="check-item-main">
                          <span class="check-box ${checked ? 'diff-checked' : ''}">${checked ? icon('check', 12) : ''}</span>
                          <div class="row" style="gap:8px;flex:1;">
                            <span class="pill gold">⇄ Geändert</span>
                            ${m.item.timeLabel ? `<span class="check-time">${esc(m.item.timeLabel)}</span>` : ''}
                            <span class="check-text">${esc(m.item.title)}</span>
                            ${m.item.estMin ? `<span class="xs soft mono">~${fmtMin(m.item.estMin)}</span>` : ''}
                            <span class="xs muted">vorher ${fromWd} ${fmtDateShort(m.before.d)}${m.before.timeLabel ? ` ${esc(m.before.timeLabel)}` : ''}</span>
                          </div>
                        </div>
                      </div>
                    `;
                  }).join('')}
                  ${(diffAddedByDay[day.d] || []).map((a) => {
                    const checked = !disabledDiffIds.has(a.diffId);
                    return `
                      <div class="check-item diff-row diff-added ${checked ? '' : 'diff-skipped'}" data-diff-toggle="${esc(a.diffId)}" style="cursor:pointer;" title="Klicken zum An-/Abwählen">
                        <div class="check-item-main">
                          <span class="check-box ${checked ? 'diff-checked' : ''}">${checked ? icon('check', 12) : ''}</span>
                          <div class="row" style="gap:8px;flex:1;">
                            <span class="pill kit">+ Neu</span>
                            ${a.item.timeLabel ? `<span class="check-time">${esc(a.item.timeLabel)}</span>` : ''}
                            <span class="check-text">${esc(a.item.title)}</span>
                            ${a.item.estMin ? `<span class="xs soft mono">~${fmtMin(a.item.estMin)}</span>` : ''}
                          </div>
                        </div>
                      </div>
                    `;
                  }).join('')}
                  ${(!day.items.length && !(diffAddedByDay[day.d]?.length) && !(diffMovedToByDay[day.d]?.length)) ? `<div class="xs soft" style="padding:4px 10px;">Keine Aufgaben eingeplant<span class="desktop-only"> (Punkt aus Wochen-Pensum unten oder anderem Tag hierher ziehen)</span></div>` : ''}
                </div>
              </div>
            `;
          }).join('')}

          <!-- VORMERKEN -->
          <div style="margin-top:8px;">
            <div class="day-divider">
              <div class="day-divider-left">
                <span class="day-divider-title">${icon('bookmark', 13)} VORMERKEN</span>
              </div>
            </div>
            <div class="check-list">
              ${reminders.map((r) => `
                <div class="check-item ${r.done ? 'done' : ''}">
                  <div class="check-item-main" data-rem-toggle="${esc(r.id)}">
                    <span class="check-box">${r.done ? icon('check', 12) : ''}</span>
                    <span class="check-text">${esc(r.text)}</span>
                  </div>
                  <button class="btn btn-xs btn-ghost" data-rem-del="${esc(r.id)}">${icon('x', 13)}</button>
                </div>
              `).join('') || '<div class="xs soft" style="padding:4px 10px;">Keine vorgemerkten Termine.</div>'}
            </div>
            <form id="rem-form" class="row" style="margin-top:10px;">
              <input type="text" id="rem-input" class="input" style="flex:1;" placeholder="Vormerken (z. B. Klausuranmeldung, Abgabe, Info)..." required />
              <button type="submit" class="btn btn-sm">${icon('plus', 14)} Vormerken</button>
            </form>
          </div>
        </section>
      `}

      <!-- 2. Wochen-Pensum (jetzt UNTER Kalender / Liste & einklappbar) -->
      <section class="card ${pensumOpen ? '' : 'collapsed'}" id="week-pensum-card">
        <button type="button" class="collapsible-header" data-wk-collapse="weekPensumOpen" data-wk-target="week-pensum-card">
          <h2 class="card-title">
            ${icon('target', 15)} Wochen-Pensum (aus Stundenplan &amp; Rückstand)
            ${workload.openItems.length > 0
              ? `<span class="pill learn">${workload.openItems.length} offen · ~${fmtMin(workload.totalOpenMin)}</span>`
              : `<span class="pill kit">Alles eingeplant (${workload.scheduledItems.length})</span>`}
          </h2>
          <span class="chevron">${icon('chevron', 16)}</span>
        </button>
        <div class="collapsible-body">
          ${workload.openItems.length ? `
            <p class="xs muted" style="margin:0 0 10px;">
              Das fällt diese Woche laut deinem Stundenplan, deinen Modul-/Slot-Regeln und deinem Rückstand an. Klicke rechts auf einen Wochentag (<strong>Mo–So</strong>) oder ziehe einen Punkt in Liste / Kalender:
            </p>
            <div class="stack-sm" style="gap:7px;">
              ${workload.openItems.map((it) => {
                const badgeCls = it.sourceType === 'video' ? 'purple' : it.sourceType === 'homework' ? 'gold' : it.sourceType === 'backlog' ? 'danger' : it.sourceType === 'custom_slot' ? 'kit' : 'learn';
                const badgeTxt = it.sourceType === 'video' ? 'Video' : it.sourceType === 'homework' ? 'HA' : it.sourceType === 'backlog' ? 'Rückstand' : it.sourceType === 'custom_slot' ? 'Slot-Trigger' : 'Nacharbeit';
                return `
                  <div class="pensum-row" draggable="true" data-drag-wl="${esc(it.originKey)}" data-wl-dur="${it.estMin}">
                    <div style="min-width:200px;flex:1;">
                      <div class="row" style="gap:6px;flex-wrap:wrap;">
                        <span class="pill ${badgeCls}">${badgeTxt}</span>
                        <strong class="small">${esc(it.title)}</strong>
                      </div>
                      <div class="row" style="gap:8px;margin-top:4px;flex-wrap:wrap;">
                        ${renderTimeBadgesHtml({ customMin: it.customMin, avgRealMin: it.avgRealMin, p75RealMin: it.p75RealMin, sampleCount: it.sampleCount, basis: estBasis })}
                        <span class="xs soft">${esc(it.reason)}</span>
                      </div>
                    </div>
                    <div class="row" style="gap:6px;flex-wrap:nowrap;">
                      <div class="day-assign-bar">
                        ${days.map((day) => `
                          <button type="button" class="day-assign-btn ${day.d === today ? 'is-today' : ''}"
                            data-wl-assign="${esc(it.originKey)}" data-wl-day="${day.d}"
                            title="Auf ${day.wd} (${fmtDateShort(day.d)}) legen · aktuell Uni ${fmtMin(day.uniTotalMin)}, Lernen ~${fmtMin(day.openLearnMin)}">${day.wd}</button>
                        `).join('')}
                      </div>
                      ${it.sourceType !== 'backlog' ? `<button type="button" class="btn btn-xs btn-ghost" data-wl-dismiss="${esc(it.originKey)}" title="Für diese Woche ausblenden">${icon('x', 12)}</button>` : ''}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          ` : `
            <div class="xs muted">
              ${workload.items.length
                ? 'Alle voraussichtlichen Aufgaben dieser Woche sind bereits auf Tage verteilt oder erledigt.'
                : 'Für diese Woche wurden keine automatischen Aufgaben aus dem Stundenplan erkannt. Prüfe ggf. deine Modul-Regeln oder lade eine .ics-Datei.'}
            </div>
          `}

          ${(workload.scheduledItems.length || workload.dismissedItems.length) ? `
            <details style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border);">
              <summary class="xs muted" style="cursor:pointer;">
                Bereits verteilt (${workload.scheduledItems.length})${workload.dismissedItems.length ? ` · Ausgeblendet (${workload.dismissedItems.length})` : ''}
              </summary>
              <div class="stack-sm" style="margin-top:8px;gap:6px;">
                ${workload.scheduledItems.map((it) => `
                  <div class="pensum-row is-scheduled">
                    <div class="row" style="gap:6px;">
                      <span class="pill kit">${it.status === 'done' ? '✓ Erledigt' : `✓ ${WEEKDAYS_DE[parseDateStr(it.scheduledDate).getDay()]} ${fmtDateShort(it.scheduledDate)}`}</span>
                      <span class="small">${esc(it.title)}</span>
                      ${it.scheduledTimeLabel ? `<span class="xs mono muted">${esc(it.scheduledTimeLabel)}</span>` : ''}
                    </div>
                    <span class="xs mono soft">~${fmtMin(it.estMin)}</span>
                  </div>
                `).join('')}
                ${workload.dismissedItems.map((it) => `
                  <div class="pensum-row is-scheduled">
                    <span class="small muted">${esc(it.title)}</span>
                    <button type="button" class="btn btn-xs" data-wl-restore="${esc(it.originKey)}">Wieder einblenden</button>
                  </div>
                `).join('')}
              </div>
            </details>
          ` : ''}
        </div>
      </section>

      <!-- 3. Eigene Termine & Offener Rückstand (einklappbar) -->
      <section class="card ${eventsOpen ? '' : 'collapsed'}" id="week-events-card">
        <button type="button" class="collapsible-header" data-wk-collapse="weekEventsOpen" data-wk-target="week-events-card">
          <h2 class="card-title">
            ${icon('calendar', 15)} Eigene Termine &amp; Rückstand
            <span class="pill">${customEvents.length} Termine</span>
            ${openBacklogCount > 0 ? `<span class="pill prod">${openBacklogCount} Rückstand</span>` : ''}
          </h2>
          <span class="chevron">${icon('chevron', 16)}</span>
        </button>
        <div class="collapsible-body">
          <div class="grid-2">
            <div id="custom-events-card">
              <div class="row-between" style="margin-bottom:8px;">
                <strong class="small">${icon('calendar', 14)} Eigene Termine &amp; Workshops (${customEvents.length})</strong>
                <button class="btn btn-xs btn-primary" id="btn-add-custom">${icon('plus', 12)} Termin</button>
              </div>
              <p class="xs muted" style="margin-top:0;">
                Einmalige Termine, mehrtägige Workshops (z. B. MKL-Workshop), 14-tägige oder wöchentliche Termine.
              </p>
              <div class="entry-list">
                ${customEvents.map((c) => `
                  <div class="entry-row">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:600;font-size:0.88rem;">${esc(c.title)}</div>
                      <div class="xs muted mono">
                        ${esc(formatCustomEventSchedule(c))} · ${esc(c.start)}–${esc(c.end)}
                        · ${c.eventType === 'lecture' ? 'VL' : c.eventType === 'workshop' ? 'Workshop' : 'Übung/Tut'}${c.liveReviewMinutes > 0 ? ` · Nacharb. ~${c.liveReviewMinutes}m` : ''}${c.location ? ` · ${esc(c.location)}` : ''}
                      </div>
                    </div>
                    <div class="row" style="gap:4px;flex-wrap:nowrap;">
                      <button class="btn btn-xs" data-edit-custom="${esc(c.id)}">Ändern</button>
                      <button class="btn btn-xs btn-ghost" data-del-custom="${esc(c.id)}" title="Löschen">${icon('x', 13)}</button>
                    </div>
                  </div>
                `).join('') || '<div class="xs soft">Noch keine eigenen Termine. Klicke auf „+ Termin“.</div>'}
              </div>
            </div>

            <div>
              <div class="row-between" style="margin-bottom:8px;">
                <strong class="small">${icon('list', 14)} Offener Rückstand (${openBacklogCount})</strong>
              </div>
              <p class="xs muted" style="margin-top:0;">
                Altlasten (offene Videos, Ankis, HAs), die du im Wochen-Pensum auf passende Tage verteilen kannst.
              </p>
              <div class="entry-list" style="margin-bottom:10px;">
                ${backlog.map((b) => {
                  const badge = b.status === 'done'
                    ? '<span class="pill kit">Erledigt</span>'
                    : b.status === 'overdue'
                      ? `<span class="pill danger">Überfällig (${fmtDateShort(b.scheduledDate)})</span>`
                      : b.status === 'scheduled'
                        ? `<span class="pill learn">Geplant ${fmtDateShort(b.scheduledDate)}</span>`
                        : '<span class="pill prod">Offen</span>';
                  return `
                    <div class="entry-row ${b.status === 'done' ? 'non-counting' : ''}">
                      <div class="row" style="gap:8px;flex:1;min-width:0;">
                        <span class="check-box" style="cursor:pointer;${b.status === 'done' ? 'background:var(--accent);border-color:var(--accent);' : ''}" data-bl-toggle="${esc(b.id)}">${b.status === 'done' ? icon('check', 12) : ''}</span>
                        <div style="min-width:0;">
                          <div class="small ${b.status === 'done' ? 'strike' : ''}" style="font-weight:580;">${esc(b.title)}</div>
                          <div class="row" style="gap:6px;margin-top:2px;">
                            ${badge}
                            ${b.estMin ? `<span class="xs soft mono">~${fmtMin(b.estMin)}</span>` : ''}
                          </div>
                        </div>
                      </div>
                      <div class="row" style="gap:4px;flex-wrap:nowrap;">
                        ${b.status === 'open' || b.status === 'overdue' ? `<button class="btn btn-xs" data-bl-today="${esc(b.id)}" title="Auf heute einplanen">Heute</button>` : ''}
                        <button class="btn btn-xs btn-ghost" data-bl-del="${esc(b.id)}">${icon('x', 13)}</button>
                      </div>
                    </div>
                  `;
                }).join('') || '<div class="xs soft">Kein offener Rückstand – alles im Takt.</div>'}
              </div>
              <form id="bl-form" class="row">
                <input type="text" id="bl-title" class="input" style="flex:1;min-width:150px;" placeholder="z. B. HM: 1 offenes VL-Video" required />
                <input type="number" id="bl-min" class="input mono" style="width:76px;" min="10" max="480" value="90" title="Geschätzte Minuten" />
                <button type="submit" class="btn btn-primary btn-sm">${icon('plus', 14)}</button>
              </form>
            </div>
          </div>
        </div>
      </section>

      <!-- 4. Aufgaben-Katalog (einklappbar, standardmäßig eingeklappt) -->
      <section class="card ${catalogOpen ? '' : 'collapsed'}" id="task-catalog-card">
        <button type="button" class="collapsible-header" data-wk-collapse="weekCatalogOpen" data-wk-target="task-catalog-card">
          <h2 class="card-title">
            ${icon('layers', 15)} Aufgaben-Katalog (${calibratedCatalog.length})
            <span class="xs muted" style="font-weight:400;">Eigene Richtzeiten · Ø · P75</span>
          </h2>
          <span class="chevron">${icon('chevron', 16)}</span>
        </button>
        <div class="collapsible-body">
          <div class="row-between" style="margin-bottom:10px;gap:8px;flex-wrap:wrap;">
            <span class="xs muted">Deine eigenen Richtzeiten neben echtem Ø &amp; P75 — jederzeit frei bearbeitbar und oben per 1 Klick umschaltbar.</span>
            <button class="btn btn-xs btn-primary" id="btn-add-catalog">${icon('plus', 12)} Baustein</button>
          </div>
          <div class="grid-2">
            ${calibratedCatalog.map((c) => `
              <div class="entry-row">
                <div style="min-width:0;flex:1;">
                  <div class="row" style="gap:6px;flex-wrap:wrap;">
                    <span class="pill">${esc(c.subject || 'Allgemein')}</span>
                    <span style="font-weight:600;font-size:0.86rem;">${esc(c.title)}</span>
                    ${c.source === 'ai' ? '<span class="pill purple">KI</span>' : ''}
                  </div>
                  <div class="row" style="gap:6px;margin-top:4px;flex-wrap:wrap;">
                    ${renderTimeBadgesHtml({ customMin: c.customMin, avgRealMin: c.avgRealMin, p75RealMin: c.p75RealMin, sampleCount: c.sampleCount, basis: estBasis })}
                    ${c.notes ? `<span class="xs soft">${esc(c.notes)}</span>` : ''}
                  </div>
                </div>
                <div class="row" style="gap:4px;flex-wrap:nowrap;">
                  <button class="btn btn-xs" data-plan-cat="${esc(c.id)}" title="Auf einen Tag dieser Woche legen">+ Plan</button>
                  <button class="btn btn-xs btn-ghost" data-edit-cat="${esc(c.id)}" title="Baustein bearbeiten">${icon('edit', 12)}</button>
                </div>
              </div>
            `).join('') || '<div class="small muted">Noch keine Bausteine. Klicke auf „+ Baustein“.</div>'}
          </div>
        </div>
      </section>

      <!-- 5. Modul-Regeln (einklappbar, standardmäßig eingeklappt) -->
      <section class="card ${modulesOpen ? '' : 'collapsed'}" id="week-modules-card">
        <button type="button" class="collapsible-header" data-wk-collapse="weekModulesOpen" data-wk-target="week-modules-card">
          <h2 class="card-title">
            ${icon('sliders', 15)} Modul-Regeln (${modules.length})
            ${Object.keys(store.state.slotRules || {}).length > 0 ? `<span class="pill purple">${Object.keys(store.state.slotRules).length} Slot-Regeln</span>` : ''}
          </h2>
          <span class="chevron">${icon('chevron', 16)}</span>
        </button>
        <div class="collapsible-body">
          <div class="row-between" style="margin-bottom:10px;gap:8px;flex-wrap:wrap;">
            <span class="xs muted">Steuern Wochen-Pensum &amp; Vorlesungs-Automatik. Für abweichende Wochentags-Termine klicke direkt auf einen Termin oder auf „Regel“.</span>
            <div class="row" style="gap:6px;">
              <label class="btn btn-xs" style="cursor:pointer;">
                ${icon('upload', 12)} .ics
                <input type="file" accept=".ics,text/calendar" id="wk-ics-upload-2" class="hidden" />
              </label>
              <button class="btn btn-xs btn-primary" id="btn-add-module">${icon('plus', 12)} Fach</button>
            </div>
          </div>
          <div class="grid-2">
            ${modules.map((m) => {
              const cal = calByMod[m.id];
              const slotCnt = slotRuleCountByMod[m.id] || 0;
              return `
              <div class="entry-row">
                <div>
                  <div class="row" style="gap:6px;flex-wrap:wrap;">
                    <span style="font-weight:620;">${esc(m.shortName)}</span>
                    ${slotCnt > 0 ? `<span class="pill purple">${slotCnt} Slot${slotCnt > 1 ? 's' : ''}</span>` : ''}
                  </div>
                  <div class="xs muted">
                    ${m.attendance === 'live'
                      ? `Live${m.liveReviewMinutes > 0 ? ` · Nacharb. ~${m.liveReviewMinutes}m` : ' · keine Nacharb.'}`
                      : m.attendance === 'video'
                        ? `Video (~${m.videoStudyMinutes || 110}m)`
                        : 'Übersprungen'}
                    ${m.createsAnki ? ' · Ankis' : ''}
                    ${m.triggersHomework ? ` · HA (${m.homeworkMode === 'understanding' ? 'Verständnis' : 'Abgabe'})` : ''}
                  </div>
                </div>
                <div class="row" style="gap:5px;flex-wrap:nowrap;">
                  ${cal ? `<button class="btn btn-xs btn-primary" data-cal-apply="${esc(m.id)}" data-cal-act="${esc(cal.taetigkeit)}" data-cal-min="${cal.p75Min}" title="Oberes Ende (P75) aus ${cal.anzahl} Sessions · reiner Ø ${cal.echterSchnittMin}m">P75 ${cal.p75Min}m</button>` : ''}
                  <button class="btn btn-xs" data-edit-mod="${esc(m.id)}">Regel</button>
                </div>
              </div>
            `;
            }).join('') || '<div class="small muted">Lade eine .ics-Datei oder lege deine Fächer manuell an.</div>'}
          </div>
        </div>
      </section>
    </div>
  `;

  // ---------- Navigation, View Switcher, Time Basis & Tools Menu ----------
  const viewCtx = { toast, navigate, openModal, closeModal, promptLogFromChecklist };
  root.querySelector('#wk-prev')?.addEventListener('click', () => { weekOffset--; renderWeekView(root, viewCtx); });
  root.querySelector('#wk-now')?.addEventListener('click', () => { weekOffset = 0; renderWeekView(root, viewCtx); });
  root.querySelector('#wk-next')?.addEventListener('click', () => { weekOffset++; renderWeekView(root, viewCtx); });

  root.querySelectorAll('[data-wk-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-wk-view');
      if (next === viewMode) return;
      store.state.ui.weekViewMode = next;
      store.save({ skipSync: true, silent: true });
      renderWeekView(root, viewCtx);
    });
  });

  root.querySelectorAll('[data-est-basis]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-est-basis');
      if (next === estBasis) return;
      store.setEstBasis(next);
      toast(`Zeitbasis: ${basisLabels[next]}.`, 'ok');
    });
  });

  const openAndScrollCard = (uiKey, cardId) => {
    const card = root.querySelector(`#${cardId}`);
    if (!card) return;
    if (card.classList.contains('collapsed')) {
      card.classList.remove('collapsed');
      store.state.ui[uiKey] = true;
      store.save({ skipSync: true, silent: true });
    }
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  root.querySelector('#wk-jump-catalog')?.addEventListener('click', () => openAndScrollCard('weekCatalogOpen', 'task-catalog-card'));
  root.querySelector('#wk-jump-pensum')?.addEventListener('click', () => openAndScrollCard('weekPensumOpen', 'week-pensum-card'));

  root.querySelectorAll('[data-wk-collapse]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uiKey = btn.getAttribute('data-wk-collapse');
      const targetId = btn.getAttribute('data-wk-target');
      const card = root.querySelector(`#${targetId}`);
      if (!card || !uiKey) return;
      const isNowOpen = card.classList.contains('collapsed');
      card.classList.toggle('collapsed', !isNowOpen);
      store.state.ui[uiKey] = isNowOpen;
      store.save({ skipSync: true, silent: true });
    });
  });

  if (activeToolsMenuClose) {
    document.removeEventListener('click', activeToolsMenuClose);
    activeToolsMenuClose = null;
  }
  const toolsBtn = root.querySelector('#wk-tools-btn');
  const toolsMenu = root.querySelector('#wk-tools-menu');
  const closeToolsMenu = () => {
    toolsMenu?.classList.add('hidden');
    toolsBtn?.setAttribute('aria-expanded', 'false');
  };
  toolsBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = toolsMenu.classList.toggle('hidden');
    toolsBtn.setAttribute('aria-expanded', String(!isHidden));
  });
  activeToolsMenuClose = (e) => {
    if (!toolsMenu || toolsMenu.classList.contains('hidden')) return;
    if (!toolsMenu.contains(e.target) && e.target !== toolsBtn) closeToolsMenu();
  };
  document.addEventListener('click', activeToolsMenuClose);

  root.querySelector('#wk-pro-opt')?.addEventListener('click', async () => {
    closeToolsMenu();
    try {
      await navigator.clipboard.writeText(buildAuditBridgePrompt(weekOffset));
      toast('Optimierungs-Prompt kopiert! Antwort im KI-Planer einfügen → Vergleich erscheint hier.', 'ok');
    } catch {
      toast('Kopieren fehlgeschlagen — öffne KI-Planer.', 'err');
    }
    navigate('planner');
  });

  // ---------- Plan Comparison Banner & Item Toggles ----------
  root.querySelector('#wk-diff-cancel')?.addEventListener('click', () => {
    clearPendingPlanComparison();
    toast('Vergleich geschlossen.');
    renderWeekView(root, viewCtx);
  });

  root.querySelector('#wk-diff-apply')?.addEventListener('click', () => {
    if (!pendingProposal) return;
    const res = applySelectedPlanDiff(currentWeekItems, pendingProposal, disabledDiffIds);
    const parts = [];
    if (res.added) parts.push(`+${res.added} neu`);
    if (res.moved) parts.push(`${res.moved} geändert`);
    if (res.removed) parts.push(`−${res.removed} entfernt`);
    if (res.reminders) parts.push(`+${res.reminders} Vormerkungen`);
    if (res.catalog) parts.push(`+${res.catalog} Katalog`);
    toast(`Übernommen: ${parts.join(', ') || 'Aktualisiert'}.`, 'ok', { undo: true });
  });

  root.querySelectorAll('[data-diff-toggle]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleComparisonDiffId(el.getAttribute('data-diff-toggle'));
      renderWeekView(root, viewCtx);
    });
  });

  // ---------- Wochen-Pensum 1-Click Assign, Dismiss & Restore ----------
  const wlByKey = new Map(workload.items.map((x) => [x.originKey, x]));

  root.querySelectorAll('[data-wl-assign]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-wl-assign');
      const dStr = btn.getAttribute('data-wl-day');
      const wl = wlByKey.get(key);
      if (!wl || !dStr) return;
      scheduleWorkloadItemToDay(wl, dStr);
      const wd = WEEKDAYS_DE[parseDateStr(dStr).getDay()];
      toast(`Auf ${wd}, ${fmtDateShort(dStr)} eingeplant (~${fmtMin(wl.estMin)}).`, 'ok');
    });
  });

  root.querySelectorAll('[data-wl-dismiss]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dismissWeeklyWorkloadItem(btn.getAttribute('data-wl-dismiss'));
      toast('Für diese Woche ausgeblendet.');
    });
  });

  root.querySelectorAll('[data-wl-restore]').forEach((btn) => {
    btn.addEventListener('click', () => {
      restoreWeeklyWorkloadItem(btn.getAttribute('data-wl-restore'));
      toast('Wieder im Wochen-Pensum eingeblendet.', 'ok');
    });
  });

  // ---------- Custom Event Modal (Create + Edit, incl. Multi-Date Workshops & Biweekly) ----------
  const openCustomEventModal = (existing = null, defaults = {}) => {
    const ev = existing || {
      id: '',
      title: '',
      recurrence: defaults.recurrence || 'once',
      weekday: defaults.weekday ?? 4,
      date: defaults.date || today,
      dates: defaults.date ? [defaults.date] : [today],
      anchorDate: defaults.date || today,
      start: defaults.start || '14:00',
      end: defaults.end || '15:30',
      eventType: defaults.eventType || 'workshop',
      liveReviewMinutes: 0,
      location: ''
    };
    let multiDates = Array.isArray(ev.dates) && ev.dates.length
      ? [...ev.dates]
      : (ev.date ? [ev.date] : [today]);

    openModal(`
      <div class="card-header">
        <h3 class="card-title">${existing ? 'Termin bearbeiten' : 'Eigener Termin / Workshop'}</h3>
        <button class="icon-btn" id="m-close">${icon('x', 15)}</button>
      </div>
      <form id="m-cev-form" class="stack">
        <div class="field"><label>Bezeichnung</label><input class="input" id="mc-name" value="${esc(ev.title)}" placeholder="z. B. MKL-Workshop (Block 4) oder TM-Tutorium" required /></div>
        <div class="field-grid">
          <div class="field">
            <label>Rhythmus</label>
            <select class="input" id="mc-rec">
              <option value="once" ${ev.recurrence === 'once' ? 'selected' : ''}>Einmaliges Datum</option>
              <option value="dates" ${ev.recurrence === 'dates' ? 'selected' : ''}>Mehrere Einzeltermine (z. B. Workshop)</option>
              <option value="biweekly" ${ev.recurrence === 'biweekly' ? 'selected' : ''}>Alle 2 Wochen (14-tägig)</option>
              <option value="weekly" ${ev.recurrence === 'weekly' ? 'selected' : ''}>Wöchentlich</option>
            </select>
          </div>
          <div class="field ${ev.recurrence === 'weekly' ? '' : 'hidden'}" id="mc-wd-wrap">
            <label>Wochentag</label>
            <select class="input" id="mc-wd">
              ${[1, 2, 3, 4, 5, 6, 0].map((wd) => `<option value="${wd}" ${Number(ev.weekday) === wd ? 'selected' : ''}>${['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'][wd]}</option>`).join('')}
            </select>
          </div>
          <div class="field ${ev.recurrence === 'once' || ev.recurrence === 'biweekly' ? '' : 'hidden'}" id="mc-dt-wrap">
            <label id="mc-dt-lbl">${ev.recurrence === 'biweekly' ? 'Start-Datum (alle 14 Tage)' : 'Datum'}</label>
            <input type="date" class="input mono" id="mc-dt" value="${esc(ev.recurrence === 'biweekly' ? (ev.anchorDate || ev.date || today) : (ev.date || today))}" />
          </div>
        </div>

        <div class="field ${ev.recurrence === 'dates' ? '' : 'hidden'}" id="mc-dates-wrap">
          <label>Einzelne Termine hinzufügen (z. B. 02.12., 13.01., 03.02.)</label>
          <div class="row" style="gap:6px;">
            <input type="date" class="input mono" id="mc-multi-inp" value="${esc(defaults.date || today)}" style="flex:1;" />
            <button type="button" class="btn btn-sm" id="mc-multi-add">${icon('plus', 13)} Hinzufügen</button>
          </div>
          <div class="date-chip-list" id="mc-multi-list"></div>
        </div>

        <div class="field-grid">
          <div class="field"><label>Start</label><input type="time" class="input mono" id="mc-st" value="${esc(ev.start || '14:00')}" required /></div>
          <div class="field"><label>Ende</label><input type="time" class="input mono" id="mc-en" value="${esc(ev.end || '15:30')}" required /></div>
        </div>
        <div class="field-grid">
          <div class="field">
            <label>Typ</label>
            <select class="input" id="mc-type">
              <option value="workshop" ${ev.eventType === 'workshop' ? 'selected' : ''}>Workshop / Sondertermin</option>
              <option value="exercise" ${ev.eventType === 'exercise' ? 'selected' : ''}>Übung / Tutorium</option>
              <option value="lecture" ${ev.eventType === 'lecture' ? 'selected' : ''}>Vorlesung</option>
            </select>
          </div>
          <div class="field">
            <label>Vor-/Nacharbeit (min, opt.)</label>
            <input type="number" class="input mono" id="mc-rev-min" min="0" max="360" value="${Number(ev.liveReviewMinutes) || 0}" />
          </div>
        </div>
        <div class="field"><label>Ort / Raum (optional)</label><input class="input" id="mc-loc" value="${esc(ev.location || '')}" placeholder="z. B. Geb. 10.23 / Raum 101" /></div>
        <div class="row-between">
          ${existing ? `<button type="button" class="btn btn-sm btn-danger" id="mc-del">Löschen</button>` : '<span></span>'}
          <button type="submit" class="btn btn-primary btn-sm">Speichern</button>
        </div>
      </form>
    `, (modalEl) => {
      modalEl.querySelector('#m-close')?.addEventListener('click', closeModal);
      const recSel = modalEl.querySelector('#mc-rec');
      const typeSel = modalEl.querySelector('#mc-type');
      const revInp = modalEl.querySelector('#mc-rev-min');
      const multiListEl = modalEl.querySelector('#mc-multi-list');
      const multiInp = modalEl.querySelector('#mc-multi-inp');

      const renderMultiChips = () => {
        multiDates = Array.from(new Set(multiDates)).sort();
        multiListEl.innerHTML = multiDates.map((d) => `
          <span class="date-chip">
            ${WEEKDAYS_DE[parseDateStr(d).getDay()]} ${fmtDateShort(d)} (${d.slice(0, 4)})
            <button type="button" data-rm-dt="${d}" title="Entfernen">×</button>
          </span>
        `).join('') || '<span class="xs soft">Noch kein Datum gewählt.</span>';
        multiListEl.querySelectorAll('[data-rm-dt]').forEach((b) => {
          b.addEventListener('click', () => {
            multiDates = multiDates.filter((x) => x !== b.getAttribute('data-rm-dt'));
            renderMultiChips();
          });
        });
      };
      renderMultiChips();

      modalEl.querySelector('#mc-multi-add')?.addEventListener('click', () => {
        const val = multiInp?.value;
        if (val && !multiDates.includes(val)) {
          multiDates.push(val);
          renderMultiChips();
        }
      });

      const syncRecVisibility = () => {
        const v = recSel.value;
        modalEl.querySelector('#mc-wd-wrap').classList.toggle('hidden', v !== 'weekly');
        modalEl.querySelector('#mc-dt-wrap').classList.toggle('hidden', v !== 'once' && v !== 'biweekly');
        modalEl.querySelector('#mc-dates-wrap').classList.toggle('hidden', v !== 'dates');
        const lbl = modalEl.querySelector('#mc-dt-lbl');
        if (lbl) lbl.textContent = v === 'biweekly' ? 'Start-Datum (alle 14 Tage)' : 'Datum';
      };
      recSel?.addEventListener('change', syncRecVisibility);

      typeSel?.addEventListener('change', () => {
        const curVal = Number(revInp.value) || 0;
        if (typeSel.value === 'lecture' && curVal === 0) revInp.value = '75';
        else if (typeSel.value !== 'lecture' && curVal === 75) revInp.value = '0';
      });

      modalEl.querySelector('#mc-del')?.addEventListener('click', () => {
        if (existing) {
          deleteCustomEvent(existing.id);
          closeModal();
          toast('Termin entfernt.');
        }
      });

      modalEl.querySelector('#m-cev-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const rec = recSel.value;
        if (rec === 'dates' && !multiDates.length) {
          const fallback = multiInp?.value;
          if (fallback) multiDates.push(fallback);
          else { toast('Bitte mindestens ein Datum hinzufügen.', 'err'); return; }
        }
        upsertCustomEvent({
          id: existing ? existing.id : '',
          title: modalEl.querySelector('#mc-name').value,
          recurrence: rec,
          weekday: modalEl.querySelector('#mc-wd').value,
          date: modalEl.querySelector('#mc-dt').value,
          dates: rec === 'dates' ? multiDates : [],
          anchorDate: rec === 'biweekly' ? modalEl.querySelector('#mc-dt').value : '',
          start: modalEl.querySelector('#mc-st').value,
          end: modalEl.querySelector('#mc-en').value,
          eventType: typeSel.value,
          liveReviewMinutes: Math.max(0, Number(revInp.value) || 0),
          location: modalEl.querySelector('#mc-loc').value
        });
        closeModal();
        toast(existing ? 'Termin aktualisiert.' : 'Termin hinzugefügt.', 'ok');
      });
    });
  };

  root.querySelector('#wk-quick-event')?.addEventListener('click', () => openCustomEventModal(null));
  root.querySelector('#btn-add-custom')?.addEventListener('click', () => openCustomEventModal(null));
  root.querySelectorAll('[data-edit-custom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ev = customEvents.find((x) => x.id === btn.getAttribute('data-edit-custom'));
      if (ev) openCustomEventModal(ev);
    });
  });
  root.querySelectorAll('[data-del-custom]').forEach((btn) => {
    btn.addEventListener('click', () => { deleteCustomEvent(btn.getAttribute('data-del-custom')); toast('Termin entfernt.'); });
  });

  // ---------- Add / Edit Checklist Item Modal (with Catalog Blueprint Picker + All 3 Time Chips) ----------
  const openCheckItemModal = (existing = null, defaultDate = today, defaultTimeLabel = '', prefillCatalog = null) => {
    const it = existing || {
      d: defaultDate,
      timeLabel: defaultTimeLabel || '',
      title: prefillCatalog ? prefillCatalog.title : '',
      kind: prefillCatalog ? (prefillCatalog.kind || 'l') : 'l',
      estMin: prefillCatalog ? prefillCatalog.effectiveMin : 45,
      catalogId: prefillCatalog ? prefillCatalog.id : ''
    };
    const dayChips = days.map((d) => `
      <button type="button" class="chip ${d.d === it.d ? 'active' : ''}" data-pick-day="${d.d}">${d.wd} ${fmtDateShort(d.d)}</button>
    `).join('');
    const linkedCat = it.catalogId ? calibratedCatalog.find((c) => c.id === it.catalogId) : null;

    openModal(`
      <div class="card-header">
        <h3 class="card-title">${existing ? 'Aufgabe bearbeiten / verschieben' : 'Neue Aufgabe einplanen'}</h3>
        <button class="icon-btn" id="m-close">${icon('x', 15)}</button>
      </div>
      <form id="m-chk-form" class="stack">
        ${!existing && calibratedCatalog.length ? `
          <div class="field">
            <label>Aus Aufgaben-Katalog vorbefüllen (optional)</label>
            <select class="input" id="mc-cat-pick">
              <option value="">— Frei eingeben —</option>
              ${calibratedCatalog.map((c) => `<option value="${esc(c.id)}" ${c.id === it.catalogId ? 'selected' : ''}>${esc(c.subject)} · ${esc(c.title)} (Eigene ${c.customMin}m${c.avgRealMin ? ` · Ø ${c.avgRealMin}m` : ''}${c.p75RealMin ? ` · P75 ${c.p75RealMin}m` : ''})</option>`).join('')}
            </select>
          </div>
        ` : ''}
        <div class="field"><label>Aufgabe</label><input class="input" id="mc-title" value="${esc(it.title)}" placeholder="z. B. HM: VL-Video durcharbeiten" required /></div>
        <div class="field">
          <label>Schnell auf Wochentag legen</label>
          <div class="chip-row">${dayChips}</div>
        </div>
        <div class="field-grid">
          <div class="field"><label>Tag (Datum)</label><input type="date" class="input mono" id="mc-date" value="${esc(it.d)}" required /></div>
          <div class="field"><label>Zeitfenster (optional, für Kalender)</label><input class="input mono" id="mc-time" value="${esc(it.timeLabel || '')}" placeholder="z. B. 11:30–13:00" /></div>
        </div>
        <div class="field-grid">
          <div class="field">
            <label>Kategorie</label>
            <select class="input" id="mc-kind">
              <option value="l" ${it.kind === 'l' ? 'selected' : ''}>Lernen / Video / HA</option>
              <option value="a" ${it.kind === 'a' ? 'selected' : ''}>Anki</option>
              <option value="p" ${it.kind === 'p' ? 'selected' : ''}>Vorlesung / Orga</option>
            </select>
          </div>
          <div class="field">
            <label>Dauer (min)</label>
            <input type="number" class="input mono" id="mc-est" min="0" max="480" value="${existing ? estimateChecklistItemMinutes(existing, calibratedCatalog, estBasis) : (it.estMin || 45)}" />
          </div>
        </div>
        <div id="mc-time-picks" class="chip-row">${linkedCat ? `
          <button type="button" class="chip" data-set-est="${linkedCat.customMin}">Eigene: ${linkedCat.customMin}m</button>
          ${linkedCat.avgRealMin ? `<button type="button" class="chip" data-set-est="${linkedCat.avgRealMin}">Ø Echt: ${linkedCat.avgRealMin}m</button>` : ''}
          ${linkedCat.p75RealMin ? `<button type="button" class="chip" data-set-est="${linkedCat.p75RealMin}">P75: ${linkedCat.p75RealMin}m</button>` : ''}
        ` : ''}</div>
        <div class="row-between">
          ${existing ? `<button type="button" class="btn btn-sm" id="mc-to-backlog">In Rückstand schieben</button>` : '<span></span>'}
          <button type="submit" class="btn btn-primary btn-sm">Speichern</button>
        </div>
      </form>
    `, (modalEl) => {
      modalEl.querySelector('#m-close')?.addEventListener('click', closeModal);
      let pickedCatalogId = it.catalogId || '';
      const estInp = modalEl.querySelector('#mc-est');
      const initialEstVal = Number(estInp.value) || 0;
      let userTouchedEst = false;

      const bindTimePicks = () => {
        modalEl.querySelectorAll('[data-set-est]').forEach((b) => {
          b.addEventListener('click', () => {
            estInp.value = b.getAttribute('data-set-est');
            userTouchedEst = true;
          });
        });
      };
      bindTimePicks();
      estInp?.addEventListener('input', () => { userTouchedEst = Number(estInp.value) !== initialEstVal; });

      modalEl.querySelector('#mc-cat-pick')?.addEventListener('change', (e) => {
        const cid = e.target.value;
        const cat = calibratedCatalog.find((c) => c.id === cid);
        const picksEl = modalEl.querySelector('#mc-time-picks');
        if (!cat) {
          pickedCatalogId = '';
          if (picksEl) picksEl.innerHTML = '';
          return;
        }
        pickedCatalogId = cat.id;
        modalEl.querySelector('#mc-title').value = cat.title;
        modalEl.querySelector('#mc-kind').value = cat.kind || 'l';
        estInp.value = cat.effectiveMin;
        userTouchedEst = false;
        if (picksEl) {
          picksEl.innerHTML = `
            <button type="button" class="chip" data-set-est="${cat.customMin}">Eigene: ${cat.customMin}m</button>
            ${cat.avgRealMin ? `<button type="button" class="chip" data-set-est="${cat.avgRealMin}">Ø Echt: ${cat.avgRealMin}m</button>` : ''}
            ${cat.p75RealMin ? `<button type="button" class="chip" data-set-est="${cat.p75RealMin}">P75: ${cat.p75RealMin}m</button>` : ''}
          `;
          bindTimePicks();
        }
      });

      modalEl.querySelectorAll('[data-pick-day]').forEach((chip) => {
        chip.addEventListener('click', () => {
          const d = chip.getAttribute('data-pick-day');
          modalEl.querySelector('#mc-date').value = d;
          modalEl.querySelectorAll('[data-pick-day]').forEach((c) => c.classList.toggle('active', c === chip));
        });
      });

      modalEl.querySelector('#mc-to-backlog')?.addEventListener('click', () => {
        if (existing) {
          moveChecklistItemToBacklog(existing.id);
          closeModal();
          toast('In den offenen Rückstand verschoben.', 'ok', { undo: true });
        }
      });

      modalEl.querySelector('#m-chk-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const nextDate = modalEl.querySelector('#mc-date').value;
        const nextEst = Number(estInp.value) || 0;
        const patch = {
          d: nextDate,
          timeLabel: modalEl.querySelector('#mc-time').value.trim(),
          title: modalEl.querySelector('#mc-title').value.trim(),
          kind: modalEl.querySelector('#mc-kind').value,
          estMin: nextEst,
          catalogId: pickedCatalogId,
          customEstOverride: userTouchedEst || Boolean(existing?.customEstOverride)
        };
        if (existing) {
          if (nextDate !== existing.d) moveChecklistItemToDate(existing.id, nextDate, { save: false });
          updateChecklistItem(existing.id, patch);
        } else {
          addChecklistItem(patch);
        }
        closeModal();
      });
    });
  };

  // ---------- Calendar Empty-Slot Quick Picker ----------
  const openEmptySlotModal = (dStr, startMin) => {
    const startStr = `${pad2(Math.floor(startMin / 60))}:${pad2(startMin % 60)}`;
    const wd = WEEKDAYS_DE[parseDateStr(dStr).getDay()];
    openModal(`
      <div class="card-header">
        <h3 class="card-title">Einplanen · ${wd}, ${fmtDateShort(dStr)} ab ${startStr}</h3>
        <button class="icon-btn" id="m-close">${icon('x', 15)}</button>
      </div>
      <div class="stack">
        ${workload.openItems.length ? `
          <div>
            <div class="xs muted" style="margin-bottom:6px;">Aus deinem Wochen-Pensum direkt in diese Lücke setzen:</div>
            <div class="entry-list" style="max-height:220px;overflow-y:auto;">
              ${workload.openItems.map((it) => {
                const rng = formatTimeRangeFromMinutes(startMin, it.estMin || 60);
                return `
                  <div class="entry-row" style="padding:7px 9px;">
                    <div style="min-width:0;flex:1;">
                      <div class="small" style="font-weight:600;">${esc(it.title)}</div>
                      <div class="xs muted mono">${rng} (~${fmtMin(it.estMin)})</div>
                    </div>
                    <button type="button" class="btn btn-xs btn-primary" data-slot-wl="${esc(it.originKey)}">Einsetzen</button>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        ` : ''}
        <div class="row" style="gap:8px;flex-wrap:wrap;justify-content:flex-end;">
          <button type="button" class="btn btn-sm" id="slot-new-event">${icon('calendar', 13)} Termin / Workshop ab ${startStr}</button>
          <button type="button" class="btn btn-primary btn-sm" id="slot-new-task">${icon('plus', 13)} Neue Aufgabe ab ${startStr}</button>
        </div>
      </div>
    `, (modalEl) => {
      modalEl.querySelector('#m-close')?.addEventListener('click', closeModal);
      modalEl.querySelectorAll('[data-slot-wl]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const wl = wlByKey.get(btn.getAttribute('data-slot-wl'));
          if (!wl) return;
          const rng = formatTimeRangeFromMinutes(startMin, wl.estMin || 60);
          scheduleWorkloadItemToDay(wl, dStr, rng);
          closeModal();
          toast(`Eingeplant: ${wd} ${rng}`, 'ok');
        });
      });
      modalEl.querySelector('#slot-new-task')?.addEventListener('click', () => {
        closeModal();
        openCheckItemModal(null, dStr, formatTimeRangeFromMinutes(startMin, 60));
      });
      modalEl.querySelector('#slot-new-event')?.addEventListener('click', () => {
        closeModal();
        const endM = Math.min(23 * 60 + 45, startMin + 90);
        const endStr = `${pad2(Math.floor(endM / 60))}:${pad2(endM % 60)}`;
        openCustomEventModal(null, { recurrence: 'once', date: dStr, start: startStr, end: endStr, eventType: 'workshop' });
      });
    });
  };

  // ---------- Bind Calendar Drag/Drop & Empty-Slot Clicks ----------
  if (viewMode === 'calendar') {
    bindWeekCalendarInteractions(root, {
      onDropChecklistToTime: (chkId, targetDate, snappedStartMin) => {
        const it = store.state.checklist.find((x) => x.id === chkId);
        if (!it) return;
        const est = estimateChecklistItemMinutes(it, calibratedCatalog, estBasis);
        const logged = Math.max(0, Number(it.loggedMin) || 0);
        const dur = !it.done && logged > 0 && est > logged ? est - logged : est;
        const rng = formatTimeRangeFromMinutes(snappedStartMin, dur || 45);
        if (it.d !== targetDate) moveChecklistItemToDate(it.id, targetDate, { save: false });
        updateChecklistItem(it.id, { d: targetDate, timeLabel: rng });
        toast(`Geplant: ${WEEKDAYS_DE[parseDateStr(targetDate).getDay()]} ${rng}`, 'ok');
      },
      onDropWorkloadToTime: (originKey, targetDate, snappedStartMin) => {
        const wl = wlByKey.get(originKey);
        if (!wl) return;
        const rng = formatTimeRangeFromMinutes(snappedStartMin, wl.estMin || 60);
        scheduleWorkloadItemToDay(wl, targetDate, rng);
        toast(`Eingeplant: ${WEEKDAYS_DE[parseDateStr(targetDate).getDay()]} ${rng}`, 'ok');
      },
      onClickEmptySlot: openEmptySlotModal
    });
  }

  // ---------- Drag & Drop (Both Checklist Items AND Wochen-Pensum Items) ----------
  let draggedPayload = null;
  root.querySelectorAll('[data-drag-chk]').forEach((el) => {
    el.addEventListener('dragstart', (e) => {
      draggedPayload = el.getAttribute('data-drag-chk');
      el.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', draggedPayload);
      }
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('dragging');
      draggedPayload = null;
      root.querySelectorAll('.day-drop-zone.drag-over, .week-cal-day-col.cal-drag-over').forEach((z) => {
        z.classList.remove('drag-over');
        z.classList.remove('cal-drag-over');
      });
    });
  });

  root.querySelectorAll('[data-drag-wl]').forEach((el) => {
    el.addEventListener('dragstart', (e) => {
      draggedPayload = `wl:${el.getAttribute('data-drag-wl')}`;
      el.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'copyMove';
        e.dataTransfer.setData('text/plain', draggedPayload);
      }
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('dragging');
      draggedPayload = null;
      root.querySelectorAll('.day-drop-zone.drag-over, .week-cal-day-col.cal-drag-over').forEach((z) => {
        z.classList.remove('drag-over');
        z.classList.remove('cal-drag-over');
      });
    });
  });

  root.querySelectorAll('[data-drop-day]').forEach((zone) => {
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      zone.classList.add('drag-over');
    });
    zone.addEventListener('dragleave', (e) => {
      if (!zone.contains(e.relatedTarget)) zone.classList.remove('drag-over');
    });
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('drag-over');
      const payload = draggedPayload || e.dataTransfer?.getData('text/plain');
      const targetDay = zone.getAttribute('data-drop-day');
      const clearTime = zone.getAttribute('data-drop-untimed') === '1';
      if (!payload || !targetDay) return;
      const wd = WEEKDAYS_DE[parseDateStr(targetDay).getDay()];
      if (payload.startsWith('wl:')) {
        const wl = wlByKey.get(payload.slice(3));
        if (wl) {
          scheduleWorkloadItemToDay(wl, targetDay, '');
          toast(`Auf ${wd}, ${fmtDateShort(targetDay)} eingeplant.`, 'ok');
        }
        return;
      }
      const it = store.state.checklist.find((x) => x.id === payload);
      if (!it) return;
      if (clearTime) {
        if (it.d !== targetDay) moveChecklistItemToDate(it.id, targetDay, { save: false });
        updateChecklistItem(it.id, { d: targetDay, timeLabel: '' });
        toast(`Auf ${wd}, ${fmtDateShort(targetDay)} (ohne Uhrzeit) verschoben.`, 'ok');
      } else {
        const res = moveChecklistItemToDate(it.id, targetDay);
        if (res.ok) toast(`Verschoben auf ${wd}, ${fmtDateShort(targetDay)}.`, 'ok');
      }
    });
  });

  // ---------- Semesterplan-Scanner Modal (Optional under Tools) ----------
  root.querySelector('#wk-scan-sem')?.addEventListener('click', () => {
    closeToolsMenu();
    let lastScan = null;
    let scanMode = 'bridge';

    const renderScanPreview = (modalEl, scan) => {
      const previewEl = modalEl.querySelector('#sem-preview');
      previewEl.classList.remove('hidden');
      previewEl.innerHTML = `
        <div class="proposal-card" style="margin-top:0;">
          <div class="row-between" style="margin-bottom:8px;">
            <strong class="small">${esc(scan.summary)}</strong>
            <button class="btn btn-xs btn-primary" id="sem-apply">${icon('check', 12)} Alle übernehmen</button>
          </div>
          <div class="xs muted" style="margin-bottom:6px;">
            ${scan.overrides.length} Tages-Overrides · ${scan.customEvents.length} Zusatztermine · ${scan.reminders.length} Vormerkungen (${esc(scan.modelUsed || '')})
            ${scan.rejectedCount > 0 ? ` · <span style="color:var(--danger);">${scan.rejectedCount} ungültige Einträge verworfen</span>` : ''}
          </div>
          <div class="entry-list" style="max-height:240px;overflow-y:auto;">
            ${scan.overrides.map((o) => `
              <div class="entry-row" style="padding:5px 8px;">
                <span class="xs mono">${fmtDateShort(o.d)} · ${esc(o.matchModule)} ${o.label ? `(${esc(o.label)})` : ''}</span>
                <span class="pill">${o.overrideType === 'exercise' ? 'Übung' : o.overrideType === 'cancelled' ? 'Fällt aus' : 'VL'}</span>
              </div>
            `).join('')}
            ${scan.customEvents.map((e) => `
              <div class="entry-row" style="padding:5px 8px;">
                <span class="xs mono">${fmtDateShort(e.date)} ${esc(e.start)}–${esc(e.end)} · ${esc(e.title)}</span>
                <span class="pill kit">Termin</span>
              </div>
            `).join('')}
            ${scan.reminders.map((r) => `
              <div class="entry-row" style="padding:5px 8px;">
                <span class="xs">${esc(r)}</span>
                <span class="pill">Vormerken</span>
              </div>
            `).join('')}
          </div>
        </div>
      `;
      previewEl.querySelector('#sem-apply')?.addEventListener('click', () => {
        const res = applySemesterScanResult(scan);
        closeModal();
        toast(`Übernommen: ${res.appliedOverrides} Overrides, ${res.addedEvents} Termine, ${res.addedReminders} Vormerkungen.`, 'ok', { undo: true });
      });
    };

    openModal(`
      <div class="card-header">
        <h3 class="card-title">Semesterplan einlesen (Pro-Bridge & API)</h3>
        <button class="icon-btn" id="m-close">${icon('x', 15)}</button>
      </div>
      <div class="row-between" style="margin-bottom:10px;">
        <div class="segmented">
          <button type="button" data-sem-mode="bridge" class="active">Gemini-Pro-Bridge</button>
          <button type="button" data-sem-mode="api">Direkt per API</button>
        </div>
        <span class="xs soft">Empfohlen bei API-Spikes: Bridge</span>
      </div>
      <div class="stack">
        <div class="field">
          <label>Hinweis (optional)</label>
          <input type="text" id="sem-hint" class="input" placeholder="z. B. MKL-Plan · Ich bin in Block 4 (Mi 14:00–15:30)" />
        </div>
        <div id="sem-panel-bridge" class="stack">
          <p class="xs muted" style="margin:0;">
            1. Prompt kopieren → 2. Zusammen mit deinem Semesterplan-Screenshot in <strong>Gemini Pro</strong> schicken → 3. JSON-Antwort hier einfügen.
          </p>
          <div class="row">
            <button type="button" class="btn btn-primary btn-sm" id="sem-copy-prompt">${icon('copy', 13)} Scan-Prompt kopieren</button>
          </div>
          <textarea id="sem-bridge-paste" class="input mono" style="min-height:110px;" placeholder="JSON-Antwort hier einfügen..."></textarea>
          <div class="row">
            <button type="button" class="btn btn-primary btn-sm" id="sem-bridge-parse">${icon('check', 13)} Vorschau erzeugen</button>
            <span class="xs muted" id="sem-bridge-status"></span>
          </div>
        </div>
        <div id="sem-panel-api" class="stack hidden">
          <div class="field">
            <label>Screenshot / Bild auswählen (PNG, JPG, WebP)</label>
            <input type="file" id="sem-file" accept="image/*" class="input" />
          </div>
          <div class="row">
            <button type="button" class="btn btn-primary btn-sm" id="sem-analyze">${icon('spark', 14)} Mit Gemini-API analysieren</button>
            <span class="xs muted" id="sem-status"></span>
          </div>
        </div>
        <div id="sem-preview" class="hidden stack"></div>
      </div>
    `, (modalEl) => {
      modalEl.querySelector('#m-close')?.addEventListener('click', closeModal);
      modalEl.querySelectorAll('[data-sem-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          scanMode = btn.getAttribute('data-sem-mode');
          modalEl.querySelectorAll('[data-sem-mode]').forEach((b) => b.classList.toggle('active', b === btn));
          modalEl.querySelector('#sem-panel-bridge').classList.toggle('hidden', scanMode !== 'bridge');
          modalEl.querySelector('#sem-panel-api').classList.toggle('hidden', scanMode !== 'api');
        });
      });
      modalEl.querySelector('#sem-copy-prompt')?.addEventListener('click', async () => {
        const hint = modalEl.querySelector('#sem-hint').value.trim();
        try {
          await navigator.clipboard.writeText(buildSemesterScanBridgePrompt(hint));
          toast('Semesterplan-Prompt kopiert!', 'ok');
        } catch {
          toast('Kopieren fehlgeschlagen.', 'err');
        }
      });
      modalEl.querySelector('#sem-bridge-parse')?.addEventListener('click', () => {
        const raw = modalEl.querySelector('#sem-bridge-paste').value;
        const st = modalEl.querySelector('#sem-bridge-status');
        try {
          lastScan = parseSemesterScanReply(raw, 'Gemini Pro (Bridge)');
          st.textContent = 'Antwort erkannt!';
          renderScanPreview(modalEl, lastScan);
        } catch (err) {
          st.textContent = '';
          toast(`JSON-Fehler: ${err.message}`, 'err');
        }
      });
      modalEl.querySelector('#sem-analyze')?.addEventListener('click', async () => {
        const file = modalEl.querySelector('#sem-file')?.files?.[0];
        if (!file) { toast('Bitte zuerst ein Bild auswählen.', 'err'); return; }
        const statusEl = modalEl.querySelector('#sem-status');
        const btn = modalEl.querySelector('#sem-analyze');
        btn.disabled = true;
        statusEl.textContent = 'Analysiere Bild...';
        try {
          const base64Data = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.onerror = () => reject(new Error('Datei konnte nicht gelesen werden.'));
            reader.readAsDataURL(file);
          });
          lastScan = await scanSemesterPlanImage({
            base64Data,
            mimeType: file.type || 'image/png',
            userHint: modalEl.querySelector('#sem-hint').value.trim()
          });
          statusEl.textContent = `Fertig (${lastScan.modelUsed})`;
          renderScanPreview(modalEl, lastScan);
        } catch (err) {
          statusEl.textContent = '';
          toast(`Scanner-Fehler: ${err.message}`, 'err');
        } finally {
          btn.disabled = false;
        }
      });
    });
  });

  // ---------- 1-click Calibration apply, Text Copy, ICS Upload ----------
  root.querySelectorAll('[data-cal-apply]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-cal-apply');
      const act = btn.getAttribute('data-cal-act');
      const min = Number(btn.getAttribute('data-cal-min'));
      const mod = store.state.modules[id];
      if (!mod || !min) return;
      if (act === 'video') { mod.videoStudyMinutes = min; mod.studyMinutes = min; }
      else { mod.liveReviewMinutes = min; }
      store.touchMapKey('modules', id);
      store.save();
      toast(`${mod.shortName} auf P75 ${min} min übernommen.`, 'ok');
    });
  });

  root.querySelector('#wk-copy-text')?.addEventListener('click', async () => {
    closeToolsMenu();
    try { await navigator.clipboard.writeText(exportWeekChecklistAsText(monday)); toast('Checkliste kopiert.', 'ok'); }
    catch { toast('Kopieren fehlgeschlagen.', 'err'); }
  });

  const handleIcs = (input) => {
    input?.addEventListener('change', async () => {
      const f = input.files?.[0];
      if (!f) return;
      closeToolsMenu();
      const res = syncModulesFromIcs(store, await f.text());
      toast(`Stundenplan geladen: ${res.totalEvents} Serientermine, ${res.modulesAdded} neue Fächer.`, 'ok');
    });
  };
  handleIcs(root.querySelector('#wk-ics-upload'));
  handleIcs(root.querySelector('#wk-ics-upload-2'));
  handleIcs(root.querySelector('#wk-ics-upload-menu'));

  // ---------- Checklist Actions (shared between List & Calendar views) ----------
  root.querySelectorAll('[data-chk-toggle]').forEach((el) => {
    el.addEventListener('click', () => {
      const updated = toggleChecklistItem(el.getAttribute('data-chk-toggle'));
      if (updated && updated.done && promptLogFromChecklist) promptLogFromChecklist(updated);
    });
  });
  root.querySelectorAll('[data-chk-partial]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const it = store.state.checklist.find((x) => x.id === btn.getAttribute('data-chk-partial'));
      if (it && promptLogFromChecklist) promptLogFromChecklist(it, { partial: true });
    });
  });
  root.querySelectorAll('[data-chk-shift]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-chk-shift');
      const delta = Number(btn.getAttribute('data-delta'));
      const res = shiftChecklistItemByDays(id, delta);
      if (res.ok) {
        const targetWd = WEEKDAYS_DE[parseDateStr(res.targetDate).getDay()];
        toast(`Verschoben auf ${targetWd}, ${fmtDateShort(res.targetDate)}.`, 'ok');
      }
    });
  });
  root.querySelectorAll('[data-chk-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      deleteChecklistItem(btn.getAttribute('data-chk-del'));
      toast('Punkt gelöscht.', '', { undo: true });
    });
  });
  root.querySelectorAll('[data-chk-timer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const chkId = btn.getAttribute('data-chk-timer');
      const it = store.state.checklist.find((x) => x.id === chkId);
      const meta = it ? inferMetaFromChecklistItem(it) : { kind: btn.getAttribute('data-kind') || 'l', mod: '', act: '' };
      const catId = it?.catalogId || (meta.kind !== 'a' ? (store.matchCatalogItemForText(it?.title || '', meta.act, meta.mod)?.id || '') : '');
      store.startTimer({
        mode: 'countdown',
        kind: btn.getAttribute('data-kind') || meta.kind || 'l',
        durationMin: Number(btn.getAttribute('data-dur')) || 45,
        planBlockId: chkId,
        mod: meta.mod || '',
        note: it?.title || '',
        act: meta.act || '',
        catalogId: catId
      });
      toast('Timer gestartet.', 'ok');
      navigate('today');
    });
  });

  // ---------- Backlog Actions ----------
  root.querySelector('#bl-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const tEl = root.querySelector('#bl-title');
    const mEl = root.querySelector('#bl-min');
    if (addBacklogItem({ title: tEl.value, estMin: mEl.value })) {
      tEl.value = '';
      toast('Zum offenen Rückstand hinzugefügt.', 'ok');
    }
  });
  root.querySelectorAll('[data-bl-toggle]').forEach((el) => el.addEventListener('click', () => toggleBacklogDone(el.getAttribute('data-bl-toggle'))));
  root.querySelectorAll('[data-bl-del]').forEach((btn) => btn.addEventListener('click', () => { deleteBacklogItem(btn.getAttribute('data-bl-del')); toast('Rückstand gelöscht.', '', { undo: true }); }));
  root.querySelectorAll('[data-bl-today]').forEach((btn) => {
    btn.addEventListener('click', () => {
      scheduleBacklogToDay(btn.getAttribute('data-bl-today'), today);
      toast('Auf heute eingeplant.', 'ok');
    });
  });

  // ---------- Slot Rule Editor Helper (used from both Lecture-Click modal & Module Rule modal) ----------
  const openSlotRuleModal = ({ slotKey, moduleId, weekdayLabel, start, end }) => {
    const mod = moduleId ? store.state.modules?.[moduleId] : null;
    const sr = getSlotRule(slotKey) || {};
    const modAttLabel = mod?.attendance === 'video' ? 'Video' : mod?.attendance === 'skip' ? 'Übersprungen' : 'Live';
    const curAtt = sr.attendance || 'default';
    const curAnki = sr.createsAnki === true ? 'yes' : sr.createsAnki === false ? 'no' : 'default';
    const curHw = sr.triggersHomework === true
      ? (sr.homeworkMode === 'submission' ? 'submission' : 'understanding')
      : (sr.triggersHomework === false ? 'no' : 'default');

    openModal(`
      <div class="card-header">
        <h3 class="card-title">Slot-Regel · ${esc(mod?.shortName || 'Fach')} (${weekdayLabel} ${esc(start)})</h3>
        <button class="icon-btn" id="m-close">${icon('x', 15)}</button>
      </div>
      <p class="xs muted" style="margin-top:0;">
        Gilt <strong>immer</strong> für diesen Wochentags-Termin (<code>Jeden ${weekdayLabel} ${esc(start)}–${esc(end || '')}</code>) – unabhängig von den anderen Terminen desselben Fachs.
      </p>
      <form id="m-slot-form" class="stack">
        <div class="field">
          <label>Regelmäßige Teilnahme an diesem Slot</label>
          <select class="input" id="sr-att">
            <option value="default" ${curAtt === 'default' ? 'selected' : ''}>Wie Fach-Standard (${modAttLabel})</option>
            <option value="live" ${curAtt === 'live' ? 'selected' : ''}>Regelmäßig Live besuchen</option>
            <option value="video" ${curAtt === 'video' ? 'selected' : ''}>Immer als Video nacharbeiten</option>
            <option value="skip" ${curAtt === 'skip' ? 'selected' : ''}>Regelmäßig nicht besuchen (überspringen)</option>
          </select>
        </div>
        <div class="field-grid">
          <div class="field">
            <label>Nacharbeit Live (min · leer = Standard ${mod?.liveReviewMinutes ?? 75}m)</label>
            <input type="number" class="input mono" id="sr-live-min" min="0" max="480" value="${sr.liveReviewMinutes !== null && sr.liveReviewMinutes !== undefined ? sr.liveReviewMinutes : ''}" placeholder="Standard (${mod?.liveReviewMinutes ?? 75})" />
          </div>
          <div class="field">
            <label>Video-Dauer (min · leer = Standard ${mod?.videoStudyMinutes ?? 110}m)</label>
            <input type="number" class="input mono" id="sr-vid-min" min="0" max="480" value="${sr.videoStudyMinutes !== null && sr.videoStudyMinutes !== undefined ? sr.videoStudyMinutes : ''}" placeholder="Standard (${mod?.videoStudyMinutes ?? 110})" />
          </div>
        </div>
        <div class="field-grid">
          <div class="field">
            <label>Ankis erstellen nach diesem Slot</label>
            <select class="input" id="sr-anki">
              <option value="default" ${curAnki === 'default' ? 'selected' : ''}>Wie Fach-Standard (${mod?.createsAnki ? 'Ja' : 'Nein'})</option>
              <option value="yes" ${curAnki === 'yes' ? 'selected' : ''}>Ja, immer Ankis</option>
              <option value="no" ${curAnki === 'no' ? 'selected' : ''}>Nein, keine Ankis</option>
            </select>
          </div>
          <div class="field">
            <label>Hausaufgabe nach diesem Slot</label>
            <select class="input" id="sr-hw">
              <option value="default" ${curHw === 'default' ? 'selected' : ''}>Wie Fach-Standard (${mod?.triggersHomework ? 'Ja' : 'Nein'})</option>
              <option value="understanding" ${curHw === 'understanding' ? 'selected' : ''}>Ja (Verständnis)</option>
              <option value="submission" ${curHw === 'submission' ? 'selected' : ''}>Ja (Eigene Abgabe)</option>
              <option value="no" ${curHw === 'no' ? 'selected' : ''}>Nein, keine HA</option>
            </select>
          </div>
        </div>
        <div class="field-grid">
          <div class="field">
            <label>Zusätzlicher eigener Trigger / Aufgabe (optional)</label>
            <input type="text" class="input" id="sr-custom-title" value="${esc(sr.customFollowUpTitle || '')}" placeholder="z. B. MKL: Skizzier-Übung nachbereiten" />
          </div>
          <div class="field">
            <label>Dauer für Trigger (min)</label>
            <input type="number" class="input mono" id="sr-custom-min" min="0" max="480" value="${sr.customFollowUpMin || 60}" />
          </div>
        </div>
        <div class="row-between">
          ${Object.keys(sr).length ? `<button type="button" class="btn btn-sm btn-danger" id="sr-reset">Auf Standard zurücksetzen</button>` : '<span></span>'}
          <button type="submit" class="btn btn-primary btn-sm">Slot-Regel speichern</button>
        </div>
      </form>
    `, (modalEl) => {
      modalEl.querySelector('#m-close')?.addEventListener('click', closeModal);
      modalEl.querySelector('#sr-reset')?.addEventListener('click', () => {
        deleteSlotRule(slotKey);
        closeModal();
        toast(`Slot ${weekdayLabel} ${start} nutzt wieder Fach-Standard.`, 'ok');
      });
      modalEl.querySelector('#m-slot-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const hwVal = modalEl.querySelector('#sr-hw').value;
        const ankiVal = modalEl.querySelector('#sr-anki').value;
        setSlotRule(slotKey, {
          attendance: modalEl.querySelector('#sr-att').value,
          liveReviewMinutes: modalEl.querySelector('#sr-live-min').value,
          videoStudyMinutes: modalEl.querySelector('#sr-vid-min').value,
          createsAnki: ankiVal === 'default' ? null : ankiVal === 'yes',
          triggersHomework: hwVal === 'default' ? null : hwVal !== 'no',
          homeworkMode: hwVal === 'submission' ? 'submission' : (hwVal === 'understanding' ? 'understanding' : null),
          customFollowUpTitle: modalEl.querySelector('#sr-custom-title').value,
          customFollowUpMin: modalEl.querySelector('#sr-custom-min').value
        });
        closeModal();
        toast(`Slot-Regel für Jeden ${weekdayLabel} ${start} gespeichert.`, 'ok');
      });
    });
  };

  // ---------- Lecture Override Modal (Single-Date Exception OR Recurring Per-Slot Rule!) ----------
  root.querySelectorAll('[data-lec-open]').forEach((el) => {
    el.addEventListener('click', () => {
      const uid = el.getAttribute('data-lec-open');
      const d = el.getAttribute('data-lec-date');
      const lec = getDayLectures(d).find((x) => x.uid === uid);
      if (!lec) return;
      const curOv = store.state.eventOverrides?.[uid] || 'default';
      const curAtt = store.state.lectureAttendance?.[uid] || 'auto';
      const canEditSlot = !lec.isCustom && Boolean(lec.slotKey);
      const wdLbl = WEEKDAYS_DE[parseDateStr(d).getDay()];
      const mod = lec.moduleId ? store.state.modules?.[lec.moduleId] : null;
      const sr = canEditSlot ? (getSlotRule(lec.slotKey) || {}) : {};
      const modAttLabel = mod?.attendance === 'video' ? 'Video' : mod?.attendance === 'skip' ? 'Übersprungen' : 'Live';
      const srAtt = sr.attendance || 'default';
      const srAnki = sr.createsAnki === true ? 'yes' : sr.createsAnki === false ? 'no' : 'default';
      const srHw = sr.triggersHomework === true
        ? (sr.homeworkMode === 'submission' ? 'submission' : 'understanding')
        : (sr.triggersHomework === false ? 'no' : 'default');

      openModal(`
        <div class="card-header">
          <h3 class="card-title">${esc(lec.shortName)} · ${wdLbl}, ${fmtDateShort(d)}</h3>
          <button class="icon-btn" id="m-close">${icon('x', 15)}</button>
        </div>
        <div class="xs muted mono" style="margin-bottom:10px;">
          ${lec.start}–${lec.end} (${lec.durationMin} min)${lec.location ? ` · ${esc(lec.location)}` : ''}${lec.hasSlotRule ? ' · <span style="color:var(--purple);">Eigene Slot-Regel aktiv</span>' : ''}
        </div>
        ${canEditSlot ? `
          <div class="segmented" style="margin-bottom:12px;width:100%;">
            <button type="button" data-lec-tab="day" class="active" style="flex:1;">Nur am ${fmtDateShort(d)}</button>
            <button type="button" data-lec-tab="slot" style="flex:1;">Immer: Jeden ${wdLbl} ${lec.start}</button>
          </div>
        ` : ''}

        <div id="lec-panel-day" class="stack">
          <div class="field">
            <label>Termin-Typ nur für diesen Tag</label>
            <select class="input" id="ov-type">
              <option value="default" ${curOv === 'default' ? 'selected' : ''}>Standard aus Modul-/Slot-Regel</option>
              <option value="lecture" ${curOv === 'lecture' ? 'selected' : ''}>Vorlesung (Nacharbeit einplanen)</option>
              <option value="exercise" ${curOv === 'exercise' ? 'selected' : ''}>Übung (Nacharbeit lt. Modul-Regel)</option>
              <option value="cancelled" ${curOv === 'cancelled' ? 'selected' : ''}>Fällt aus (nicht blockiert, 0 min)</option>
            </select>
          </div>
          <div class="field">
            <label>Anwesenheit (für Vorlesung / Produktiv-Statistik)</label>
            <select class="input" id="ov-att">
              <option value="auto" ${curAtt === 'auto' ? 'selected' : ''}>Automatisch (bei Live nach Ende)</option>
              <option value="attended" ${curAtt === 'attended' ? 'selected' : ''}>Besucht (+${lec.durationMin} min)</option>
              <option value="skipped" ${curAtt === 'skipped' ? 'selected' : ''}>Nicht besucht (0 min)</option>
            </select>
          </div>
          <div class="row-between">
            ${lec.isCustom && lec.customId
              ? `<button class="btn btn-sm" id="ov-edit-custom">Eigener Termin bearbeiten</button>`
              : lec.moduleId
                ? `<button class="btn btn-sm" id="ov-mod">Allgemeine Fach-Regel</button>`
                : '<span></span>'}
            <button class="btn btn-primary btn-sm" id="ov-save">Für ${fmtDateShort(d)} speichern</button>
          </div>
        </div>

        ${canEditSlot ? `
          <form id="lec-panel-slot" class="stack hidden">
            <p class="xs muted" style="margin:0;">
              Gilt <strong>jede Woche</strong> für <strong>${esc(lec.shortName)} (${wdLbl} ${lec.start}–${lec.end})</strong>, ohne andere Termine dieses Fachs zu verändern.
            </p>
            <div class="field">
              <label>Regelmäßige Teilnahme an diesem Slot</label>
              <select class="input" id="ls-att">
                <option value="default" ${srAtt === 'default' ? 'selected' : ''}>Wie Fach-Standard (${modAttLabel})</option>
                <option value="live" ${srAtt === 'live' ? 'selected' : ''}>Regelmäßig Live besuchen</option>
                <option value="video" ${srAtt === 'video' ? 'selected' : ''}>Immer als Video nacharbeiten</option>
                <option value="skip" ${srAtt === 'skip' ? 'selected' : ''}>Regelmäßig nicht besuchen (überspringen)</option>
              </select>
            </div>
            <div class="field-grid">
              <div class="field">
                <label>Nacharbeit Live (min · leer = ${mod?.liveReviewMinutes ?? 75}m)</label>
                <input type="number" class="input mono" id="ls-live-min" min="0" max="480" value="${sr.liveReviewMinutes !== null && sr.liveReviewMinutes !== undefined ? sr.liveReviewMinutes : ''}" placeholder="Standard" />
              </div>
              <div class="field">
                <label>Video-Dauer (min · leer = ${mod?.videoStudyMinutes ?? 110}m)</label>
                <input type="number" class="input mono" id="ls-vid-min" min="0" max="480" value="${sr.videoStudyMinutes !== null && sr.videoStudyMinutes !== undefined ? sr.videoStudyMinutes : ''}" placeholder="Standard" />
              </div>
            </div>
            <div class="field-grid">
              <div class="field">
                <label>Ankis nach diesem Slot</label>
                <select class="input" id="ls-anki">
                  <option value="default" ${srAnki === 'default' ? 'selected' : ''}>Wie Fach-Standard (${mod?.createsAnki ? 'Ja' : 'Nein'})</option>
                  <option value="yes" ${srAnki === 'yes' ? 'selected' : ''}>Ja, immer Ankis</option>
                  <option value="no" ${srAnki === 'no' ? 'selected' : ''}>Nein, keine Ankis</option>
                </select>
              </div>
              <div class="field">
                <label>Hausaufgabe nach diesem Slot</label>
                <select class="input" id="ls-hw">
                  <option value="default" ${srHw === 'default' ? 'selected' : ''}>Wie Fach-Standard (${mod?.triggersHomework ? 'Ja' : 'Nein'})</option>
                  <option value="understanding" ${srHw === 'understanding' ? 'selected' : ''}>Ja (Verständnis)</option>
                  <option value="submission" ${srHw === 'submission' ? 'selected' : ''}>Ja (Eigene Abgabe)</option>
                  <option value="no" ${srHw === 'no' ? 'selected' : ''}>Nein, keine HA</option>
                </select>
              </div>
            </div>
            <div class="field-grid">
              <div class="field">
                <label>Eigener Folge-Trigger (optional)</label>
                <input type="text" class="input" id="ls-custom-title" value="${esc(sr.customFollowUpTitle || '')}" placeholder="z. B. MKL: Skizzier-Übung" />
              </div>
              <div class="field">
                <label>Trigger-Dauer (min)</label>
                <input type="number" class="input mono" id="ls-custom-min" min="0" max="480" value="${sr.customFollowUpMin || 60}" />
              </div>
            </div>
            <div class="row-between">
              ${lec.hasSlotRule ? `<button type="button" class="btn btn-sm btn-danger" id="ls-reset">Slot zurücksetzen</button>` : '<span></span>'}
              <button type="submit" class="btn btn-primary btn-sm">Für Jeden ${wdLbl} ${lec.start} speichern</button>
            </div>
          </form>
        ` : ''}
      `, (modalEl) => {
        modalEl.querySelector('#m-close')?.addEventListener('click', closeModal);
        modalEl.querySelectorAll('[data-lec-tab]').forEach((tabBtn) => {
          tabBtn.addEventListener('click', () => {
            const tab = tabBtn.getAttribute('data-lec-tab');
            modalEl.querySelectorAll('[data-lec-tab]').forEach((b) => b.classList.toggle('active', b === tabBtn));
            modalEl.querySelector('#lec-panel-day')?.classList.toggle('hidden', tab !== 'day');
            modalEl.querySelector('#lec-panel-slot')?.classList.toggle('hidden', tab !== 'slot');
          });
        });
        modalEl.querySelector('#ov-mod')?.addEventListener('click', () => { closeModal(); openModuleModal(lec.moduleId); });
        modalEl.querySelector('#ov-edit-custom')?.addEventListener('click', () => {
          closeModal();
          const cev = customEvents.find((x) => x.id === lec.customId);
          if (cev) openCustomEventModal(cev);
        });
        modalEl.querySelector('#ov-save')?.addEventListener('click', () => {
          setEventOverride(uid, d, modalEl.querySelector('#ov-type').value);
          if (modalEl.querySelector('#ov-type').value !== 'cancelled') {
            setLectureAttendance(uid, d, modalEl.querySelector('#ov-att').value);
          }
          closeModal();
          toast('Termin aktualisiert.', 'ok');
        });
        modalEl.querySelector('#ls-reset')?.addEventListener('click', () => {
          deleteSlotRule(lec.slotKey);
          closeModal();
          toast(`Slot ${wdLbl} ${lec.start} nutzt wieder Fach-Standard.`, 'ok');
        });
        modalEl.querySelector('#lec-panel-slot')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const hwVal = modalEl.querySelector('#ls-hw').value;
          const ankiVal = modalEl.querySelector('#ls-anki').value;
          setSlotRule(lec.slotKey, {
            attendance: modalEl.querySelector('#ls-att').value,
            liveReviewMinutes: modalEl.querySelector('#ls-live-min').value,
            videoStudyMinutes: modalEl.querySelector('#ls-vid-min').value,
            createsAnki: ankiVal === 'default' ? null : ankiVal === 'yes',
            triggersHomework: hwVal === 'default' ? null : hwVal !== 'no',
            homeworkMode: hwVal === 'submission' ? 'submission' : (hwVal === 'understanding' ? 'understanding' : null),
            customFollowUpTitle: modalEl.querySelector('#ls-custom-title').value,
            customFollowUpMin: modalEl.querySelector('#ls-custom-min').value
          });
          closeModal();
          toast(`Slot-Regel für Jeden ${wdLbl} ${lec.start} gespeichert.`, 'ok');
        });
      });
    });
  });

  // ---------- Checklist Add / Edit / Mobile Menu ----------
  root.querySelectorAll('[data-add-day]').forEach((btn) => btn.addEventListener('click', () => openCheckItemModal(null, btn.getAttribute('data-add-day'))));
  root.querySelectorAll('[data-chk-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const it = store.state.checklist.find((x) => x.id === btn.getAttribute('data-chk-edit'));
      if (it) openCheckItemModal(it);
    });
  });
  root.querySelectorAll('[data-chk-menu]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const it = store.state.checklist.find((x) => x.id === btn.getAttribute('data-chk-menu'));
      if (!it) return;
      const est = estimateChecklistItemMinutes(it, calibratedCatalog, estBasis);
      const wd = WEEKDAYS_DE[parseDateStr(it.d).getDay()];
      openModal(`
        <div class="card-header">
          <h3 class="card-title">Punkt-Aktionen</h3>
          <button class="icon-btn" id="m-close">${icon('x', 15)}</button>
        </div>
        <div class="small" style="font-weight:600;margin-bottom:2px;">${esc(it.title)}</div>
        <div class="xs muted mono" style="margin-bottom:12px;">${wd}, ${fmtDateShort(it.d)}${est > 0 ? ` · ~${fmtMin(est)}` : ''}</div>
        <div class="stack" style="gap:6px;">
          ${!it.done ? `
            <button type="button" class="menu-item" id="cm-partial">${icon('clock', 15)} + Teilzeit loggen (bleibt offen)</button>
            <button type="button" class="menu-item" id="cm-done">${icon('check', 15)} Abhaken &amp; Zeit loggen</button>
            <button type="button" class="menu-item" id="cm-timer">${icon('play', 15)} Mit Timer starten (~${est || 45}m)</button>
            <button type="button" class="menu-item" id="cm-prev">${icon('arrowLeft', 15)} 1 Tag vorziehen</button>
            <button type="button" class="menu-item" id="cm-next">${icon('arrowRight', 15)} 1 Tag nach hinten</button>
          ` : `
            <button type="button" class="menu-item" id="cm-done">${icon('check', 15)} Wieder als offen markieren</button>
          `}
          <button type="button" class="menu-item" id="cm-edit">${icon('edit', 15)} Bearbeiten / Tag wählen</button>
          ${!it.done ? `<button type="button" class="menu-item" id="cm-backlog">${icon('list', 15)} In Rückstand schieben</button>` : ''}
          <div style="border-top:1px solid var(--border);margin-top:4px;padding-top:6px;">
            <button type="button" class="menu-item danger" id="cm-del">${icon('trash', 15)} Punkt löschen</button>
          </div>
        </div>
      `, (modalEl) => {
        modalEl.querySelector('#m-close')?.addEventListener('click', closeModal);
        modalEl.querySelector('#cm-partial')?.addEventListener('click', () => {
          closeModal();
          if (promptLogFromChecklist) promptLogFromChecklist(it, { partial: true });
        });
        modalEl.querySelector('#cm-done')?.addEventListener('click', () => {
          closeModal();
          const updated = toggleChecklistItem(it.id);
          if (updated && updated.done && promptLogFromChecklist) promptLogFromChecklist(updated);
        });
        modalEl.querySelector('#cm-timer')?.addEventListener('click', () => {
          closeModal();
          const meta = inferMetaFromChecklistItem(it);
          const catId = it.catalogId || (meta.kind !== 'a' ? (store.matchCatalogItemForText(it.title || '', meta.act, meta.mod)?.id || '') : '');
          store.startTimer({
            mode: 'countdown',
            kind: it.kind || meta.kind || 'l',
            durationMin: est || 45,
            planBlockId: it.id,
            mod: meta.mod || '',
            note: it.title || '',
            act: meta.act || '',
            catalogId: catId
          });
          toast('Timer gestartet.', 'ok');
          navigate('today');
        });
        modalEl.querySelector('#cm-prev')?.addEventListener('click', () => {
          closeModal();
          const res = shiftChecklistItemByDays(it.id, -1);
          if (res.ok) toast(`Verschoben auf ${WEEKDAYS_DE[parseDateStr(res.targetDate).getDay()]}, ${fmtDateShort(res.targetDate)}.`, 'ok');
        });
        modalEl.querySelector('#cm-next')?.addEventListener('click', () => {
          closeModal();
          const res = shiftChecklistItemByDays(it.id, 1);
          if (res.ok) toast(`Verschoben auf ${WEEKDAYS_DE[parseDateStr(res.targetDate).getDay()]}, ${fmtDateShort(res.targetDate)}.`, 'ok');
        });
        modalEl.querySelector('#cm-edit')?.addEventListener('click', () => {
          closeModal();
          openCheckItemModal(it);
        });
        modalEl.querySelector('#cm-backlog')?.addEventListener('click', () => {
          closeModal();
          moveChecklistItemToBacklog(it.id);
          toast('In den offenen Rückstand verschoben.', 'ok', { undo: true });
        });
        modalEl.querySelector('#cm-del')?.addEventListener('click', () => {
          closeModal();
          deleteChecklistItem(it.id);
          toast('Punkt gelöscht.', '', { undo: true });
        });
      });
    });
  });

  // ---------- Day Note & Vormerken ----------
  root.querySelectorAll('[data-edit-note]').forEach((el) => {
    el.addEventListener('click', () => {
      const d = el.getAttribute('data-edit-note');
      const cur = store.state.dayNotes?.[d] || getDayUniSummaryLabel(d) || '';
      openModal(`
        <div class="card-header"><h3 class="card-title">Tages-Hinweis (${fmtDateShort(d)})</h3><button class="icon-btn" id="m-close">${icon('x', 15)}</button></div>
        <form id="m-note-form" class="stack">
          <input class="input" id="mn-txt" value="${esc(cur)}" placeholder="z. B. Start ~10:45 · MKL-Ü 14:00" />
          <div class="row" style="justify-content:flex-end;"><button type="submit" class="btn btn-primary btn-sm">Speichern</button></div>
        </form>
      `, (modalEl) => {
        modalEl.querySelector('#m-close')?.addEventListener('click', closeModal);
        modalEl.querySelector('#m-note-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const val = modalEl.querySelector('#mn-txt').value.trim();
          if (!val) delete store.state.dayNotes[d];
          else store.state.dayNotes[d] = val;
          store.touchMapKey('dayNotes', d);
          store.save();
          closeModal();
        });
      });
    });
  });

  root.querySelector('#rem-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = root.querySelector('#rem-input');
    if (addReminder(inp.value)) inp.value = '';
  });
  root.querySelectorAll('[data-rem-toggle]').forEach((el) => el.addEventListener('click', () => toggleReminder(el.getAttribute('data-rem-toggle'))));
  root.querySelectorAll('[data-rem-del]').forEach((btn) => btn.addEventListener('click', () => deleteReminder(btn.getAttribute('data-rem-del'))));

  // ---------- Module Rule Modal (incl. Per-Slot Overrides list for multi-slot subjects!) ----------
  const openModuleModal = (modId = null) => {
    const existing = modId ? store.state.modules[modId] : null;
    const m = existing || {
      id: '', shortName: '', name: '', type: 'V', attendance: 'live',
      liveReviewMinutes: 75, videoStudyMinutes: 110, createsAnki: true,
      triggersHomework: false, homeworkMode: 'understanding', ankiDeck: '', notes: ''
    };
    const recurringSlots = existing ? getModuleRecurringSlots(existing.id, today) : [];
    const describeSlotRule = (sr) => {
      if (!sr) return 'Fach-Standard';
      const parts = [];
      if (sr.attendance && sr.attendance !== 'default') {
        parts.push(sr.attendance === 'live' ? 'Live' : sr.attendance === 'video' ? 'Video' : 'Übersprungen');
      }
      if (sr.liveReviewMinutes !== null && sr.liveReviewMinutes !== undefined) parts.push(`Nacharb. ${sr.liveReviewMinutes}m`);
      if (sr.videoStudyMinutes !== null && sr.videoStudyMinutes !== undefined) parts.push(`Video ${sr.videoStudyMinutes}m`);
      if (sr.createsAnki === true) parts.push('+Ankis');
      else if (sr.createsAnki === false) parts.push('ohne Ankis');
      if (sr.triggersHomework === true) parts.push('+HA');
      else if (sr.triggersHomework === false) parts.push('ohne HA');
      if (sr.customFollowUpTitle) parts.push(`Trigger: ${sr.customFollowUpTitle}`);
      return parts.join(' · ') || 'Eigene Regel';
    };

    openModal(`
      <div class="card-header">
        <h3 class="card-title">${existing ? `Modul-Regel: ${esc(m.shortName)}` : 'Neues Fach'}</h3>
        <button class="icon-btn" id="m-close">${icon('x', 15)}</button>
      </div>
      <form id="m-mod-form" class="stack">
        <div class="field-grid">
          <div class="field"><label>Kurzname</label><input class="input" id="mm-short" value="${esc(m.shortName)}" placeholder="z. B. HM I (V)" required /></div>
          <div class="field">
            <label>Teilnahme-Modus</label>
            <select class="input" id="mm-att">
              <option value="live" ${m.attendance === 'live' ? 'selected' : ''}>Live vor Ort (Vorlesungszeit)</option>
              <option value="video" ${m.attendance === 'video' ? 'selected' : ''}>Video später durcharbeiten</option>
              <option value="skip" ${m.attendance === 'skip' ? 'selected' : ''}>Überspringen</option>
            </select>
          </div>
        </div>
        <div class="field-grid">
          <div class="field"><label>Nacharbeit nach Live (min)</label><input type="number" class="input mono" id="mm-live-min" min="0" max="480" value="${m.liveReviewMinutes ?? 0}" /></div>
          <div class="field"><label>Video durcharbeiten (min)</label><input type="number" class="input mono" id="mm-vid-min" min="0" max="480" value="${m.videoStudyMinutes ?? m.studyMinutes ?? 110}" /></div>
        </div>
        <label class="row" style="cursor:pointer;">
          <input type="checkbox" id="mm-anki" ${m.createsAnki ? 'checked' : ''} />
          <span class="small">Erstelle nach Vorlesungen Anki-Karten (z. B. MKL, WK, FT, TM)</span>
        </label>
        <div class="field-grid">
          <label class="row" style="cursor:pointer;">
            <input type="checkbox" id="mm-hw" ${m.triggersHomework ? 'checked' : ''} />
            <span class="small">Löst neue Hausaufgabe aus</span>
          </label>
          <div class="field">
            <label>Hausaufgaben-Modus</label>
            <select class="input" id="mm-hw-mode">
              <option value="understanding" ${(m.homeworkMode || 'understanding') === 'understanding' ? 'selected' : ''}>Verständnis (Abgabe über andere)</option>
              <option value="deadline" ${m.homeworkMode === 'deadline' ? 'selected' : ''}>Eigene Abgabe mit Deadline</option>
            </select>
          </div>
        </div>
        <div class="field"><label>Anki-Deck (optional)</label><input class="input" id="mm-deck" value="${esc(m.ankiDeck || '')}" placeholder="z. B. Studium::Werkstoffkunde" /></div>
        <div class="field"><label>Notiz (optional)</label><textarea class="input" id="mm-notes">${esc(m.notes || '')}</textarea></div>
        ${recurringSlots.length ? `
          <div style="border-top:1px solid var(--border);padding-top:10px;">
            <div class="xs muted" style="margin-bottom:6px;font-weight:600;">Wochentags-Termine dieses Fachs (einzeln abweichend einstellbar):</div>
            <div class="entry-list">
              ${recurringSlots.map((sl) => `
                <div class="entry-row" style="padding:6px 8px;">
                  <div>
                    <div class="small mono" style="font-weight:600;">Jeden ${sl.weekdayLabel} ${sl.start}–${sl.end}</div>
                    <div class="xs ${sl.rule ? '' : 'muted'}" style="${sl.rule ? 'color:var(--purple);' : ''}">${esc(describeSlotRule(sl.rule))}</div>
                  </div>
                  <button type="button" class="btn btn-xs" data-open-slot="${esc(sl.slotKey)}">${sl.rule ? 'Slot ändern' : 'Eigene Regel'}</button>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}
        <div class="row-between">
          ${existing ? `<button type="button" class="btn btn-sm btn-danger" id="mm-del">Entfernen</button>` : '<span></span>'}
          <button type="submit" class="btn btn-primary btn-sm">Speichern</button>
        </div>
      </form>
    `, (modalEl) => {
      modalEl.querySelector('#m-close')?.addEventListener('click', closeModal);
      modalEl.querySelectorAll('[data-open-slot]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sl = recurringSlots.find((x) => x.slotKey === btn.getAttribute('data-open-slot'));
          if (sl) {
            closeModal();
            openSlotRuleModal(sl);
          }
        });
      });
      modalEl.querySelector('#mm-del')?.addEventListener('click', () => {
        store.markDeleted(`mod_${existing.id}`);
        delete store.state.modules[existing.id];
        store.touchMapKey('modules', existing.id);
        store.save();
        closeModal();
      });
      modalEl.querySelector('#m-mod-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const shortName = modalEl.querySelector('#mm-short').value.trim();
        const id = existing ? existing.id : `mod_${Date.now()}`;
        const liveMin = Math.max(0, Number(modalEl.querySelector('#mm-live-min').value) || 0);
        const vidMin = Math.max(0, Number(modalEl.querySelector('#mm-vid-min').value) || 0);
        store.state.modules[id] = {
          ...(existing || { id, code: '', name: shortName, type: 'V' }),
          shortName,
          attendance: modalEl.querySelector('#mm-att').value,
          liveReviewMinutes: liveMin,
          videoStudyMinutes: vidMin,
          studyMinutes: vidMin,
          createsAnki: modalEl.querySelector('#mm-anki').checked,
          triggersHomework: modalEl.querySelector('#mm-hw').checked,
          homeworkMode: modalEl.querySelector('#mm-hw-mode').value,
          ankiDeck: modalEl.querySelector('#mm-deck').value.trim(),
          notes: modalEl.querySelector('#mm-notes').value.trim()
        };
        store.touchMapKey('modules', id);
        store.save();
        closeModal();
        toast(`Regel für ${shortName} gespeichert.`, 'ok');
      });
    });
  };

  root.querySelector('#btn-add-module')?.addEventListener('click', () => openModuleModal(null));
  root.querySelectorAll('[data-edit-mod]').forEach((el) => el.addEventListener('click', () => openModuleModal(el.getAttribute('data-edit-mod'))));

  // ---------- Task Catalog Blueprint Modal (User has full control over custom duration; Ø & P75 shown side-by-side!) ----------
  const openCatalogModal = (catId = null) => {
    const existing = catId ? calibratedCatalog.find((c) => c.id === catId) : null;
    const c = existing || { id: '', subject: '', title: '', act: 'review', kind: 'l', defaultMin: 60, customMin: 60, notes: '' };
    openModal(`
      <div class="card-header">
        <h3 class="card-title">${existing ? 'Katalog-Baustein bearbeiten' : 'Neuer Katalog-Baustein'}</h3>
        <button class="icon-btn" id="m-close">${icon('x', 15)}</button>
      </div>
      ${existing && existing.sampleCount > 0 ? `
        <div class="row-between xs muted mono" style="margin-bottom:10px;padding:7px 10px;border-radius:var(--radius-xs);background:var(--bg-soft);border:1px solid var(--border);gap:8px;flex-wrap:wrap;">
          <span>Gemessen (${existing.sampleCount}x): <strong>Ø ${existing.avgRealMin}m</strong> · <strong>P75 ${existing.p75RealMin}m</strong></span>
          <div class="row" style="gap:4px;">
            <button type="button" class="btn btn-xs" id="mcat-use-avg">Ø übernehmen</button>
            <button type="button" class="btn btn-xs" id="mcat-use-p75">P75 übernehmen</button>
          </div>
        </div>
      ` : ''}
      <form id="m-cat-form" class="stack">
        <div class="field-grid">
          <div class="field"><label>Fach / Bereich</label><input class="input" id="mcat-subj" value="${esc(c.subject)}" placeholder="z. B. HM I, TM I, MKL A" required /></div>
          <div class="field"><label>Eigene Richtzeit (min)</label><input type="number" class="input mono" id="mcat-min" min="5" max="480" value="${c.customMin || c.defaultMin || 60}" required /></div>
        </div>
        <div class="field"><label>Bezeichnung</label><input class="input" id="mcat-title" value="${esc(c.title)}" placeholder="z. B. HM: VL-Video durcharbeiten" required /></div>
        <div class="field-grid">
          <div class="field">
            <label>Tätigkeit (für Messung)</label>
            <select class="input" id="mcat-act">
              <option value="" ${!c.act ? 'selected' : ''}>Allgemein</option>
              <option value="video" ${c.act === 'video' ? 'selected' : ''}>VL-Video durcharbeiten</option>
              <option value="review" ${c.act === 'review' ? 'selected' : ''}>VL nacharbeiten & Ankis</option>
              <option value="homework" ${c.act === 'homework' ? 'selected' : ''}>Hausaufgabe / Praxis</option>
              <option value="exam" ${c.act === 'exam' ? 'selected' : ''}>Altklausur / Üben</option>
            </select>
          </div>
          <div class="field">
            <label>Kategorie</label>
            <select class="input" id="mcat-kind">
              <option value="l" ${c.kind !== 'p' ? 'selected' : ''}>Lernen</option>
              <option value="p" ${c.kind === 'p' ? 'selected' : ''}>Orga / Produktiv</option>
            </select>
          </div>
        </div>
        <div class="field"><label>Notiz (optional)</label><input class="input" id="mcat-notes" value="${esc(c.notes || '')}" placeholder="z. B. ohne Abgabedruck, Folien + Karten" /></div>
        <div class="row-between">
          ${existing ? `<button type="button" class="btn btn-sm btn-danger" id="mcat-del">Löschen</button>` : '<span></span>'}
          <button type="submit" class="btn btn-primary btn-sm">Speichern</button>
        </div>
      </form>
    `, (modalEl) => {
      modalEl.querySelector('#m-close')?.addEventListener('click', closeModal);
      const minInp = modalEl.querySelector('#mcat-min');
      modalEl.querySelector('#mcat-use-avg')?.addEventListener('click', () => {
        if (existing?.avgRealMin) minInp.value = existing.avgRealMin;
      });
      modalEl.querySelector('#mcat-use-p75')?.addEventListener('click', () => {
        if (existing?.p75RealMin) minInp.value = existing.p75RealMin;
      });
      modalEl.querySelector('#mcat-del')?.addEventListener('click', () => {
        store.deleteTaskCatalogItem(existing.id);
        closeModal();
        toast('Baustein gelöscht.', '', { undo: true });
      });
      modalEl.querySelector('#m-cat-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        store.upsertTaskCatalogItem({
          id: existing ? existing.id : '',
          subject: modalEl.querySelector('#mcat-subj').value,
          title: modalEl.querySelector('#mcat-title').value,
          act: modalEl.querySelector('#mcat-act').value,
          kind: modalEl.querySelector('#mcat-kind').value,
          defaultMin: minInp.value,
          notes: modalEl.querySelector('#mcat-notes').value
        });
        closeModal();
        toast('Katalog-Baustein gespeichert.', 'ok');
      });
    });
  };

  root.querySelector('#btn-add-catalog')?.addEventListener('click', () => openCatalogModal(null));
  root.querySelectorAll('[data-edit-cat]').forEach((btn) => {
    btn.addEventListener('click', () => openCatalogModal(btn.getAttribute('data-edit-cat')));
  });
  root.querySelectorAll('[data-plan-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = calibratedCatalog.find((x) => x.id === btn.getAttribute('data-plan-cat'));
      if (cat) openCheckItemModal(null, today, '', cat);
    });
  });
}
