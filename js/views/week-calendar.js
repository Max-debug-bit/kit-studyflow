// 7-Column Weekly Calendar Grid View (Mo–So, 07:30–22:00) for StudyFlow
// Supports Live/Workshop blocks, subtle Video-slot hints, timed & untimed learning tasks,
// 15-min snap Drag & Drop (from Wochen-Pensum, untimed strip or grid), overlap layout & click-to-schedule.

import {
  fmtDateShort,
  fmtMin,
  timeToMin,
  pad2,
  toDateStr,
  escapeHtml as esc
} from '../store.js';
import {
  estimateChecklistItemMinutes,
  parseTimeLabelRange,
  formatTimeRangeFromMinutes
} from '../checklist.js';
import { icon } from '../icons.js';

const PX_PER_MIN = 0.8; // 48 px per hour
const DEFAULT_START_MIN = 7 * 60 + 30; // 07:30
const DEFAULT_END_MIN = 22 * 60;       // 22:00

function snap15(mins) {
  return Math.round(mins / 15) * 15;
}

function layoutOverlappingBlocks(blocks) {
  if (!blocks.length) return [];
  const sorted = [...blocks].sort((a, b) => a.startMin - b.startMin || (b.endMin - b.startMin) - (a.endMin - a.startMin));
  const positioned = [];
  let cluster = [];
  let clusterEnd = -1;

  const flushCluster = () => {
    if (!cluster.length) return;
    const colEnds = [];
    for (const blk of cluster) {
      let col = colEnds.findIndex((endM) => endM <= blk.startMin);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(blk.endMin);
      } else {
        colEnds[col] = blk.endMin;
      }
      blk._col = col;
    }
    const totalCols = Math.max(1, colEnds.length);
    for (const blk of cluster) {
      positioned.push({ ...blk, col: blk._col, colCount: totalCols });
    }
    cluster = [];
    clusterEnd = -1;
  };

  for (const blk of sorted) {
    if (cluster.length && blk.startMin >= clusterEnd) {
      flushCluster();
    }
    cluster.push(blk);
    clusterEnd = Math.max(clusterEnd, blk.endMin);
  }
  flushCluster();
  return positioned;
}

export function renderWeekCalendarHtml({ days, calibratedCatalog, estBasis, today = toDateStr(), now = new Date() }) {
  let startMin = DEFAULT_START_MIN;
  let endMin = DEFAULT_END_MIN;

  // Prepare per-day blocks and untimed items, adjusting grid bounds if needed
  const dayData = days.map((day) => {
    const blocks = [];
    const untimed = [];

    for (const l of (day.lectures || [])) {
      if (l.cancelled) continue;
      const s = timeToMin(l.start);
      const e = Math.max(s + 20, timeToMin(l.end));
      if (s < startMin) startMin = Math.floor(s / 60) * 60;
      if (e > endMin) endMin = Math.min(24 * 60, Math.ceil(e / 60) * 60);

      blocks.push({
        kind: l.mode === 'video' ? 'video' : (l.effectiveType === 'workshop' ? 'workshop' : 'uni'),
        id: l.uid,
        customId: l.isCustom ? l.customId : '',
        d: day.d,
        startMin: s,
        endMin: e,
        timeText: `${l.start}–${l.end}`,
        title: l.shortName,
        meta: l.mode === 'video'
          ? 'Video · Slot frei'
          : (l.location || (l.effectiveType === 'workshop' ? 'Workshop' : l.effectiveType === 'exercise' ? 'Übung' : 'Live-VL')),
        attended: Boolean(l.attended)
      });
    }

    for (const it of (day.items || [])) {
      const fullEst = estimateChecklistItemMinutes(it, calibratedCatalog, estBasis);
      const logged = Math.max(0, Number(it.loggedMin) || 0);
      const remEst = !it.done && logged > 0 && fullEst > logged ? fullEst - logged : fullEst;
      const parsed = parseTimeLabelRange(it.timeLabel, remEst || 45);
      if (parsed) {
        const s = parsed.startMin;
        const e = Math.max(s + 20, parsed.endMin);
        if (s < startMin) startMin = Math.floor(s / 60) * 60;
        if (e > endMin) endMin = Math.min(24 * 60, Math.ceil(e / 60) * 60);
        blocks.push({
          kind: 'task',
          id: it.id,
          d: day.d,
          startMin: s,
          endMin: e,
          timeText: `${parsed.startStr}–${parsed.endStr}`,
          title: it.title,
          done: Boolean(it.done),
          logged,
          est: fullEst,
          remEst: remEst || 45,
          itemKind: it.kind || 'l'
        });
      } else {
        untimed.push({ ...it, est: fullEst, logged, remEst: remEst || 45 });
      }
    }

    return {
      ...day,
      blocks: layoutOverlappingBlocks(blocks),
      untimed
    };
  });

  const totalMin = Math.max(60, endMin - startMin);
  const gridHeightPx = Math.round(totalMin * PX_PER_MIN);
  const firstFullHour = Math.ceil(startMin / 60);
  const lastFullHour = Math.floor(endMin / 60);
  const hours = [];
  for (let h = firstFullHour; h <= lastFullHour; h++) {
    hours.push({
      h,
      label: `${pad2(h)}:00`,
      topPx: Math.round((h * 60 - startMin) * PX_PER_MIN)
    });
  }

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const showNowLine = nowMin >= startMin && nowMin <= endMin;
  const nowTopPx = Math.round((nowMin - startMin) * PX_PER_MIN);
  const hasAnyUntimed = dayData.some((d) => d.untimed.length > 0);

  return `
    <div class="week-cal-shell card" style="padding:0;overflow:hidden;">
      <div class="week-cal-hint xs muted row-between" style="padding:8px 12px;border-bottom:1px solid var(--border);gap:8px;flex-wrap:wrap;">
        <span>Klick in freie Lücke = Aufgabe/Termin einplanen · Ziehen = im 15-Min.-Takt verschieben</span>
        <div class="row" style="gap:10px;">
          <span class="legend-item"><span class="legend-dot" style="background:var(--prod)"></span>Vorlesung / Uni</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--learn)"></span>Lern-Block</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--purple)"></span>Video (Slot frei)</span>
        </div>
      </div>

      <div class="week-cal-scroll" data-cal-start="${startMin}" data-cal-end="${endMin}" data-cal-ppm="${PX_PER_MIN}">
        <div class="week-cal-inner">
          <!-- Header Row (Days + Separated Uni vs Learn Pills) -->
          <div class="week-cal-row week-cal-head-row">
            <div class="week-cal-axis-cell week-cal-sticky-left xs soft mono">Zeit</div>
            ${dayData.map((day) => {
              const isToday = day.d === today;
              const uniVal = isToday && day.uniRemainingMin > 0 && day.uniRemainingMin < day.uniTotalMin
                ? `noch ${fmtMin(day.uniRemainingMin)}`
                : fmtMin(day.uniTotalMin);
              return `
                <div class="week-cal-day-head ${isToday ? 'is-today' : ''}">
                  <div class="row-between" style="gap:4px;">
                    <span class="week-cal-day-title">${day.wd} ${fmtDateShort(day.d)}</span>
                    <button type="button" class="btn btn-xs btn-ghost" data-add-day="${day.d}" title="Aufgabe ohne Uhrzeit hinzufügen">${icon('plus', 11)}</button>
                  </div>
                  <div class="week-cal-day-pills">
                    ${day.uniTotalMin > 0 ? `<span class="week-cal-pill uni" title="Vorlesungen / Live-Uni">Uni ${uniVal}</span>` : '<span class="week-cal-pill free">Uni frei</span>'}
                    ${day.openLearnMin > 0 ? `<span class="week-cal-pill learn" title="Offene Lernzeit">Lern ~${fmtMin(day.openLearnMin)}</span>` : ''}
                  </div>
                </div>
              `;
            }).join('')}
          </div>

          <!-- Untimed / All-Day Strip -->
          <div class="week-cal-row week-cal-untimed-row ${hasAnyUntimed ? '' : 'is-compact'}">
            <div class="week-cal-axis-cell week-cal-sticky-left xs soft mono" title="Aufgaben ohne feste Uhrzeit">Ohne<br/>Zeit</div>
            ${dayData.map((day) => `
              <div class="week-cal-untimed-cell day-drop-zone" data-drop-day="${day.d}" data-drop-untimed="1">
                ${day.untimed.map((it) => `
                  <div class="week-cal-chip ${it.done ? 'done' : ''}" draggable="true" data-drag-chk="${esc(it.id)}" data-drag-dur="${it.remEst}">
                    <span class="week-cal-chip-chk" data-chk-toggle="${esc(it.id)}" title="Abhaken">${it.done ? icon('check', 10) : ''}</span>
                    <span class="week-cal-chip-title" data-chk-edit="${esc(it.id)}" title="${esc(it.title)} (${fmtMin(it.est)})">${esc(it.title)}</span>
                    ${!it.done ? `<span class="week-cal-chip-dur mono">${it.logged > 0 ? `${it.logged}/${it.est}m` : `~${it.est}m`}</span>` : ''}
                  </div>
                `).join('') || '<span class="xs soft" style="opacity:0.45;">—</span>'}
              </div>
            `).join('')}
          </div>

          <!-- Timed Grid -->
          <div class="week-cal-row week-cal-body-row">
            <div class="week-cal-axis-col week-cal-sticky-left" style="height:${gridHeightPx}px;">
              ${hours.map((hr) => `
                <div class="week-cal-hour-lbl mono" style="top:${hr.topPx}px;">${hr.label}</div>
              `).join('')}
            </div>

            ${dayData.map((day) => {
              const isToday = day.d === today;
              return `
                <div class="week-cal-day-col ${isToday ? 'is-today' : ''}" data-cal-day="${day.d}" style="height:${gridHeightPx}px;">
                  ${hours.map((hr) => `
                    <div class="week-cal-hour-line" style="top:${hr.topPx}px;"></div>
                    <div class="week-cal-half-line" style="top:${hr.topPx + Math.round(30 * PX_PER_MIN)}px;"></div>
                  `).join('')}

                  ${isToday && showNowLine ? `
                    <div class="week-cal-now" style="top:${nowTopPx}px;" aria-hidden="true">
                      <span class="week-cal-now-dot"></span>
                    </div>
                  ` : ''}

                  ${day.blocks.map((blk) => {
                    const topPx = Math.max(0, Math.round((blk.startMin - startMin) * PX_PER_MIN));
                    const heightPx = Math.max(22, Math.round((blk.endMin - blk.startMin) * PX_PER_MIN) - 2);
                    const widthPct = 100 / blk.colCount;
                    const leftPct = blk.col * widthPct;
                    const posStyle = `top:${topPx}px;height:${heightPx}px;left:calc(${leftPct.toFixed(2)}% + 2px);width:calc(${widthPct.toFixed(2)}% - 4px);`;

                    if (blk.kind === 'task') {
                      const compact = heightPx < 42;
                      return `
                        <div class="week-cal-block is-task ${blk.done ? 'is-done' : ''} ${compact ? 'is-compact' : ''}"
                          style="${posStyle}"
                          draggable="true"
                          data-drag-chk="${esc(blk.id)}"
                          data-drag-dur="${blk.remEst}"
                          data-cal-task="${esc(blk.id)}">
                          <div class="week-cal-blk-top">
                            <span class="week-cal-blk-chk" data-chk-toggle="${esc(blk.id)}" title="Abhaken">${blk.done ? icon('check', 10) : ''}</span>
                            <span class="week-cal-blk-time mono">${esc(blk.timeText)}</span>
                            ${!blk.done ? `<button type="button" class="week-cal-blk-btn" data-chk-partial="${esc(blk.id)}" title="Teilzeit loggen">+Zeit</button>` : ''}
                          </div>
                          <div class="week-cal-blk-title" data-chk-edit="${esc(blk.id)}" title="${esc(blk.title)}">${esc(blk.title)}</div>
                          ${!compact && blk.logged > 0 ? `<div class="week-cal-blk-meta mono">${blk.logged}m / ~${blk.est}m</div>` : ''}
                        </div>
                      `;
                    }

                    const cls = blk.kind === 'video' ? 'is-video' : blk.kind === 'workshop' ? 'is-workshop' : 'is-uni';
                    const compact = heightPx < 42;
                    return `
                      <div class="week-cal-block ${cls} ${compact ? 'is-compact' : ''}"
                        style="${posStyle}"
                        data-lec-open="${esc(blk.id)}"
                        data-lec-date="${day.d}"
                        title="${esc(blk.title)} (${esc(blk.timeText)})${blk.meta ? ` · ${esc(blk.meta)}` : ''}">
                        <div class="week-cal-blk-time mono">${esc(blk.timeText)}</div>
                        <div class="week-cal-blk-title">${esc(blk.title)}</div>
                        ${!compact && blk.meta ? `<div class="week-cal-blk-meta">${esc(blk.meta)}</div>` : ''}
                      </div>
                    `;
                  }).join('')}
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </div>
    </div>
  `;
}

export function bindWeekCalendarInteractions(root, { onDropChecklistToTime, onDropWorkloadToTime, onClickEmptySlot }) {
  const scroller = root.querySelector('.week-cal-scroll');
  if (!scroller) return;
  const startMin = Number(scroller.getAttribute('data-cal-start')) || DEFAULT_START_MIN;
  const endMin = Number(scroller.getAttribute('data-cal-end')) || DEFAULT_END_MIN;
  const ppm = Number(scroller.getAttribute('data-cal-ppm')) || PX_PER_MIN;

  const yToSnappedMin = (colEl, clientY) => {
    const rect = colEl.getBoundingClientRect();
    const relY = Math.max(0, clientY - rect.top);
    const rawMin = startMin + relY / ppm;
    return Math.max(startMin, Math.min(endMin - 30, snap15(rawMin)));
  };

  root.querySelectorAll('.week-cal-day-col').forEach((colEl) => {
    const dStr = colEl.getAttribute('data-cal-day');

    colEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      colEl.classList.add('cal-drag-over');
    });

    colEl.addEventListener('dragleave', (e) => {
      if (!colEl.contains(e.relatedTarget)) colEl.classList.remove('cal-drag-over');
    });

    colEl.addEventListener('drop', (e) => {
      e.preventDefault();
      colEl.classList.remove('cal-drag-over');
      const snappedStart = yToSnappedMin(colEl, e.clientY);
      const rawPayload = e.dataTransfer?.getData('text/plain') || '';
      if (!rawPayload) return;
      if (rawPayload.startsWith('wl:')) {
        const originKey = rawPayload.slice(3);
        if (onDropWorkloadToTime) onDropWorkloadToTime(originKey, dStr, snappedStart);
      } else {
        if (onDropChecklistToTime) onDropChecklistToTime(rawPayload, dStr, snappedStart);
      }
    });

    colEl.addEventListener('click', (e) => {
      // Only trigger empty-slot scheduling if user clicked the column background (not on an existing block/button)
      if (e.target.closest('.week-cal-block, button')) return;
      const snappedStart = yToSnappedMin(colEl, e.clientY);
      if (onClickEmptySlot) onClickEmptySlot(dStr, snappedStart);
    });
  });

  // Stop click bubbling from small block buttons so they don't trigger edit/empty-slot
  root.querySelectorAll('.week-cal-blk-chk, .week-cal-blk-btn, .week-cal-chip-chk').forEach((el) => {
    el.addEventListener('click', (e) => e.stopPropagation());
  });
}

export { formatTimeRangeFromMinutes };
