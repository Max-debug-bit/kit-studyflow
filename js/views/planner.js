// Tab 3: "KI-Planer" – Gemini Pro Zentrale (priorisiert, oben) + Tages-Rating (1–10) + Plan-Vergleich im Wochenplan
// + Direkter API-Notfall-Chat (eingeklappt ganz unten)

import { store, toDateStr, toTimeStr, addDays, getMondayOfWeek, fmtDateShort, fmtMin, escapeHtml as esc } from '../store.js';
import {
  sendPlannerMessage,
  runPlanAudit,
  runWeeklyReview,
  runDailyRating,
  applyProposalToWeek,
  buildGeminiProBridgePrompt,
  buildAuditBridgePrompt,
  buildWeeklyReviewBridgePrompt,
  buildDailyRatingBridgePrompt,
  extractProposalFromReply,
  extractDailyRatingFromReply,
  stripJsonBlock,
  setPendingPlanComparison,
  getPendingPlanComparison
} from '../gemini.js';
import { getAnkiLoadSummary } from '../anki.js';
import { reconcileBacklogStatus } from '../checklist.js';
import { getActiveWeekOffset } from './week.js';
import { icon } from '../icons.js';

let isSending = false;
let pendingAutoAudit = false;
let pendingAutoReview = false;
let pendingBridgeProposal = null;
let pendingBridgeNotes = '';
let pendingBridgeRating = null;

export function queuePlanAudit() {
  pendingAutoAudit = true;
}

export function queueWeeklyReview() {
  pendingAutoReview = true;
}

function renderDailyRatingCardHtml(rating, { subtitle = '', onCloseId = '' } = {}) {
  if (!rating) return '';
  const score = Number(rating.score) || 0;
  const tone = score >= 8 ? 'kit' : score >= 6.5 ? 'learn' : score >= 5 ? 'gold' : 'danger';
  const scoreStr = score.toFixed(1).replace('.', ',');
  return `
    <div class="rating-card tone-${tone}">
      <div class="row-between" style="gap:10px;align-items:flex-start;">
        <div class="row" style="gap:12px;align-items:center;">
          <div class="rating-score-badge tone-${tone} mono">${scoreStr}<span>/10</span></div>
          <div>
            <div style="font-weight:660;font-size:0.96rem;">${esc(rating.verdict)}</div>
            ${rating.comparisonSummary ? `<div class="xs muted" style="margin-top:2px;">${esc(rating.comparisonSummary)}</div>` : ''}
            ${subtitle ? `<div class="xs soft" style="margin-top:2px;">${esc(subtitle)}</div>` : ''}
          </div>
        </div>
        ${onCloseId ? `<button type="button" class="btn btn-xs btn-ghost" id="${onCloseId}" title="Schließen">${icon('x', 13)}</button>` : ''}
      </div>
      ${(rating.strengths?.length || rating.gaps?.length) ? `
        <div class="grid-2" style="margin-top:10px;gap:10px;">
          ${rating.strengths?.length ? `
            <div class="rating-col">
              <div class="xs" style="font-weight:620;color:var(--kit);margin-bottom:4px;">Stark heute</div>
              <ul class="rating-list">
                ${rating.strengths.map((s) => `<li>${esc(s)}</li>`).join('')}
              </ul>
            </div>
          ` : ''}
          ${rating.gaps?.length ? `
            <div class="rating-col">
              <div class="xs" style="font-weight:620;color:var(--gold);margin-bottom:4px;">Lücken &amp; Risiken</div>
              <ul class="rating-list">
                ${rating.gaps.map((g) => `<li>${esc(g)}</li>`).join('')}
              </ul>
            </div>
          ` : ''}
        </div>
      ` : ''}
      ${rating.nextStep ? `
        <div class="rating-next">
          <span class="xs" style="font-weight:620;">Nächster Hebel:</span>
          <span class="small">${esc(rating.nextStep)}</span>
        </div>
      ` : ''}
      ${rating.rawDisplayText && (!rating.strengths?.length && !rating.gaps?.length) ? `
        <div class="small muted" style="margin-top:8px;white-space:pre-wrap;">${esc(rating.rawDisplayText)}</div>
      ` : ''}
    </div>
  `;
}

function renderProposalCardHtml(proposal, { actionHtml = '' } = {}) {
  if (!proposal) return '';
  const notices = [];
  if (proposal.filteredAnkiCount > 0) {
    notices.push(`${proposal.filteredAnkiCount} doppelte${proposal.filteredAnkiCount === 1 ? 'r Anki-Review-Punkt' : ' Anki-Review-Punkte'} automatisch ausgefiltert`);
  }
  if (proposal.rejectedDateCount > 0) {
    notices.push(`${proposal.rejectedDateCount} ungültige${proposal.rejectedDateCount === 1 ? 's Datum' : ' Daten'} verworfen`);
  }
  return `
    <div class="proposal-card">
      <div class="row-between" style="margin-bottom:8px;gap:8px;flex-wrap:wrap;">
        <strong class="small">${esc(proposal.summary)}</strong>
        <div class="row" style="gap:6px;flex-wrap:wrap;">${actionHtml}</div>
      </div>
      ${proposal.replaceDates?.length ? `<div class="xs muted" style="margin-bottom:6px;">Optimiert offene Punkte an: <strong>${proposal.replaceDates.map(fmtDateShort).join(', ')}</strong></div>` : ''}
      ${notices.length ? `<div class="xs" style="color:var(--gold);margin-bottom:6px;">${esc(notices.join(' · '))}</div>` : ''}
      ${(proposal.items || []).length ? `
        <div class="entry-list">
          ${proposal.items.map((it) => `
            <div class="entry-row" style="padding:6px 9px;">
              <span class="small"><strong class="mono">${fmtDateShort(it.d)}${it.timeLabel ? ` · ${esc(it.timeLabel)}` : ''}</strong> — ${esc(it.title)}</span>
              <div class="row" style="gap:4px;">
                ${it.estMin ? `<span class="xs soft mono">~${it.estMin}m</span>` : ''}
                ${it.backlogId ? '<span class="pill">Rückstand</span>' : ''}
                <span class="pill ${it.kind === 'a' ? 'anki' : it.kind === 'p' ? 'prod' : 'learn'}">${it.kind === 'a' ? 'Anki' : it.kind === 'p' ? 'Orga' : 'Lernen'}</span>
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}
      ${proposal.suggestedRhythm ? `<div class="xs muted" style="margin-top:8px;"><strong>Rhythmus-Vorschlag:</strong> ${esc(proposal.suggestedRhythm)}</div>` : ''}
      ${(proposal.newCatalogItems || []).length ? `<div class="xs muted" style="margin-top:8px;">+ Neue Katalog-Bausteine: ${proposal.newCatalogItems.map((c) => `${esc(c.title)} (~${c.defaultMin}m)`).join(' · ')}</div>` : ''}
      ${(proposal.reminders || []).length ? `<div class="xs muted" style="margin-top:8px;">Vormerken: ${proposal.reminders.map(esc).join(' · ')}</div>` : ''}
    </div>
  `;
}

export function renderPlannerView(root, { toast, navigate }) {
  const weekOffset = getActiveWeekOffset();
  const todayStr = toDateStr();
  reconcileBacklogStatus({ todayStr });
  const monday = addDays(getMondayOfWeek(todayStr), weekOffset * 7);
  const sunday = addDays(monday, 6);
  const anki = getAnkiLoadSummary();
  const minAnki = Math.max(10, Number(store.state.anki.minDailyAnkiMin) || 30);
  const openBacklog = (store.state.backlog || []).filter((b) => b.status === 'open' || b.status === 'overdue').length;
  const videoMods = Object.values(store.state.modules).filter((m) => m.attendance === 'video').length;
  const calCatalog = store.getCalibratedTaskCatalog();
  const calCount = calCatalog.filter((c) => c.calibrated).length;
  const energyMode = store.state.ai.energyMode || 'normal';
  const chat = store.state.ai.chat || [];
  const hasKey = Boolean(store.state.ai.apiKey && store.state.ai.apiKey.trim().length > 10);
  const apiOpen = Boolean(store.state.ui?.plannerApiOpen);
  const activeDiff = getPendingPlanComparison();

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">KI-Planer · Gemini Pro</h1>
        <div class="small muted">Woche ${fmtDateShort(monday)}–${fmtDateShort(sunday)} · Stand ${toTimeStr()} · Pro-Zentrale priorisiert</div>
      </div>
      <div class="row" style="gap:6px;flex-wrap:wrap;">
        <div class="segmented" title="Energie-Modus für die KI-Planung & Bewertung">
          <button data-energy="reset" class="${energyMode === 'reset' ? 'active' : ''}">Reset</button>
          <button data-energy="normal" class="${energyMode === 'normal' ? 'active' : ''}">Normal</button>
          <button data-energy="fokus" class="${energyMode === 'fokus' ? 'active' : ''}">Fokus</button>
        </div>
        ${activeDiff ? `<button class="btn btn-sm btn-primary" id="btn-goto-active-diff">${icon('calendar', 14)} Vergleich im Wochenplan →</button>` : ''}
        <button class="btn btn-sm" id="btn-open-ai-settings" title="KI-Einstellungen">${icon('settings', 14)}</button>
      </div>
    </div>

    <div class="stack">
      <!-- Kontext-Pills -->
      <div class="card" style="padding:10px 14px;">
        <div class="row" style="gap:7px;">
          <span class="pill ${store.state.icsRaw ? 'kit' : 'prod'}">${store.state.icsRaw ? 'Stundenplan aktiv' : 'Kein .ics geladen'}</span>
          <span class="pill purple">${videoMods} ${videoMods === 1 ? 'Video-Modul' : 'Video-Module'}</span>
          <span class="pill anki">Anki heute: ${anki.totalNew}B · ${anki.totalLearn}R · ${anki.totalReview}G (~${anki.estMinutes}m · Puffer ${minAnki}m/Tag)</span>
          <span class="pill">Katalog: ${calCatalog.length} Bausteine${calCount > 0 ? ` (${calCount} kalibriert)` : ''}</span>
          <span class="pill ${openBacklog > 0 ? 'prod' : ''}">${openBacklog} im Rückstand</span>
          <span class="pill">Mindestziel ${fmtMin(store.state.goal)}</span>
        </div>
      </div>

      <!-- 1. PRIORITÄT OBEN: Gemini Pro Zentrale (immer offen!) -->
      <section class="card" id="gemini-pro-hub">
        <div class="card-header" style="margin-bottom:8px;">
          <div>
            <h2 class="card-title">${icon('spark', 16)} Gemini Pro Zentrale</h2>
            <div class="xs muted" style="margin-top:2px;">1. Prompt mit allen echten Daten kopieren → 2. In Gemini Pro abschicken → 3. Antwort unten einfügen (Plan-Vergleich im Wochenplan oder 1–10 Tages-Rating).</div>
          </div>
          <span class="pill purple">Priorisiert</span>
        </div>

        <div class="stack">
          <div class="pro-action-grid">
            <button type="button" class="btn btn-primary" id="btn-bridge-audit" title="Prüft deinen aktuellen Wochenplan und liefert Optimierungen für den visuellen Vergleich im Wochenplan">
              ${icon('check', 14)} Wochenplan optimieren
            </button>
            <button type="button" class="btn btn-primary" id="btn-bridge-rate" title="Packt alle heutigen & historischen Daten in ein ehrliches 1–10 Tages-Rating-Skript">
              ${icon('star', 14)} Heute bewerten (1–10)
            </button>
            <button type="button" class="btn" id="btn-bridge-copy" title="Lässt Gemini Pro einen kompletten Wochenplan vorschlagen">
              ${icon('copy', 14)} Plan neu vorschlagen
            </button>
            <button type="button" class="btn" id="btn-bridge-review" title="Wertet deine letzten 7 Tage aus und verfeinert deinen Rhythmus">
              ${icon('activity', 14)} Wochenrückblick
            </button>
          </div>

          <input type="text" id="bridge-wish" class="input" placeholder="Optionaler Zusatz-Hinweis für den Prompt (z. B. ‚Do ab 17 Uhr Sport‘ oder ‚Heute war ich etwas erkältet‘)..." />

          <div class="field">
            <label>Antwort aus Gemini Pro hier einfügen</label>
            <textarea id="bridge-paste" class="input mono" style="min-height:110px;" placeholder="Füge hier die komplette Antwort aus Gemini Pro ein (Plan-Optimierung, 1–10 Tages-Rating oder Wochenrückblick)..."></textarea>
          </div>

          <div class="row-between" style="gap:8px;flex-wrap:wrap;">
            <span class="xs soft">Erkennt automatisch: Wochenplan-Diff (→ Wochenplan-Vergleich) oder 1–10 Tages-Rating.</span>
            <div class="row" style="gap:6px;">
              <button type="button" class="btn btn-sm" id="btn-bridge-clear">Feld leeren</button>
              <button type="button" class="btn btn-primary btn-sm" id="btn-bridge-preview">${icon('spark', 13)} Antwort auswerten</button>
            </div>
          </div>

          <div id="bridge-rating-out">${pendingBridgeRating ? renderDailyRatingCardHtml(pendingBridgeRating, { subtitle: 'Gemini Pro · Tages-Rating', onCloseId: 'btn-close-bridge-rating' }) : ''}</div>

          <div id="bridge-preview">${pendingBridgeProposal ? renderProposalCardHtml(pendingBridgeProposal, {
            actionHtml: `
              <button class="btn btn-xs" id="btn-bridge-cancel">Verwerfen</button>
              ${(pendingBridgeProposal.items?.length || pendingBridgeProposal.replaceDates?.length) ? `<button class="btn btn-xs btn-primary" id="btn-bridge-compare">${icon('calendar', 12)} Im Wochenplan vergleichen →</button>` : ''}
              <button class="btn btn-xs" id="btn-bridge-confirm">${icon('check', 12)} Direkt übernehmen</button>
            `
          }) : ''}</div>
        </div>
      </section>

      <!-- 2. Flexible Rhythmus-Orientierung -->
      <section class="card" style="padding:11px 14px;">
        <details>
          <summary class="small" style="cursor:pointer;font-weight:600;display:flex;align-items:center;justify-content:space-between;">
            <span>${icon('sliders', 14)} Weiche Rhythmus-Orientierung (flexibel, im Wochenrückblick anpassbar)</span>
            <span class="xs soft">${store.state.ai.rhythmNotes ? 'Aktiv' : 'Leer'}</span>
          </summary>
          <div class="stack" style="margin-top:10px;">
            <textarea id="rhythm-notes-inp" class="input" style="min-height:60px;" placeholder="Keine starre Schablone – z. B. ‚Do-Lücke funktioniert gut für HM-Video, Fr abends lieber frei lassen‘">${esc(store.state.ai.rhythmNotes || '')}</textarea>
            <div class="row" style="justify-content:flex-end;">
              <button class="btn btn-primary btn-xs" id="btn-save-rhythm">Speichern</button>
            </div>
          </div>
        </details>
      </section>

      <!-- 3. GANZ UNTEN & EINKLAPPBAR: Notfall API-Chat & API-Tools -->
      <section class="card ${apiOpen ? '' : 'collapsed'}" id="planner-api-card">
        <button type="button" class="collapsible-header" id="btn-toggle-api-chat">
          <h2 class="card-title">
            ${icon('send', 15)} Notfall: Direkter API-Chat &amp; API-Tools
            <span class="pill">${hasKey ? esc(store.state.ai.model || 'gemini-2.5-flash') : 'Kein API-Key'}</span>
            ${chat.length > 0 ? `<span class="xs soft mono">${chat.length} Nachr.</span>` : ''}
          </h2>
          <span class="chevron">${icon('chevron', 16)}</span>
        </button>
        <div class="collapsible-body">
          ${!hasKey ? `
            <div class="banner warn" style="margin-bottom:10px;">
              <span><strong>Kein Gemini API-Key hinterlegt.</strong> Im Alltag reicht oben die Gemini Pro Zentrale – für Notfall-API kannst du deinen Key eintragen.</span>
              <button class="btn btn-xs btn-primary" id="btn-goto-key">Key eintragen</button>
            </div>
          ` : ''}

          <div class="row-between" style="margin-bottom:10px;gap:6px;flex-wrap:wrap;">
            <div class="row" style="gap:6px;flex-wrap:wrap;">
              <button class="btn btn-xs btn-primary" id="btn-run-rate" ${isSending ? 'disabled' : ''}>${icon('star', 12)} Heute bewerten (1–10)</button>
              <button class="btn btn-xs" id="btn-run-audit" ${isSending ? 'disabled' : ''}>${icon('check', 12)} Plan prüfen</button>
              <button class="btn btn-xs" id="btn-run-review" ${isSending ? 'disabled' : ''}>${icon('activity', 12)} Rückblick</button>
            </div>
            <button class="btn btn-xs btn-ghost" id="btn-clear-chat">Chat leeren</button>
          </div>

          <div class="chat-shell" style="padding:0;border:none;background:transparent;">
            <div class="chip-row">
              <button class="chip" data-quick="Erstelle mir eine realistische Uni-Plan Checkliste für diese Woche (offene Vorlesungen/Videos, Nacharbeit, HAs, Rückstand) und reserviere das tägliche Anki-Zeitbudget im Hintergrund.">Wochen-Checkliste</button>
              <button class="chip" data-quick="Plane mir den heutigen Tag realistisch um – berücksichtige meine heutigen fälligen Ankis im Zeitbudget und die wichtigsten Punkte.">Heute umplanen</button>
              <button class="chip" data-quick="Ich habe noch Vorlesungs-Videos und Anki-Erstellung für MKL/WK/FT/TM offen. Verteil das sinnvoll auf die Woche.">Rückstand verteilen</button>
            </div>

            <div class="chat-messages" id="chat-messages">
              ${chat.length === 0 ? `<div class="msg assistant"><div class="msg-text">Notfall-API bereit (${esc(store.state.ai.model || 'gemini-2.5-flash')}). Nutze die Buttons oben für 1-Klick Tages-Rating (1–10), Plan-Prüfung oder schreib direkt eine Nachricht.</div></div>` : chat.map((m, idx) => `
                <div class="msg ${m.role === 'user' ? 'user' : 'assistant'}">
                  ${m.rating ? renderDailyRatingCardHtml(m.rating, { subtitle: m.modelUsed ? `API · ${m.modelUsed}` : 'API · Tages-Rating' }) : ''}
                  ${(!m.rating || (m.text && m.text.length > 40)) ? `<div class="msg-text" ${m.rating ? 'style="margin-top:8px;"' : ''}>${esc(m.text)}</div>` : ''}
                  ${m.fallbackBridgeType ? `<div class="row" style="margin-top:8px;"><button class="btn btn-xs btn-primary" data-err-bridge="${idx}">${icon('copy', 12)} Prompt für Gemini Pro kopieren</button></div>` : ''}
                  ${m.modelUsed && !m.rating ? `<div class="xs soft" style="margin-top:6px;">${esc(m.modelUsed)}${m.usedFallback ? ' (Auto-Fallback)' : ''}</div>` : ''}
                  ${m.suggestedRhythm ? `<div class="proposal-card"><div class="row-between" style="margin-bottom:6px;"><strong class="xs mono">VORSCHLAG: RHYTHMUS-ORIENTIERUNG</strong>${m.rhythmApplied ? '<span class="pill kit">Übernommen</span>' : `<button class="btn btn-xs btn-primary" data-apply-rhythm="${idx}">${icon('check', 12)} Übernehmen</button>`}</div><div class="small muted">${esc(m.suggestedRhythm)}</div></div>` : ''}
                  ${m.proposal ? renderProposalCardHtml(m.proposal, {
                    actionHtml: m.applied
                      ? '<span class="pill kit">Übernommen</span>'
                      : `<button class="btn btn-xs btn-primary" data-compare-prop="${idx}">${icon('calendar', 12)} Im Wochenplan vergleichen →</button><button class="btn btn-xs" data-apply-prop="${idx}">${icon('check', 12)} Direkt übernehmen</button>`
                  }) : ''}
                </div>
              `).join('')}
              ${isSending ? '<div class="msg assistant muted"><div class="msg-text">Gemini API arbeitet...</div></div>' : ''}
            </div>

            <form id="chat-form" class="row" style="align-items:flex-end;">
              <textarea id="chat-input" class="input" rows="2" style="flex:1;min-height:46px;" placeholder="Notfall-Nachricht an die Gemini API..." ${isSending ? 'disabled' : ''}></textarea>
              <button type="submit" class="btn btn-primary" style="height:46px;" ${isSending ? 'disabled' : ''}>${icon('send', 14)} Senden</button>
            </form>
          </div>
        </div>
      </section>
    </div>
  `;

  const msgsEl = root.querySelector('#chat-messages');
  if (msgsEl && apiOpen) msgsEl.scrollTop = msgsEl.scrollHeight;

  // Collapsible API Card toggle
  root.querySelector('#btn-toggle-api-chat')?.addEventListener('click', () => {
    const card = root.querySelector('#planner-api-card');
    if (!card) return;
    const isNowOpen = card.classList.contains('collapsed');
    card.classList.toggle('collapsed', !isNowOpen);
    store.state.ui.plannerApiOpen = isNowOpen;
    store.save({ skipSync: true, silent: true });
    if (isNowOpen && msgsEl) msgsEl.scrollTop = msgsEl.scrollHeight;
  });

  root.querySelector('#btn-goto-active-diff')?.addEventListener('click', () => navigate('week'));

  // ---------- Gemini Pro Zentrale (4 Prompt Copy Buttons + Smart Paste Analyzer) ----------
  const getWishText = () => (root.querySelector('#bridge-wish')?.value || '').trim();

  root.querySelector('#btn-bridge-audit')?.addEventListener('click', async () => {
    const wish = getWishText();
    const base = buildAuditBridgePrompt(weekOffset);
    const full = wish ? `${base}\nZusatz-Wunsch: ${wish}` : base;
    try {
      await navigator.clipboard.writeText(full);
      toast('Optimierungs-Prompt kopiert! Antwort danach einfügen → Vergleich im Wochenplan.', 'ok');
    } catch { toast('Kopieren fehlgeschlagen.', 'err'); }
  });

  root.querySelector('#btn-bridge-rate')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(buildDailyRatingBridgePrompt(getWishText()));
      toast('Tages-Rating-Prompt (1–10) mit allen Daten kopiert! Jetzt in Gemini Pro einfügen.', 'ok');
    } catch { toast('Kopieren fehlgeschlagen.', 'err'); }
  });

  root.querySelector('#btn-bridge-copy')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(buildGeminiProBridgePrompt(getWishText(), weekOffset));
      toast('Wochenplan-Prompt kopiert. Jetzt in Gemini Pro einfügen.', 'ok');
    } catch { toast('Kopieren fehlgeschlagen.', 'err'); }
  });

  root.querySelector('#btn-bridge-review')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(buildWeeklyReviewBridgePrompt(weekOffset));
      toast('Wochenrückblick-Prompt kopiert!', 'ok');
    } catch { toast('Kopieren fehlgeschlagen.', 'err'); }
  });

  root.querySelector('#btn-bridge-clear')?.addEventListener('click', () => {
    const pasteEl = root.querySelector('#bridge-paste');
    if (pasteEl) pasteEl.value = '';
    pendingBridgeProposal = null;
    pendingBridgeNotes = '';
    pendingBridgeRating = null;
    const prevEl = root.querySelector('#bridge-preview');
    const rateEl = root.querySelector('#bridge-rating-out');
    if (prevEl) prevEl.innerHTML = '';
    if (rateEl) rateEl.innerHTML = '';
  });

  const bindBridgeOutputButtons = () => {
    root.querySelector('#btn-close-bridge-rating')?.addEventListener('click', () => {
      pendingBridgeRating = null;
      const rateEl = root.querySelector('#bridge-rating-out');
      if (rateEl) rateEl.innerHTML = '';
    });

    const previewRoot = root.querySelector('#bridge-preview');
    if (!previewRoot) return;
    previewRoot.querySelector('#btn-bridge-cancel')?.addEventListener('click', () => {
      pendingBridgeProposal = null;
      pendingBridgeNotes = '';
      previewRoot.innerHTML = '';
    });
    previewRoot.querySelector('#btn-bridge-compare')?.addEventListener('click', () => {
      if (!pendingBridgeProposal) return;
      setPendingPlanComparison(pendingBridgeProposal, { source: 'Gemini Pro', notes: pendingBridgeNotes });
      pendingBridgeProposal = null;
      pendingBridgeNotes = '';
      toast('Vergleich im Wochenplan geöffnet — prüfe & übernimm die Änderungen!', 'ok');
      navigate('week');
    });
    previewRoot.querySelector('#btn-bridge-confirm')?.addEventListener('click', () => {
      if (!pendingBridgeProposal) return;
      const prop = pendingBridgeProposal;
      pendingBridgeProposal = null;
      pendingBridgeNotes = '';
      const res = applyProposalToWeek(prop);
      const pasteEl = root.querySelector('#bridge-paste');
      if (pasteEl) pasteEl.value = '';
      previewRoot.innerHTML = '';
      const parts = [];
      if (res.addedItems) parts.push(`${res.addedItems} Punkte`);
      if (res.addedReminders) parts.push(`${res.addedReminders} Vormerkungen`);
      if (res.addedCatalog) parts.push(`${res.addedCatalog} neue Katalog-Bausteine`);
      if (res.appliedRhythm) parts.push('Rhythmus-Orientierung');
      if (prop.filteredAnkiCount > 0) parts.push(`${prop.filteredAnkiCount} doppelte Anki-Reviews ignoriert`);
      toast(`Übernommen: ${parts.join(', ') || 'Aktualisiert'}.`, 'ok', { undo: true });
    });
  };
  bindBridgeOutputButtons();

  root.querySelector('#btn-bridge-preview')?.addEventListener('click', () => {
    const raw = (root.querySelector('#bridge-paste')?.value || '').trim();
    if (!raw) {
      toast('Bitte zuerst die Antwort aus Gemini Pro einfügen.', 'err');
      return;
    }

    const rating = extractDailyRatingFromReply(raw);
    const proposal = extractProposalFromReply(raw);
    const rateEl = root.querySelector('#bridge-rating-out');
    const prevEl = root.querySelector('#bridge-preview');

    if (rating) {
      pendingBridgeRating = rating;
      if (rateEl) rateEl.innerHTML = renderDailyRatingCardHtml(rating, { subtitle: 'Gemini Pro · Tages-Rating', onCloseId: 'btn-close-bridge-rating' });
    } else {
      pendingBridgeRating = null;
      if (rateEl) rateEl.innerHTML = '';
    }

    if (proposal) {
      pendingBridgeProposal = proposal;
      pendingBridgeNotes = stripJsonBlock(raw).slice(0, 420);
      if (prevEl) {
        prevEl.innerHTML = renderProposalCardHtml(proposal, {
          actionHtml: `
            <button class="btn btn-xs" id="btn-bridge-cancel">Verwerfen</button>
            ${(proposal.items?.length || proposal.replaceDates?.length) ? `<button class="btn btn-xs btn-primary" id="btn-bridge-compare">${icon('calendar', 12)} Im Wochenplan vergleichen →</button>` : ''}
            <button class="btn btn-xs" id="btn-bridge-confirm">${icon('check', 12)} Direkt übernehmen</button>
          `
        });
      }
    } else {
      pendingBridgeProposal = null;
      pendingBridgeNotes = '';
      if (prevEl) prevEl.innerHTML = '';
    }

    bindBridgeOutputButtons();

    if (!rating && !proposal) {
      toast('Kein Plan, Tages-Rating (1–10) oder Rückblick erkannt.', 'err');
    } else if (rating && !proposal) {
      toast(`Tages-Rating erkannt: ${rating.score.toFixed(1).replace('.', ',')} / 10`, 'ok');
    } else if (proposal && (proposal.items?.length || proposal.replaceDates?.length)) {
      toast('Plan erkannt — klicke auf „Im Wochenplan vergleichen →“!', 'ok');
    } else {
      toast('Vorschlag erkannt.', 'ok');
    }
  });

  // ---------- Energy Mode, Rhythm Notes & Settings ----------
  root.querySelectorAll('[data-energy]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.state.ai.energyMode = btn.getAttribute('data-energy');
      store.state.aiPrefsUpdatedAt = Date.now();
      store.save();
    });
  });

  root.querySelector('#btn-save-rhythm')?.addEventListener('click', () => {
    store.state.ai.rhythmNotes = root.querySelector('#rhythm-notes-inp')?.value.trim() || '';
    store.state.aiPrefsUpdatedAt = Date.now();
    store.save();
    toast('Rhythmus-Orientierung gespeichert.', 'ok');
  });

  root.querySelector('#btn-open-ai-settings')?.addEventListener('click', () => navigate('more', { subtab: 'settings' }));
  root.querySelector('#btn-goto-key')?.addEventListener('click', () => navigate('more', { subtab: 'settings' }));

  // ---------- Emergency Direct API Chat & API Tools ----------
  const openApiSection = () => {
    if (!store.state.ui.plannerApiOpen) {
      store.state.ui.plannerApiOpen = true;
      store.save({ skipSync: true, silent: true });
    }
  };

  const triggerSend = async (text) => {
    const clean = (text || '').trim();
    if (!clean || isSending) return;
    openApiSection();
    store.state.ai.chat.push({ role: 'user', text: clean, ts: Date.now() });
    store.save({ skipSync: true, silent: true });
    isSending = true;
    renderPlannerView(root, { toast, navigate });

    try {
      const res = await sendPlannerMessage(clean, weekOffset);
      store.state.ai.chat.push({
        role: 'assistant',
        text: res.displayText,
        proposal: res.proposal,
        applied: false,
        modelUsed: res.modelUsed,
        usedFallback: res.usedFallback,
        ts: Date.now()
      });
      if (store.state.ai.chat.length > 30) store.state.ai.chat = store.state.ai.chat.slice(-30);
      store.save();
    } catch (err) {
      store.state.ai.chat.push({
        role: 'assistant',
        text: `Fehler: ${err.message}`,
        fallbackBridgeType: 'plan',
        fallbackBridgeWish: clean,
        ts: Date.now()
      });
      store.save({ skipSync: true });
      toast(err.message, 'err');
    } finally {
      isSending = false;
      renderPlannerView(root, { toast, navigate });
    }
  };

  const triggerDailyRatingApi = async () => {
    if (isSending) return;
    openApiSection();
    store.state.ai.chat.push({ role: 'user', text: 'Tages-Rating (1–10): Bewerte meinen heutigen Tag anhand aller Daten im Vergleich zu sonst.', ts: Date.now() });
    store.save({ skipSync: true, silent: true });
    isSending = true;
    renderPlannerView(root, { toast, navigate });

    try {
      const res = await runDailyRating(getWishText());
      store.state.ai.chat.push({
        role: 'assistant',
        text: res.displayText,
        rating: res.rating,
        modelUsed: `${res.modelUsed} · Rating`,
        usedFallback: res.usedFallback,
        ts: Date.now()
      });
      if (store.state.ai.chat.length > 30) store.state.ai.chat = store.state.ai.chat.slice(-30);
      store.save();
    } catch (err) {
      store.state.ai.chat.push({
        role: 'assistant',
        text: `Rating-Fehler: ${err.message}`,
        fallbackBridgeType: 'rate',
        ts: Date.now()
      });
      store.save({ skipSync: true });
      toast(err.message, 'err');
    } finally {
      isSending = false;
      renderPlannerView(root, { toast, navigate });
    }
  };

  const triggerAudit = async () => {
    if (isSending) return;
    openApiSection();
    store.state.ai.chat.push({ role: 'user', text: 'Plan-Audit (Strenger Kontrolleur): Prüfe meinen aktuellen Wochenplan auf Fehler, Lücken und Überlastung.', ts: Date.now() });
    store.save({ skipSync: true, silent: true });
    isSending = true;
    renderPlannerView(root, { toast, navigate });
    try {
      const res = await runPlanAudit(weekOffset);
      store.state.ai.chat.push({
        role: 'assistant',
        text: res.displayText,
        proposal: res.proposal,
        applied: false,
        modelUsed: `${res.modelUsed} · Audit`,
        usedFallback: res.usedFallback,
        ts: Date.now()
      });
      if (store.state.ai.chat.length > 30) store.state.ai.chat = store.state.ai.chat.slice(-30);
      store.save();
    } catch (err) {
      store.state.ai.chat.push({
        role: 'assistant',
        text: `Audit-Fehler: ${err.message}`,
        fallbackBridgeType: 'audit',
        ts: Date.now()
      });
      store.save({ skipSync: true });
      toast(err.message, 'err');
    } finally {
      isSending = false;
      renderPlannerView(root, { toast, navigate });
    }
  };

  const triggerWeeklyReview = async () => {
    if (isSending) return;
    openApiSection();
    store.state.ai.chat.push({ role: 'user', text: 'Wochenrückblick: Werte meine letzten 7 Tage aus und lass uns gemeinsam schauen, was wir für nächste Woche anpassen sollten.', ts: Date.now() });
    store.save({ skipSync: true, silent: true });
    isSending = true;
    renderPlannerView(root, { toast, navigate });
    try {
      const res = await runWeeklyReview(weekOffset);
      store.state.ai.chat.push({
        role: 'assistant',
        text: res.displayText,
        suggestedRhythm: res.suggestedRhythm,
        rhythmApplied: false,
        modelUsed: `${res.modelUsed} · Rückblick`,
        usedFallback: res.usedFallback,
        ts: Date.now()
      });
      if (store.state.ai.chat.length > 30) store.state.ai.chat = store.state.ai.chat.slice(-30);
      store.save();
    } catch (err) {
      store.state.ai.chat.push({
        role: 'assistant',
        text: `Rückblick-Fehler: ${err.message}`,
        fallbackBridgeType: 'review',
        ts: Date.now()
      });
      store.save({ skipSync: true });
      toast(err.message, 'err');
    } finally {
      isSending = false;
      renderPlannerView(root, { toast, navigate });
    }
  };

  root.querySelector('#chat-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = root.querySelector('#chat-input');
    const val = inp?.value || '';
    if (inp) inp.value = '';
    triggerSend(val);
  });

  root.querySelector('#chat-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      root.querySelector('#chat-form')?.requestSubmit();
    }
  });

  root.querySelectorAll('[data-quick]').forEach((btn) => {
    btn.addEventListener('click', () => triggerSend(btn.getAttribute('data-quick')));
  });

  root.querySelector('#btn-run-rate')?.addEventListener('click', triggerDailyRatingApi);
  root.querySelector('#btn-run-audit')?.addEventListener('click', triggerAudit);
  root.querySelector('#btn-run-review')?.addEventListener('click', triggerWeeklyReview);

  root.querySelector('#btn-clear-chat')?.addEventListener('click', () => {
    store.state.ai.chat = [];
    store.state.ai.chatClearedAt = Date.now();
    store.save();
  });

  root.querySelectorAll('[data-compare-prop]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-compare-prop'));
      const msg = store.state.ai.chat[idx];
      if (msg?.proposal) {
        setPendingPlanComparison(msg.proposal, { source: msg.modelUsed || 'Gemini API', notes: (msg.text || '').slice(0, 400) });
        toast('Vergleich im Wochenplan geöffnet!', 'ok');
        navigate('week');
      }
    });
  });

  root.querySelectorAll('[data-apply-prop]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-apply-prop'));
      const msg = store.state.ai.chat[idx];
      if (msg?.proposal) {
        const res = applyProposalToWeek(msg.proposal, {
          onAfterMutate: () => { msg.applied = true; }
        });
        const parts = [];
        if (res.addedItems) parts.push(`${res.addedItems} Punkte`);
        if (res.addedReminders) parts.push(`${res.addedReminders} Vormerkungen`);
        if (res.addedCatalog) parts.push(`${res.addedCatalog} neue Katalog-Bausteine`);
        if (res.appliedRhythm) parts.push('Rhythmus-Orientierung');
        toast(`Übernommen: ${parts.join(', ') || 'Aktualisiert'}.`, 'ok', { undo: true });
      }
    });
  });

  root.querySelectorAll('[data-apply-rhythm]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-apply-rhythm'));
      const msg = store.state.ai.chat[idx];
      if (msg?.suggestedRhythm) {
        store.pushUndo('Rhythmus-Orientierung aktualisiert');
        store.state.ai.rhythmNotes = msg.suggestedRhythm;
        store.state.aiPrefsUpdatedAt = Date.now();
        msg.rhythmApplied = true;
        store.save();
        toast('Rhythmus-Orientierung übernommen.', 'ok', { undo: true });
      }
    });
  });

  root.querySelectorAll('[data-err-bridge]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const m = store.state.ai.chat[Number(btn.getAttribute('data-err-bridge'))];
      if (!m) return;
      const prompt = m.fallbackBridgeType === 'audit'
        ? buildAuditBridgePrompt(weekOffset)
        : m.fallbackBridgeType === 'review'
          ? buildWeeklyReviewBridgePrompt(weekOffset)
          : m.fallbackBridgeType === 'rate'
            ? buildDailyRatingBridgePrompt(getWishText())
            : buildGeminiProBridgePrompt(m.fallbackBridgeWish || '', weekOffset);
      try {
        await navigator.clipboard.writeText(prompt);
        root.querySelector('#gemini-pro-hub')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        toast('Prompt für Gemini Pro kopiert! Oben einfach einfügen.', 'ok');
      } catch {
        toast('Kopieren fehlgeschlagen.', 'err');
      }
    });
  });

  if (pendingAutoReview) {
    pendingAutoReview = false;
    if (hasKey) setTimeout(triggerWeeklyReview, 60);
    else toast('Kein API-Key — nutze oben „Wochenrückblick“ für Gemini Pro.', '');
  }
  if (pendingAutoAudit) {
    pendingAutoAudit = false;
    if (hasKey) setTimeout(triggerAudit, 60);
    else toast('Kein API-Key — nutze oben „Wochenplan optimieren“ für Gemini Pro.', '');
  }
}
