// Pure SVG interactive chart components (zero external dependencies, works 100% offline)

import { fmtMin, fmtDateShort, minToTime, toDateStr, toTimeStr, timeToMin, escapeHtml } from './store.js';

export function renderDayTimelineSVG({ span, lectures = [], entries = [], caffeine = [] }) {
  if (!span) return '';
  const W = 520, H = 68;
  const padL = 8, padR = 8;
  const barX = padL, barW = W - padL - padR;
  const barY = 20, barH = 20;
  const startM = span.wakeMin;
  const endM = Math.max(startM + 60, span.sleepMin);
  const dur = endM - startM;
  const xOf = (m) => barX + Math.max(0, Math.min(1, (m - startM) / dur)) * barW;
  const normMin = (tStr) => {
    let m = timeToMin(tStr);
    if (endM > 1440 && m < startM) m += 1440;
    return m;
  };

  const nowX = xOf(span.nowMin);
  const elapsedW = Math.max(0, nowX - barX);

  const lecRects = lectures
    .filter((l) => !l.cancelled && (l.attended || l.mode === 'live'))
    .map((l) => {
      const s = normMin(l.start);
      const e = normMin(l.end);
      const x1 = xOf(s);
      const x2 = xOf(e);
      if (x2 <= x1) return '';
      return `<rect x="${x1.toFixed(1)}" y="${barY}" width="${Math.max(2, x2 - x1).toFixed(1)}" height="${barH}" rx="3" fill="var(--prod)" opacity="0.72"><title>${escapeHtml(l.shortName)} (${escapeHtml(l.start)}–${escapeHtml(l.end)})</title></rect>`;
    })
    .join('');

  const studyRects = entries
    .filter((x) => x.k === 'l' || x.k === 'a')
    .map((x) => {
      const endMin = normMin(x.t || '12:00');
      const blockLen = Math.max(10, Math.min(240, Number(x.blockMin || x.m || 30)));
      const s = Math.max(startM, endMin - blockLen);
      const x1 = xOf(s);
      const x2 = xOf(endMin);
      if (x2 <= x1) return '';
      const color = x.k === 'a' ? 'var(--anki)' : 'var(--learn)';
      return `<rect x="${x1.toFixed(1)}" y="${barY + 3}" width="${Math.max(3, x2 - x1).toFixed(1)}" height="${barH - 6}" rx="2.5" fill="${color}" opacity="0.92"><title>${x.k === 'a' ? 'Anki' : 'Lernen'} · ${blockLen} min (${escapeHtml(x.t || '')})</title></rect>`;
    })
    .join('');

  const cafTicks = caffeine.map((c) => {
    const cx = xOf(normMin(c.t));
    return `
      <line x1="${cx.toFixed(1)}" y1="${barY - 6}" x2="${cx.toFixed(1)}" y2="${barY}" stroke="var(--caf)" stroke-width="2" stroke-linecap="round"><title>Koffein ${Number(c.mg) || 0} mg (${escapeHtml(c.t)})</title></line>
      <circle cx="${cx.toFixed(1)}" cy="${barY - 7}" r="2.2" fill="var(--caf)" />
    `;
  }).join('');

  // Clean 4 time ticks across wake -> sleep
  const ticks = [0, 0.33, 0.66, 1].map((f, idx) => {
    const m = startM + dur * f;
    return {
      x: xOf(m),
      txt: minToTime(m),
      anchor: idx === 0 ? 'start' : idx === 3 ? 'end' : 'middle'
    };
  });

  return `
    <svg viewBox="0 0 ${W} ${H}" aria-label="Tages-Zeitachse">
      <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="6" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1" />
      <rect x="${barX}" y="${barY}" width="${elapsedW.toFixed(1)}" height="${barH}" rx="6" fill="var(--bg-hover)" />
      ${lecRects}
      ${studyRects}
      ${cafTicks}
      <line x1="${nowX.toFixed(1)}" y1="${barY - 4}" x2="${nowX.toFixed(1)}" y2="${barY + barH + 4}" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" />
      ${ticks.map((t) => `<text x="${t.x.toFixed(1)}" y="${H - 4}" text-anchor="${t.anchor}" font-size="10" fill="var(--text-soft)" font-family="var(--mono)">${t.txt}</text>`).join('')}
    </svg>
  `;
}

export function renderDailyRingSVG(learnMin, goalMin) {
  const pct = goalMin > 0 ? Math.min(1, learnMin / goalMin) : 0;
  const reached = goalMin > 0 && learnMin >= goalMin;
  const r = 64;
  const circ = 2 * Math.PI * r;
  const dash = circ * pct;
  const strokeColor = reached ? 'var(--gold)' : 'var(--learn)';
  const glow = reached ? 'filter: drop-shadow(0 0 8px rgba(234,179,8,0.55));' : '';

  return `
    <svg viewBox="0 0 160 160" width="160" height="160" aria-label="Tagesring ${Math.round(pct * 100)} Prozent">
      <circle cx="80" cy="80" r="${r}" fill="none" stroke="var(--bg-soft)" stroke-width="14" />
      <circle cx="80" cy="80" r="${r}" fill="none"
        stroke="${strokeColor}"
        stroke-width="14"
        stroke-linecap="round"
        stroke-dasharray="${dash.toFixed(1)} ${circ.toFixed(1)}"
        transform="rotate(-90 80 80)"
        style="transition: stroke-dasharray 0.45s ease; ${glow}" />
    </svg>
  `;
}

export function renderRestOfDaySVG(live) {
  if (!live || !live.hasWake) return '';
  const { span, day } = live;
  const W = 520, H = 165;
  const padL = 36, padR = 14, padT = 14, padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const startM = Math.min(span.nowMin, span.sleepMin);
  const endM = Math.max(startM + 10, span.sleepMin);
  const steps = 24;

  const ptsLearn = [];
  const ptsProd = [];
  const ptsBoth = [];
  let maxPct = 10;

  for (let i = 0; i <= steps; i++) {
    const m = startM + ((endM - startM) * i) / steps;
    const awake = Math.max(1, m - span.wakeMin);
    const lp = Math.min(100, (day.learnTotal / awake) * 100);
    const pp = Math.min(100, (day.p / awake) * 100);
    const bp = Math.min(100, (day.total / awake) * 100);
    maxPct = Math.max(maxPct, bp);
    ptsLearn.push({ i, v: lp });
    ptsProd.push({ i, v: pp });
    ptsBoth.push({ i, v: bp });
  }

  const yMax = Math.min(100, Math.ceil((maxPct + 5) / 10) * 10);
  const xOf = (i) => padL + (plotW * i) / steps;
  const yOf = (v) => padT + plotH - (plotH * v) / yMax;
  const poly = (arr) => arr.map((p) => `${xOf(p.i).toFixed(1)},${yOf(p.v).toFixed(1)}`).join(' ');

  const ticks = [0, 0.5, 1];
  const xLabels = [
    { x: padL, txt: minToTime(startM) },
    { x: padL + plotW / 2, txt: minToTime((startM + endM) / 2) },
    { x: padL + plotW, txt: minToTime(endM) }
  ];

  return `
    <svg viewBox="0 0 ${W} ${H}" aria-label="Rest des Tages Prognose">
      ${ticks.map((t) => {
        const val = Math.round(yMax * t);
        const y = yOf(val);
        return `
          <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3 3" />
          <text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--text-soft)">${val}%</text>
        `;
      }).join('')}
      <polyline fill="none" stroke="var(--both)" stroke-width="2.4" points="${poly(ptsBoth)}" />
      <polyline fill="none" stroke="var(--learn)" stroke-width="2.2" points="${poly(ptsLearn)}" />
      <polyline fill="none" stroke="var(--prod)" stroke-width="2" stroke-dasharray="4 3" points="${poly(ptsProd)}" />
      ${xLabels.map((l, idx) => `
        <text x="${l.x}" y="${H - 6}" text-anchor="${idx === 0 ? 'start' : idx === 2 ? 'end' : 'middle'}" font-size="10" fill="var(--text-soft)">${l.txt}</text>
      `).join('')}
    </svg>
  `;
}

export function renderTimerProjectionSVG(live, timerStatus) {
  if (!live || !live.hasWake || !timerStatus || timerStatus.mode !== 'countdown') return '';
  const { span, day } = live;
  const W = 520, H = 150;
  const padL = 36, padR = 14, padT = 14, padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const remMin = Math.max(1, timerStatus.remainingSec / 60);
  const elapsedAlreadyMin = timerStatus.elapsedSec / 60;
  const totalAdd = Math.max(1, timerStatus.durationSec / 60);
  const steps = 20;

  const ptsLearn = [], ptsProd = [], ptsBoth = [];
  let maxPct = 15;

  for (let i = 0; i <= steps; i++) {
    const frac = i / steps;
    const futureMin = remMin * frac;
    const addedSoFar = elapsedAlreadyMin + futureMin;
    const awake = Math.max(1, span.elapsedMin + futureMin);
    const lVal = day.learnTotal + (timerStatus.kind === 'l' || timerStatus.kind === 'a' ? addedSoFar : 0);
    const pVal = day.p + (timerStatus.kind === 'p' ? addedSoFar : 0);
    const bVal = lVal + pVal;

    const lp = Math.min(100, (lVal / awake) * 100);
    const pp = Math.min(100, (pVal / awake) * 100);
    const bp = Math.min(100, (bVal / awake) * 100);
    maxPct = Math.max(maxPct, bp);
    ptsLearn.push({ i, v: lp });
    ptsProd.push({ i, v: pp });
    ptsBoth.push({ i, v: bp });
  }

  const yMax = Math.min(100, Math.ceil((maxPct + 5) / 10) * 10);
  const xOf = (i) => padL + (plotW * i) / steps;
  const yOf = (v) => padT + plotH - (plotH * v) / yMax;
  const poly = (arr) => arr.map((p) => `${xOf(p.i).toFixed(1)},${yOf(p.v).toFixed(1)}`).join(' ');

  const endLearn = ptsLearn[ptsLearn.length - 1].v;
  const endProd = ptsProd[ptsProd.length - 1].v;
  const endBoth = ptsBoth[ptsBoth.length - 1].v;

  return {
    endLearn,
    endProd,
    endBoth,
    totalAdd: Math.round(totalAdd),
    svg: `
      <svg viewBox="0 0 ${W} ${H}" aria-label="Timer Prognose">
        <line x1="${padL}" y1="${yOf(yMax)}" x2="${W - padR}" y2="${yOf(yMax)}" stroke="var(--border)" stroke-dasharray="3 3" />
        <line x1="${padL}" y1="${yOf(yMax / 2)}" x2="${W - padR}" y2="${yOf(yMax / 2)}" stroke="var(--border)" stroke-dasharray="3 3" />
        <text x="${padL - 6}" y="${yOf(yMax) + 4}" text-anchor="end" font-size="10" fill="var(--text-soft)">${yMax}%</text>
        <text x="${padL - 6}" y="${yOf(yMax / 2) + 4}" text-anchor="end" font-size="10" fill="var(--text-soft)">${Math.round(yMax / 2)}%</text>
        <polyline fill="none" stroke="var(--both)" stroke-width="2.4" points="${poly(ptsBoth)}" />
        <polyline fill="none" stroke="var(--learn)" stroke-width="2.2" points="${poly(ptsLearn)}" />
        <polyline fill="none" stroke="var(--prod)" stroke-width="2" stroke-dasharray="4 3" points="${poly(ptsProd)}" />
        <text x="${padL}" y="${H - 6}" font-size="10" fill="var(--text-soft)">Jetzt</text>
        <text x="${W - padR}" y="${H - 6}" text-anchor="end" font-size="10" fill="var(--text-soft)">Ende (+${Math.round(remMin)} min)</text>
      </svg>
    `
  };
}

export function renderCaffeineCurveSVG(caf) {
  const { points, nowMs, sleepMs } = caf;
  if (!points || points.length < 2) return '';
  const W = 520, H = 160;
  const padL = 38, padR = 14, padT = 14, padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const minMs = points[0].ms;
  const maxMs = points[points.length - 1].ms;
  const maxMg = Math.max(100, Math.ceil(Math.max(...points.map((p) => p.mg), 50) / 50) * 50);

  const xOf = (ms) => padL + ((ms - minMs) / Math.max(1, maxMs - minMs)) * plotW;
  const yOf = (mg) => padT + plotH - (mg / maxMg) * plotH;

  const polyPts = points.map((p) => `${xOf(p.ms).toFixed(1)},${yOf(p.mg).toFixed(1)}`).join(' ');
  const areaPts = `${xOf(minMs).toFixed(1)},${(padT + plotH).toFixed(1)} ${polyPts} ${xOf(maxMs).toFixed(1)},${(padT + plotH).toFixed(1)}`;
  const y50 = yOf(50);
  const nowX = xOf(Math.min(maxMs, Math.max(minMs, nowMs)));
  const sleepX = xOf(Math.min(maxMs, Math.max(minMs, sleepMs)));

  const labels = [0, 0.33, 0.66, 1].map((f) => {
    const ms = minMs + (maxMs - minMs) * f;
    return { x: xOf(ms), txt: toTimeStr(new Date(ms)) };
  });

  return `
    <svg viewBox="0 0 ${W} ${H}" aria-label="Koffein Verlaufskurve">
      <line x1="${padL}" y1="${y50}" x2="${W - padR}" y2="${y50}" stroke="var(--kit)" stroke-dasharray="4 3" stroke-width="1.2" />
      <text x="${W - padR - 2}" y="${y50 - 4}" text-anchor="end" font-size="9.5" fill="var(--kit)">50 mg Grenze</text>
      <text x="${padL - 6}" y="${yOf(maxMg) + 4}" text-anchor="end" font-size="10" fill="var(--text-soft)">${maxMg}</text>
      <text x="${padL - 6}" y="${yOf(0) + 3}" text-anchor="end" font-size="10" fill="var(--text-soft)">0</text>
      <polygon fill="var(--caf-soft)" points="${areaPts}" />
      <polyline fill="none" stroke="var(--caf)" stroke-width="2.4" points="${polyPts}" />
      <line x1="${nowX}" y1="${padT}" x2="${nowX}" y2="${padT + plotH}" stroke="var(--learn)" stroke-width="1.4" stroke-dasharray="2 2" />
      <text x="${nowX + 3}" y="${padT + 10}" font-size="9.5" fill="var(--learn)">Jetzt</text>
      <line x1="${sleepX}" y1="${padT}" x2="${sleepX}" y2="${padT + plotH}" stroke="var(--purple)" stroke-width="1.4" stroke-dasharray="3 2" />
      <text x="${sleepX - 3}" y="${padT + 10}" text-anchor="end" font-size="9.5" fill="var(--purple)">Schlaf</text>
      ${labels.map((l, idx) => `
        <text x="${l.x}" y="${H - 6}" text-anchor="${idx === 0 ? 'start' : idx === labels.length - 1 ? 'end' : 'middle'}" font-size="10" fill="var(--text-soft)">${l.txt}</text>
      `).join('')}
    </svg>
  `;
}

export function renderWakeRatioBarsSVG(rows) {
  // rows: newest first! [{ d, awakeMin, lMin, aMin, pMin, lPct, aPct, pPct, totalPct }]
  const W = 560, H = 190;
  const padL = 34, padR = 10, padT = 14, padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const n = Math.max(1, rows.length);
  const maxPct = Math.max(30, Math.min(100, Math.ceil((Math.max(...rows.map((r) => r.totalPct), 25) + 5) / 10) * 10));
  const barSlot = plotW / n;
  const barW = Math.max(10, Math.min(28, barSlot * 0.68));

  const yOf = (pct) => padT + plotH - (pct / maxPct) * plotH;

  return `
    <svg viewBox="0 0 ${W} ${H}" aria-label="14 Tage Lernzeit an Wachzeit">
      ${[0, 0.5, 1].map((t) => {
        const v = Math.round(maxPct * t);
        const y = yOf(v);
        return `
          <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3 3" />
          <text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--text-soft)">${v}%</text>
        `;
      }).join('')}
      ${rows.map((r, i) => {
        const cx = padL + i * barSlot + barSlot / 2;
        const x = cx - barW / 2;
        const hL = (r.lPct / maxPct) * plotH;
        const hA = (r.aPct / maxPct) * plotH;
        const hP = (r.pPct / maxPct) * plotH;
        const yBase = padT + plotH;
        const yL = yBase - hL;
        const yA = yL - hA;
        const yP = yA - hP;
        const tip = `${fmtDateShort(r.d)} · Wachzeit ${fmtMin(r.awakeMin)} · Lernen ${fmtMin(r.lMin)} (${r.lPct.toFixed(1)}%) · Anki ${fmtMin(r.aMin)} (${r.aPct.toFixed(1)}%) · Vorlesung/Prod. ${fmtMin(r.pMin)} (${r.pPct.toFixed(1)}%) · Ges. ${r.totalPct.toFixed(1)}%`;
        return `
          <g class="bar-hit" data-tip="${escapeHtml(tip)}" style="cursor:pointer;">
            <rect x="${x - 2}" y="${padT}" width="${barW + 4}" height="${plotH}" fill="transparent" />
            ${hL > 0 ? `<rect x="${x}" y="${yL}" width="${barW}" height="${hL}" rx="2" fill="var(--learn)" />` : ''}
            ${hA > 0 ? `<rect x="${x}" y="${yA}" width="${barW}" height="${hA}" rx="2" fill="var(--anki)" />` : ''}
            ${hP > 0 ? `<rect x="${x}" y="${yP}" width="${barW}" height="${hP}" rx="2" fill="var(--prod)" />` : ''}
            <text x="${cx}" y="${H - 12}" text-anchor="middle" font-size="9.5" fill="var(--text-soft)">${fmtDateShort(r.d).slice(0, 5)}</text>
          </g>
        `;
      }).join('')}
    </svg>
  `;
}

export function renderHistoryBarsSVG(rows, goalMin) {
  // rows: [{ d, lMin, aMin, learnTotal, goalMin?, isRest? }] oldest -> newest
  const W = 580, H = 195;
  const padL = 36, padR = 12, padT = 14, padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const n = Math.max(1, rows.length);
  const maxMin = Math.max(goalMin * 1.2, ...rows.map((r) => r.learnTotal), 60);
  const maxHours = Math.ceil(maxMin / 60);
  const yMaxMin = maxHours * 60;
  const barSlot = plotW / n;
  const barW = Math.max(3, Math.min(24, barSlot * 0.72));
  const yOf = (m) => padT + plotH - (m / yMaxMin) * plotH;
  const yGoal = yOf(goalMin);
  const labelStep = n > 45 ? 15 : n > 20 ? 5 : 2;

  return `
    <svg viewBox="0 0 ${W} ${H}" aria-label="Lernzeit Verlauf">
      ${Array.from({ length: maxHours + 1 }, (_, h) => {
        if (maxHours > 6 && h % 2 !== 0 && h !== maxHours) return '';
        const y = yOf(h * 60);
        return `
          <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3 3" />
          <text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--text-soft)">${h}h</text>
        `;
      }).join('')}
      <line x1="${padL}" y1="${yGoal}" x2="${W - padR}" y2="${yGoal}" stroke="var(--gold)" stroke-width="1.6" stroke-dasharray="5 4" />
      ${rows.map((r, i) => {
        const cx = padL + i * barSlot + barSlot / 2;
        const x = cx - barW / 2;
        const rowGoal = r.goalMin !== undefined ? r.goalMin : goalMin;
        const hitGoal = rowGoal > 0 ? r.learnTotal >= rowGoal : r.learnTotal > 0;
        const hL = (r.lMin / yMaxMin) * plotH;
        const hA = (r.aMin / yMaxMin) * plotH;
        const yBase = padT + plotH;
        const restLabel = r.isRest ? ` · Ruhetag (Ziel ${fmtMin(rowGoal)})` : '';
        const tip = `${fmtDateShort(r.d)} · Lernen inkl. Anki: ${fmtMin(r.learnTotal)} (davon Anki: ${fmtMin(r.aMin)})${restLabel}${hitGoal ? ' · Ziel erreicht' : r.isRest ? ' · Serie geschützt' : ''}`;
        return `
          <g class="bar-hit" data-tip="${escapeHtml(tip)}" style="cursor:pointer;">
            <rect x="${x - 1}" y="${padT}" width="${barW + 2}" height="${plotH}" fill="transparent" />
            ${hL > 0 ? `<rect x="${x}" y="${yBase - hL}" width="${barW}" height="${hL}" rx="2" fill="var(--learn)" opacity="${hitGoal ? '1' : '0.45'}" />` : ''}
            ${hA > 0 ? `<rect x="${x}" y="${yBase - hL - hA}" width="${barW}" height="${hA}" rx="2" fill="var(--anki)" opacity="${hitGoal ? '1' : '0.78'}" />` : ''}
            ${r.isRest && r.learnTotal === 0 ? `<circle cx="${cx}" cy="${yBase - 4}" r="2.2" fill="var(--kit)" opacity="0.55" />` : ''}
            ${(i % labelStep === 0 || i === n - 1) ? `<text x="${cx}" y="${H - 8}" text-anchor="middle" font-size="9.5" fill="var(--text-soft)">${fmtDateShort(r.d).slice(0, 5)}</text>` : ''}
          </g>
        `;
      }).join('')}
    </svg>
  `;
}

export function renderCaffeine14dSVG(rows, limitMg = 400) {
  const W = 540, H = 155;
  const padL = 38, padR = 12, padT = 14, padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const n = Math.max(1, rows.length);
  const maxMg = Math.max(limitMg, ...rows.map((r) => r.mg), 200);
  const slot = plotW / n;
  const barW = Math.max(8, Math.min(26, slot * 0.65));
  const yOf = (v) => padT + plotH - (v / maxMg) * plotH;

  return `
    <svg viewBox="0 0 ${W} ${H}" aria-label="14 Tage Koffein">
      <line x1="${padL}" y1="${yOf(limitMg)}" x2="${W - padR}" y2="${yOf(limitMg)}" stroke="var(--danger)" stroke-dasharray="4 3" stroke-width="1.2" />
      <text x="${padL - 5}" y="${yOf(limitMg) + 4}" text-anchor="end" font-size="9.5" fill="var(--danger)">${limitMg}</text>
      <text x="${padL - 5}" y="${yOf(0) + 3}" text-anchor="end" font-size="9.5" fill="var(--text-soft)">0</text>
      ${rows.map((r, i) => {
        const cx = padL + i * slot + slot / 2;
        const h = (r.mg / maxMg) * plotH;
        const tip = `${fmtDateShort(r.d)} · ${r.mg} mg Koffein`;
        return `
          <g class="bar-hit" data-tip="${escapeHtml(tip)}" style="cursor:pointer;">
            <rect x="${cx - barW / 2}" y="${padT}" width="${barW}" height="${plotH}" fill="transparent" />
            ${h > 0 ? `<rect x="${cx - barW / 2}" y="${padT + plotH - h}" width="${barW}" height="${h}" rx="3" fill="${r.mg > limitMg ? 'var(--danger)' : 'var(--caf)'}" />` : ''}
            ${i % 2 === 0 ? `<text x="${cx}" y="${H - 6}" text-anchor="middle" font-size="9.5" fill="var(--text-soft)">${fmtDateShort(r.d).slice(0, 5)}</text>` : ''}
          </g>
        `;
      }).join('')}
    </svg>
  `;
}

export function renderHeatmap20WeeksSVG(cells, goalMin) {
  // cells: 140 items [{ d, min, col (0..19), row (0..6), goalMin?, isRest? }]
  const cellSize = 15;
  const gap = 4;
  const padL = 24;
  const padT = 8;
  const W = padL + 20 * (cellSize + gap) + 8;
  const H = padT + 7 * (cellSize + gap) + 8;
  const dayLabels = ['Mo', '', 'Mi', '', 'Fr', '', 'So'];

  const colorFor = (c) => {
    const cellGoal = c.goalMin !== undefined ? c.goalMin : goalMin;
    if (c.min <= 0) return c.isRest ? 'rgba(0, 150, 130, 0.10)' : 'var(--bg-soft)';
    const r = cellGoal > 0 ? c.min / cellGoal : 1;
    if (r >= 1) return 'var(--kit)';
    if (r >= 0.7) return 'rgba(0, 150, 130, 0.72)';
    if (r >= 0.4) return 'rgba(0, 150, 130, 0.45)';
    return 'rgba(0, 150, 130, 0.24)';
  };

  return `
    <svg viewBox="0 0 ${W} ${H}" style="min-width: 390px;" aria-label="20 Wochen Aktivitäts-Heatmap">
      ${dayLabels.map((lbl, r) => lbl ? `<text x="2" y="${padT + r * (cellSize + gap) + 11}" font-size="9.5" fill="var(--text-soft)">${lbl}</text>` : '').join('')}
      ${cells.map((c) => {
        const x = padL + c.col * (cellSize + gap);
        const y = padT + c.row * (cellSize + gap);
        const cellGoal = c.goalMin !== undefined ? c.goalMin : goalMin;
        const hit = cellGoal > 0 ? c.min >= cellGoal : c.min > 0;
        const restNote = c.isRest ? ` · Ruhetag (Ziel ${fmtMin(cellGoal)})` : '';
        const tip = `${fmtDateShort(c.d)} · ${fmtMin(c.min)}${restNote}${hit ? ' · Ziel erreicht' : c.isRest ? ' · Serie geschützt' : ''}`;
        return `<rect class="bar-hit" data-tip="${escapeHtml(tip)}" x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="3.5" fill="${colorFor(c)}" stroke="${c.isRest && c.min <= 0 ? 'rgba(0, 150, 130, 0.28)' : 'var(--border)'}" stroke-width="0.6" style="cursor:pointer;" />`;
      }).join('')}
    </svg>
  `;
}

export function renderSimpleBarsSVG(items, { valueFormatter = (v) => String(v), color = 'var(--learn)' } = {}) {
  // items: [{ label, value, tip }]
  const W = 540, H = 150;
  const padL = 12, padR = 12, padT = 18, padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(1, ...items.map((x) => x.value));
  const slot = plotW / Math.max(1, items.length);
  const barW = Math.max(8, Math.min(34, slot * 0.66));

  return `
    <svg viewBox="0 0 ${W} ${H}">
      ${items.map((it, i) => {
        const cx = padL + i * slot + slot / 2;
        const h = (it.value / maxVal) * plotH;
        const y = padT + plotH - h;
        const tip = it.tip || `${it.label}: ${valueFormatter(it.value)}`;
        return `
          <g class="bar-hit" data-tip="${escapeHtml(tip)}" style="cursor:pointer;">
            <rect x="${cx - barW / 2}" y="${padT}" width="${barW}" height="${plotH}" fill="transparent" />
            ${h > 0 ? `<rect x="${cx - barW / 2}" y="${y}" width="${barW}" height="${h}" rx="3" fill="${color}" />` : ''}
            ${items.length <= 8 && it.value > 0 ? `<text x="${cx}" y="${Math.max(12, y - 4)}" text-anchor="middle" font-size="9.5" fill="var(--text-muted)">${escapeHtml(valueFormatter(it.value))}</text>` : ''}
            ${(items.length <= 12 || i % 2 === 0) ? `<text x="${cx}" y="${H - 6}" text-anchor="middle" font-size="9.5" fill="var(--text-soft)">${escapeHtml(it.label)}</text>` : ''}
          </g>
        `;
      }).join('')}
    </svg>
  `;
}

export function renderAnkiSyncChartSVG(seriesOrPoints = [], { mode = 'all', compact = false } = {}) {
  // Supports both new buildAnkiTimelineSeries() object AND legacy raw points array
  const isSeries = seriesOrPoints && !Array.isArray(seriesOrPoints) && Array.isArray(seriesOrPoints.points);
  const points = isSeries ? seriesOrPoints.points : (Array.isArray(seriesOrPoints) ? seriesOrPoints : []);
  const dailyBars = isSeries && Array.isArray(seriesOrPoints.dailyBars) ? seriesOrPoints.dailyBars : [];
  const dayTicks = isSeries && Array.isArray(seriesOrPoints.dayTicks) ? seriesOrPoints.dayTicks : [];
  const range = isSeries ? (seriesOrPoints.range || '7d') : 'all';

  if (!points.length && !dailyBars.some((b) => b.cardsDone > 0)) return '';

  const W = 580;
  const H = compact ? 162 : 216;
  const padL = 38, padR = 14, padT = 16, padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const n = points.length;

  const showTotal = mode === 'all' || mode === 'total';
  const showBRG = mode === 'all' || mode === 'brg';

  const minTs = isSeries
    ? seriesOrPoints.windowStartMs
    : (n ? points[0].ts : Date.now() - 86400000);
  const maxTs = isSeries
    ? seriesOrPoints.windowEndMs
    : Math.max(minTs + 3600000, n ? points[n - 1].ts : Date.now());
  const spanMs = Math.max(60 * 1000, maxTs - minTs);

  let rawMax = 10;
  for (const p of points) {
    if (showTotal) rawMax = Math.max(rawMax, Number(p.tot) || 0);
    if (showBRG) rawMax = Math.max(rawMax, Number(p.b) || 0, Number(p.r) || 0, Number(p.g) || 0);
  }
  for (const b of dailyBars) {
    rawMax = Math.max(rawMax, Number(b.cardsDone) || 0);
  }
  const stepUnit = rawMax > 250 ? 50 : rawMax > 80 ? 20 : 10;
  const yMax = Math.max(10, Math.ceil((rawMax * 1.1) / stepUnit) * stepUnit);

  const xOfTs = (ts) => {
    const clamped = Math.max(minTs, Math.min(maxTs, Number(ts) || minTs));
    return padL + ((clamped - minTs) / spanMs) * plotW;
  };
  const yOf = (val) => padT + plotH - (Math.max(0, Number(val) || 0) / yMax) * plotH;

  // Build segment-by-segment line paths so reconstructed spans render cleanly dashed
  const buildSegmentedLines = (getter, color, width) => {
    if (n < 2) return '';
    const out = [];
    for (let i = 1; i < n; i++) {
      const a = points[i - 1];
      const b = points[i];
      const isDash = Boolean(a.reconstructed || b.reconstructed);
      out.push(
        `<line x1="${xOfTs(a.ts).toFixed(1)}" y1="${yOf(getter(a)).toFixed(1)}" x2="${xOfTs(b.ts).toFixed(1)}" y2="${yOf(getter(b)).toFixed(1)}" stroke="${color}" stroke-width="${width}" stroke-linecap="round"${isDash ? ' stroke-dasharray="4 3" opacity="0.82"' : ''} />`
      );
    }
    return out.join('');
  };

  const totalAreaPts = n >= 2 && showTotal
    ? `${xOfTs(points[0].ts).toFixed(1)},${(padT + plotH).toFixed(1)} ${points.map((p) => `${xOfTs(p.ts).toFixed(1)},${yOf(p.tot).toFixed(1)}`).join(' ')} ${xOfTs(points[n - 1].ts).toFixed(1)},${(padT + plotH).toFixed(1)}`
    : '';

  // Subtle vertical day dividers & true proportional X-axis labels
  let gridLinesHtml = '';
  let xLabelsHtml = '';
  if (range === '1d') {
    // 4-hour ticks across Today (04:00 -> Jetzt)
    const tickStepMs = spanMs <= 8 * 3600000 ? 2 * 3600000 : 4 * 3600000;
    const ticks = [];
    for (let t = minTs; t <= maxTs; t += tickStepMs) ticks.push(t);
    if (ticks[ticks.length - 1] < maxTs - 3600000) ticks.push(maxTs);
    gridLinesHtml = ticks.slice(1).map((t) => {
      const x = xOfTs(t).toFixed(1);
      return `<line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + plotH}" stroke="var(--border)" stroke-dasharray="2 3" stroke-width="1" />`;
    }).join('');
    xLabelsHtml = ticks.map((t, idx) => {
      const anchor = idx === 0 ? 'start' : idx === ticks.length - 1 ? 'end' : 'middle';
      return `<text x="${xOfTs(t).toFixed(1)}" y="${H - 7}" text-anchor="${anchor}" font-size="9.5" fill="var(--text-soft)" font-family="var(--mono)">${toTimeStr(new Date(t))}</text>`;
    }).join('');
  } else if (dayTicks.length) {
    const maxLabels = compact ? 5 : 7;
    const step = Math.max(1, Math.ceil(dayTicks.length / maxLabels));
    gridLinesHtml = dayTicks.slice(1).map((dt) => {
      const x = xOfTs(dt.ts).toFixed(1);
      return `<line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + plotH}" stroke="var(--border)" stroke-dasharray="2 3" stroke-width="1" />`;
    }).join('');
    xLabelsHtml = dayTicks.map((dt, idx) => {
      if (idx % step !== 0 && idx !== dayTicks.length - 1) return '';
      // Center label inside the day column when multi-day columns exist
      const nextTs = idx + 1 < dayTicks.length ? dayTicks[idx + 1].ts : maxTs;
      const cx = (xOfTs(dt.ts) + xOfTs(nextTs)) / 2;
      const lbl = fmtDateShort(dt.dStr).slice(0, 5);
      return `<text x="${cx.toFixed(1)}" y="${H - 7}" text-anchor="middle" font-size="9.5" fill="var(--text-soft)" font-family="var(--mono)">${lbl}</text>`;
    }).join('');
  }

  // Subtle Daily Reviewed-Cards Bars along bottom (100% exact from revlog incl. AnkiDroid!)
  const dailyBarsHtml = dailyBars.map((bar) => {
    if (!bar.cardsDone) return '';
    const x1 = xOfTs(bar.startMs);
    const x2 = xOfTs(Math.min(maxTs, bar.endMs));
    const colW = Math.max(4, x2 - x1);
    const barW = Math.max(4, Math.min(28, colW * 0.56));
    const bx = x1 + (colW - barW) / 2;
    const h = Math.max(3, (bar.cardsDone / yMax) * plotH);
    const by = padT + plotH - h;
    const srcTag = bar.hasAnkiDroidNoSync ? 'AnkiDroid/Revlog (ohne Laptop-Sync)' : 'Revlog';
    const splitTxt = (bar.bDone || bar.rDone || bar.gDone)
      ? ` · B:${bar.bDone} R:${bar.rDone} G:${bar.gDone}`
      : '';
    const tip = `${fmtDateShort(bar.dStr)} · ${bar.cardsDone} erledigte Karten (${bar.revs} Reviews · ${bar.minutes} min · ${srcTag}${splitTxt})`;
    return `
      <g class="bar-hit" data-tip="${escapeHtml(tip)}" style="cursor:pointer;">
        <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2.5"
          fill="var(--kit)" opacity="${bar.hasAnkiDroidNoSync ? '0.26' : '0.18'}"
          ${bar.hasAnkiDroidNoSync ? 'stroke="var(--kit)" stroke-width="0.9" stroke-dasharray="2 2"' : ''} />
      </g>
    `;
  }).join('');

  const dotR = n > 36 ? 2.4 : compact ? 2.8 : 3.3;

  const hitGroups = points.map((p, i) => {
    const cx = xOfTs(p.ts);
    const prevX = i > 0 ? xOfTs(points[i - 1].ts) : padL;
    const nextX = i < n - 1 ? xOfTs(points[i + 1].ts) : (padL + plotW);
    const hitLeft = i === 0 ? Math.max(padL, cx - 16) : (prevX + cx) / 2;
    const hitRight = i === n - 1 ? Math.min(padL + plotW, cx + 16) : (cx + nextX) / 2;
    const hitW = Math.max(10, hitRight - hitLeft);

    const dt = new Date(p.ts);
    const dStr = fmtDateShort(p.dStr || toDateStr(dt));
    const tStr = toTimeStr(dt);
    const prev = i > 0 ? points[i - 1] : null;
    const delta = prev ? (Number(p.tot) || 0) - (Number(prev.tot) || 0) : null;
    const deltaTxt = delta !== null ? ` (${delta > 0 ? '+' : ''}${delta})` : '';
    const kindNote = p.note ? ` · ${p.note}` : '';
    const tip = `${dStr} ${tStr} · Fällig: ${p.tot} Karten (~${p.estMin || 0} min)${deltaTxt} · B:${p.b} R:${p.r} G:${p.g}${kindNote}`;

    const isRecon = Boolean(p.reconstructed);
    const mkDot = (cy, col, extraR = 0) => isRecon
      ? `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(dotR + extraR).toFixed(1)}" fill="var(--bg-elev)" stroke="${col}" stroke-width="1.6" />`
      : `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(dotR + extraR).toFixed(1)}" fill="${col}" stroke="var(--bg-elev)" stroke-width="1" />`;

    return `
      <g class="bar-hit" data-tip="${escapeHtml(tip)}" style="cursor:pointer;">
        <rect x="${hitLeft.toFixed(1)}" y="${padT}" width="${hitW.toFixed(1)}" height="${plotH}" fill="transparent" />
        ${showBRG ? mkDot(yOf(p.g), 'var(--kit)', -0.3) : ''}
        ${showBRG ? mkDot(yOf(p.b), 'var(--learn)', -0.3) : ''}
        ${showBRG ? mkDot(yOf(p.r), 'var(--danger)', -0.3) : ''}
        ${showTotal ? mkDot(yOf(p.tot), 'var(--anki)', 0.4) : ''}
      </g>
    `;
  }).join('');

  return `
    <svg viewBox="0 0 ${W} ${H}" aria-label="Anki Zeitverlauf">
      <defs>
        <linearGradient id="ankiAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--anki)" stop-opacity="0.16" />
          <stop offset="100%" stop-color="var(--anki)" stop-opacity="0.01" />
        </linearGradient>
      </defs>
      ${[0, 0.5, 1].map((t) => {
        const val = Math.round(yMax * t);
        const y = yOf(val);
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" />
          <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--text-soft)" font-family="var(--mono)">${val}</text>
        `;
      }).join('')}
      ${gridLinesHtml}
      ${dailyBarsHtml}
      ${totalAreaPts ? `<polygon fill="url(#ankiAreaGrad)" points="${totalAreaPts}" pointer-events="none" />` : ''}
      ${showBRG ? buildSegmentedLines((p) => p.g, 'var(--kit)', 1.8) : ''}
      ${showBRG ? buildSegmentedLines((p) => p.b, 'var(--learn)', 1.8) : ''}
      ${showBRG ? buildSegmentedLines((p) => p.r, 'var(--danger)', 1.8) : ''}
      ${showTotal ? buildSegmentedLines((p) => p.tot, 'var(--anki)', 2.3) : ''}
      ${hitGroups}
      ${xLabelsHtml}
    </svg>
  `;
}

export function bindChartTooltips(container) {
  container.querySelectorAll('.chart-box').forEach((box) => {
    const tipEl = box.parentElement?.querySelector('.chart-tooltip');
    if (!tipEl) return;
    box.querySelectorAll('.bar-hit').forEach((el) => {
      const show = () => {
        const txt = el.getAttribute('data-tip');
        if (txt) tipEl.textContent = txt;
      };
      el.addEventListener('click', show);
      el.addEventListener('pointerenter', show);
      el.addEventListener('touchstart', show, { passive: true });
    });
  });
}

// ---------- StudyFlow v25: Visual Cockpit Charts (Mini Rings, Sparkbars, Weekly Burn-Down, Estimate Accuracy) ----------

export function renderMiniRingSVG(pct = 0, color = 'var(--kit)', { size = 86, stroke = 8, centerTop = '', centerSub = '' } = {}) {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  const r = (size - stroke) / 2;
  const cx = size / 2;
  const circ = 2 * Math.PI * r;
  const dash = (clamped / 100) * circ;
  return `
    <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" class="mini-ring-svg" aria-label="${Math.round(clamped)} Prozent">
      <circle cx="${cx}" cy="${cx}" r="${r.toFixed(1)}" fill="none" stroke="var(--bg-soft)" stroke-width="${stroke}" />
      <circle cx="${cx}" cy="${cx}" r="${r.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${stroke}"
        stroke-linecap="round"
        stroke-dasharray="${dash.toFixed(1)} ${circ.toFixed(1)}"
        transform="rotate(-90 ${cx} ${cx})" />
      ${centerTop ? `<text x="${cx}" y="${centerSub ? (cx - 2).toFixed(1) : (cx + 5).toFixed(1)}" text-anchor="middle" font-size="15" font-weight="750" font-family="var(--mono)" fill="var(--text)">${escapeHtml(centerTop)}</text>` : ''}
      ${centerSub ? `<text x="${cx}" y="${(cx + 12).toFixed(1)}" text-anchor="middle" font-size="9" fill="var(--text-soft)">${escapeHtml(centerSub)}</text>` : ''}
    </svg>
  `;
}

export function renderWeekPaceSparkSVG(spark = [], color = 'var(--learn)') {
  if (!Array.isArray(spark) || spark.length < 2) return '';
  const W = 132, H = 36;
  const maxV = Math.max(30, ...spark.map((p) => Number(p.val) || 0));
  const slot = W / spark.length;
  const barW = Math.max(8, slot - 5);
  return `
    <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="radar-spark-svg" aria-hidden="true">
      ${spark.map((p, i) => {
        const val = Math.max(0, Number(p.val) || 0);
        const h = Math.max(3, (val / maxV) * (H - 8));
        const x = i * slot + (slot - barW) / 2;
        const y = H - h - 2;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${p.current ? color : 'var(--border-strong)'}" opacity="${p.current ? '1' : '0.68'}"><title>${escapeHtml(p.lbl)}: ${fmtMin(val)}</title></rect>`;
      }).join('')}
    </svg>
  `;
}

export function renderWeeklyBurndownSVG(wl, { compact = false } = {}) {
  if (!wl || !Array.isArray(wl.days) || !wl.days.length) return '';
  const W = 580, H = compact ? 182 : 228;
  const padL = 44, padR = 16, padT = compact ? 14 : 18, padB = compact ? 28 : 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const days = wl.days;
  const gradId = compact ? 'sfBurnGradCompact' : 'sfBurnGrad';

  // 8 x-points: Start (Mo 00:00 = index 0) + after each day Mo..So (indices 1..7)
  const maxRemMin = Math.max(
    120,
    wl.totalExpectedMin || 0,
    ...days.map((d) => Math.max(d.doneMin + d.scheduledOpenMin + d.ankiRemMin, d.actualRem || 0, d.projectedRem || 0))
  );
  const maxH = Math.max(2, Math.ceil((maxRemMin / 60) * 1.1));
  const yMaxMin = maxH * 60;

  const slotW = plotW / 7;
  const xDayCenter = (i) => padL + i * slotW + slotW / 2;
  const xPoint = (idx0to7) => padL + (plotW * idx0to7) / 7;
  const yOf = (min) => padT + plotH - (Math.max(0, min) / yMaxMin) * plotH;

  // Ideal line from (0, totalExpectedMin) -> (activeEnd, 0)
  const idealPts = [
    `${xPoint(0).toFixed(1)},${yOf(wl.totalExpectedMin).toFixed(1)}`,
    ...days.map((d, i) => `${xPoint(i + 1).toFixed(1)},${yOf(d.idealRem).toFixed(1)}`)
  ].join(' ');

  // Actual remaining burn-down points (Mo start through today)
  const actualCoords = [{ x: xPoint(0), y: yOf(wl.totalExpectedMin) }];
  let lastActualIdx = 0;
  let lastActualRem = wl.totalExpectedMin;
  days.forEach((d, i) => {
    if (d.actualRem !== null && d.actualRem !== undefined) {
      actualCoords.push({ x: xPoint(i + 1), y: yOf(d.actualRem), d, i });
      lastActualIdx = i + 1;
      lastActualRem = d.actualRem;
    }
  });

  // Projected remaining line (from today -> Sunday)
  const projCoords = [{ x: xPoint(lastActualIdx), y: yOf(lastActualRem) }];
  days.forEach((d, i) => {
    if (i + 1 > lastActualIdx && d.projectedRem !== null && d.projectedRem !== undefined) {
      projCoords.push({ x: xPoint(i + 1), y: yOf(d.projectedRem), d, i });
    }
  });

  const actualPoly = actualCoords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const actualArea = actualCoords.length >= 2
    ? `${actualCoords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} ${actualPoly} ${actualCoords[actualCoords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)}`
    : '';
  const projPoly = projCoords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  const yTicks = [0, 0.5, 1];
  const barW = Math.min(28, slotW * 0.42);

  return `
    <svg viewBox="0 0 ${W} ${H}" aria-label="Wochen-Restaufwand Burn-Down Graph">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--learn)" stop-opacity="0.24" />
          <stop offset="100%" stop-color="var(--learn)" stop-opacity="0.01" />
        </linearGradient>
      </defs>

      ${yTicks.map((t) => {
        const hrs = Math.round(maxH * t * 10) / 10;
        const y = yOf(hrs * 60);
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" />
          <text x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" font-family="var(--mono)" fill="var(--text-soft)">${hrs}h</text>
        `;
      }).join('')}

      <!-- Subtle Daily Bars (Done Soll vs Planned Open) -->
      ${days.map((d, i) => {
        const cx = xDayCenter(i);
        const x = cx - barW / 2;
        const yBase = padT + plotH;
        const hDone = (d.doneMin / yMaxMin) * plotH;
        const hPlan = ((d.scheduledOpenMin + d.ankiRemMin) / yMaxMin) * plotH;
        const remAfter = d.actualRem !== null ? d.actualRem : d.projectedRem;
        const realPart = (d.isPast || d.isToday) && d.realLoggedDayMin > 0 ? ` (real ${fmtMin(d.realLoggedDayMin)})` : '';
        const tip = `${d.wd} (${fmtDateShort(d.d)}) · Abgehakt (Soll): ${fmtMin(d.doneMin)}${realPart} · Offen: ${fmtMin(d.scheduledOpenMin)}${d.ankiRemMin > 0 ? ` (+${d.ankiRemMin}m Anki)` : ''} · Restberg: ~${fmtMin(remAfter || 0)}`;
        return `
          <g class="bar-hit" data-tip="${escapeHtml(tip)}" style="cursor:pointer;">
            <rect x="${(cx - slotW / 2).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH}" fill="${d.isToday ? 'rgba(96, 165, 250, 0.05)' : 'transparent'}" />
            ${hDone > 0 ? `<rect x="${x.toFixed(1)}" y="${(yBase - hDone).toFixed(1)}" width="${barW.toFixed(1)}" height="${hDone.toFixed(1)}" rx="3" fill="var(--kit)" opacity="0.48" />` : ''}
            ${hPlan > 0 ? `<rect x="${x.toFixed(1)}" y="${(yBase - hDone - hPlan).toFixed(1)}" width="${barW.toFixed(1)}" height="${hPlan.toFixed(1)}" rx="3" fill="var(--learn)" opacity="0.24" stroke="var(--learn)" stroke-width="0.9" stroke-dasharray="2 2" />` : ''}
            <text x="${cx.toFixed(1)}" y="${H - (compact ? 9 : 12)}" text-anchor="middle" font-size="10" font-weight="${d.isToday ? '700' : '500'}" font-family="var(--mono)" fill="${d.isToday ? 'var(--learn)' : 'var(--text-soft)'}">${d.wd}${d.isToday ? '•' : ''}</text>
          </g>
        `;
      }).join('')}

      <!-- Ideal Pace Reference Line -->
      <polyline fill="none" stroke="var(--text-soft)" stroke-width="1.3" stroke-dasharray="4 4" opacity="0.55" points="${idealPts}" />

      <!-- Actual Burn-Down Area & Curve -->
      ${actualArea ? `<polygon fill="url(#${gradId})" points="${actualArea}" pointer-events="none" />` : ''}
      ${actualCoords.length >= 2 ? `<polyline fill="none" stroke="var(--learn)" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" points="${actualPoly}" pointer-events="none" />` : ''}

      <!-- Projected Remaining Line -->
      ${projCoords.length >= 2 ? `<polyline fill="none" stroke="var(--purple)" stroke-width="2.1" stroke-dasharray="5 4" stroke-linejoin="round" stroke-linecap="round" points="${projPoly}" pointer-events="none" />` : ''}

      <!-- Burn-down Dots -->
      ${actualCoords.map((p, idx) => `
        <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${idx === actualCoords.length - 1 ? '4.5' : '3'}" fill="var(--learn)" stroke="var(--bg-elev)" stroke-width="1.4" pointer-events="none" />
      `).join('')}
      ${projCoords.slice(1).map((p) => `
        <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.8" fill="var(--purple)" stroke="var(--bg-elev)" stroke-width="1.2" pointer-events="none" />
      `).join('')}
    </svg>
  `;
}

export function renderEstimateAccuracySVG(groups = []) {
  if (!Array.isArray(groups) || !groups.length) return '';
  const rowH = 40;
  const padL = 152, padR = 54, padT = 14, padB = 22;
  const W = 560;
  const H = padT + groups.length * rowH + padB;
  const plotW = W - padL - padR;
  const maxMin = Math.max(60, ...groups.map((g) => Math.max(g.estMin, g.avgActualMin, g.p75ActualMin || 0))) * 1.1;
  const xOf = (m) => padL + (Math.max(0, m) / maxMin) * plotW;

  const ticks = [0, 0.5, 1];

  return `
    <svg viewBox="0 0 ${W} ${H}" aria-label="Schätzung vs. Echte Dauer">
      ${ticks.map((t) => {
        const mins = Math.round((maxMin * t) / 15) * 15;
        const x = xOf(mins);
        return `
          <line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${H - padB}" stroke="var(--border)" stroke-dasharray="3 3" />
          <text x="${x.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="9.5" font-family="var(--mono)" fill="var(--text-soft)">${mins}m</text>
        `;
      }).join('')}

      ${groups.map((g, i) => {
        const yTop = padT + i * rowH + 5;
        const barH = 11;
        const wEst = Math.max(3, xOf(g.estMin) - padL);
        const wAct = Math.max(3, xOf(g.avgActualMin) - padL);
        const xP75 = g.p75ActualMin > 0 ? xOf(g.p75ActualMin) : null;
        const actColor = Math.abs(g.biasPct) <= 15
          ? 'var(--kit)'
          : g.biasMin > 0
            ? (g.biasPct >= 30 ? 'var(--danger)' : 'var(--prod)')
            : 'var(--learn)';
        const deltaTxt = `${g.biasMin >= 0 ? '+' : ''}${g.biasMin}m`;
        const shortLbl = g.label.length > 22 ? `${g.label.slice(0, 21)}…` : g.label;
        const tip = `${g.label} (${g.count}x) · Geschätzt: ${g.estMin}m · Echt Ø: ${g.avgActualMin}m (${g.biasPct >= 0 ? '+' : ''}${g.biasPct} %) · P75: ${g.p75ActualMin}m`;

        return `
          <g class="bar-hit" data-tip="${escapeHtml(tip)}" style="cursor:pointer;">
            <rect x="0" y="${yTop - 3}" width="${W}" height="${rowH - 2}" fill="transparent" />
            <text x="${padL - 8}" y="${yTop + 14}" text-anchor="end" font-size="10.5" font-weight="580" fill="var(--text)">${escapeHtml(shortLbl)}</text>
            <!-- Estimated bar (top, muted outline) -->
            <rect x="${padL}" y="${yTop}" width="${wEst.toFixed(1)}" height="${barH}" rx="3" fill="var(--bg-soft)" stroke="var(--text-soft)" stroke-width="1.1" />
            <!-- Actual avg bar (bottom, semantic color) -->
            <rect x="${padL}" y="${yTop + barH + 3}" width="${wAct.toFixed(1)}" height="${barH}" rx="3" fill="${actColor}" opacity="0.92" />
            <!-- P75 upper-end marker -->
            ${xP75 !== null && g.count >= 2 ? `<circle cx="${xP75.toFixed(1)}" cy="${(yTop + barH + 3 + barH / 2).toFixed(1)}" r="3.4" fill="var(--purple)" stroke="var(--bg-elev)" stroke-width="1.1" />` : ''}
            <!-- Delta label -->
            <text x="${W - 4}" y="${yTop + 16}" text-anchor="end" font-size="10" font-weight="650" font-family="var(--mono)" fill="${actColor}">${deltaTxt}</text>
          </g>
        `;
      }).join('')}
    </svg>
  `;
}

export function renderSubjectSpectrumSVG(rows = [], totalMin = 0) {
  if (!Array.isArray(rows) || !rows.length || totalMin <= 0) return '';
  const palette = ['var(--learn)', 'var(--anki)', 'var(--kit)', 'var(--purple)', 'var(--prod)', 'var(--gold)'];
  const W = 560, H = 16;
  let cursor = 0;
  const active = rows.filter((r) => r.investMin > 0);
  return `
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:14px;display:block;border-radius:999px;overflow:hidden;" aria-label="Fach-Verteilung">
      ${active.map((r, i) => {
        const w = (r.investMin / totalMin) * W;
        const x = cursor;
        cursor += w;
        const pct = Math.round((r.investMin / totalMin) * 100);
        return `<rect class="bar-hit" data-tip="${escapeHtml(r.subject)}: ${fmtMin(r.investMin)} (${pct} %)" x="${x.toFixed(1)}" y="0" width="${Math.max(2, w - 1).toFixed(1)}" height="${H}" fill="${palette[i % palette.length]}" style="cursor:pointer;" />`;
      }).join('')}
    </svg>
  `;
}
