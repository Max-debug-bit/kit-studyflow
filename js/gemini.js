// Dual-mode Gemini KI-Planer v2:
// - Includes aktuelleUhrzeit, tageszielMindestMin, energieModus, Anki fallback (minDailyAnkiMin),
//   free-day wake/start logic, separate liveReviewMinutes vs videoStudyMinutes, triggersHomework + homeworkMode,
//   custom events & per-date overrides, and reconciled open/overdue vs scheduled backlog!

import {
  store,
  toDateStr,
  toTimeStr,
  addDays,
  getMondayOfWeek,
  timeToMin,
  minToTime,
  WEEKDAYS_DE,
  parseDateStr,
  isValidIsoDate,
  isValidTimeStr
} from './store.js';
import { getAnkiLoadSummary } from './anki.js';
import {
  applyParsedChecklist,
  parseTextChecklistPlan,
  getDayLectures,
  reconcileBacklogStatus,
  estimateChecklistItemMinutes,
  getChecklistForDay
} from './checklist.js';

export const AVAILABLE_MODELS = [
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (Empfohlen · Free Tier)' },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite (Schnell · Free Tier)' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro (Starkes Reasoning)' },
  { id: 'gemini-flash-latest', label: 'Gemini Flash Latest (Auto)' },
  { id: 'gemini-pro-latest', label: 'Gemini Pro Latest (Auto)' },
  { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' }
];

const FALLBACK_CHAIN = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-flash-latest', 'gemini-2.5-pro', 'gemini-pro-latest'];
const deadModelsSession = new Set();

function extractAllJsonBlocks(text) {
  if (!text) return [];
  const blocks = [];
  const re = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const candidate = (m[1] || '').trim();
    if (candidate.startsWith('{') && candidate.endsWith('}')) {
      blocks.push(candidate);
    }
  }
  if (!blocks.length) {
    const trimmed = text.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      blocks.push(trimmed);
    } else {
      const first = trimmed.indexOf('{');
      const last = trimmed.lastIndexOf('}');
      if (first >= 0 && last > first) blocks.push(trimmed.slice(first, last + 1));
    }
  }
  return blocks;
}

function isDailyAnkiReviewDuplicate(it) {
  const title = String(it?.title || '').trim();
  const isCreation = /erstellen|nachholen|schreiben|anlegen|neue.*karte/i.test(title);
  if (isCreation) return false;
  if (it?.kind === 'a') return true;
  if (/^\s*(?:tägliche?\s+)?anki(?:[\s-]*reviews?)?(?:\s*\([^)]*\))?\s*$/i.test(title)) return true;
  return false;
}

export function buildPlanningContext(weekOffset = 0) {
  const now = new Date();
  const todayStr = toDateStr(now);
  const nowTimeStr = toTimeStr(now);
  const mondayStr = addDays(getMondayOfWeek(todayStr), weekOffset * 7);
  const sundayStr = addDays(mondayStr, 6);

  // Reconcile backlog so open / overdue / scheduled are 100% up to date
  reconcileBacklogStatus({ todayStr });

  const stats = store.getOverallStats();
  const anki = getAnkiLoadSummary();
  const todayBreak = store.getDayBreakdown(todayStr);
  const minDailyAnki = Math.max(10, Number(store.state.anki.minDailyAnkiMin) || 30);
  const ankiSyncedToday = Boolean(anki.lastSyncAt && toDateStr(new Date(anki.lastSyncAt)) === todayStr);
  const ankiDoneToday = store.isAnkiDoneDay(todayStr, anki.totalDue, { syncedToday: ankiSyncedToday });
  const todayAnkiRemainingMin = ankiDoneToday
    ? 0
    : (anki.totalDue > 0
        ? (ankiSyncedToday
            ? Math.min(anki.estMinutes, Math.max(0, minDailyAnki - todayBreak.a))
            : Math.max(0, Math.min(minDailyAnki, anki.estMinutes) - todayBreak.a))
        : (todayBreak.a > 0 || ankiSyncedToday ? 0 : minDailyAnki));

  const prefs = store.state.planningPrefs || {};
  const defaultWakeFreeDay = prefs.defaultWakeFreeDay || '10:00';
  const freeDayStartOffsetMin = Number(prefs.freeDayStartOffsetMin ?? 45);
  const freeDayEarliestStart = minToTime(timeToMin(defaultWakeFreeDay) + freeDayStartOffsetMin);

  const moduleRules = Object.values(store.state.modules).map((m) => ({
    id: m.id,
    shortName: m.shortName,
    type: m.type,
    attendance: m.attendance, // live | video | skip
    liveReviewMinutes: m.liveReviewMinutes ?? 0,
    videoStudyMinutes: m.videoStudyMinutes ?? 0,
    createsAnki: Boolean(m.createsAnki),
    triggersHomework: Boolean(m.triggersHomework),
    homeworkMode: m.triggersHomework ? (m.homeworkMode || 'understanding') : null,
    ...(m.notes ? { notes: m.notes } : {})
  }));

  // Collect all uni events & planned rest days for the 7 days (WebCal + custom events + per-date overrides!)
  const weekUni = [];
  const geplanteRuhetageDieseWoche = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(mondayStr, i);
    if (store.isRestDay(d)) geplanteRuhetageDieseWoche.push(d);
    const wd = WEEKDAYS_DE[parseDateStr(d).getDay()];
    for (const l of getDayLectures(d, now)) {
      if (l.cancelled) continue;
      weekUni.push({
        d,
        weekday: wd,
        start: l.start,
        end: l.end,
        shortName: l.shortName,
        attendance: l.mode, // live | video
        terminTyp: l.effectiveType, // lecture | exercise | workshop
        liveReviewMinutes: l.mode === 'live' ? l.liveReviewMinutes : 0,
        videoStudyMinutes: l.mode === 'video' ? l.videoStudyMinutes : 0,
        createsAnki: l.createsAnki,
        triggersHomework: l.triggersHomework,
        homeworkMode: l.triggersHomework ? l.homeworkMode : null,
        location: l.location || '',
        ...(d === todayStr ? { bereitsVorbei: Boolean(l.endedToday) } : {})
      });
    }
  }

  // Split backlog into re-schedulable (open + overdue) vs already actively scheduled
  const offenerRueckstand = (store.state.backlog || [])
    .filter((b) => b.status === 'open' || b.status === 'overdue')
    .map((b) => ({
      backlogId: b.id,
      title: b.title,
      kind: b.kind,
      estMin: b.estMin,
      status: b.status,
      ...(b.status === 'overdue' && b.scheduledDate ? { ueberfaelligSeit: b.scheduledDate } : {})
    }));

  const eingeplanterRueckstand = (store.state.backlog || [])
    .filter((b) => b.status === 'scheduled')
    .map((b) => ({
      backlogId: b.id,
      title: b.title,
      eingeplantAm: b.scheduledDate
    }));

  const calCatalog = store.getCalibratedTaskCatalog();
  const currentChecklist = (store.state.checklist || [])
    .filter((c) => c.d >= mondayStr && c.d <= sundayStr)
    .map((c) => ({
      d: c.d,
      timeLabel: c.timeLabel,
      title: c.title,
      kind: c.kind,
      estMin: estimateChecklistItemMinutes(c, calCatalog),
      ...(c.loggedMin > 0 ? { bereitsGeloggtMin: c.loggedMin } : {}),
      done: c.done,
      ...(c.backlogId ? { backlogId: c.backlogId } : {})
    }));

  const calibration = store.getCalibrationSummary();
  const load7d = store.getLoadSummary7d(todayStr);
  const subjectBalance = store.getSubjectBalance();
  const patterns = store.getPersonalPatterns(todayStr);
  const heuteAufgewachtUm = store.state.w?.[todayStr] || '';

  return {
    heute: todayStr,
    aktuelleUhrzeit: nowTimeStr,
    planWoche: `${mondayStr} bis ${sundayStr}`,
    energieModus: store.state.ai.energyMode || 'normal', // reset | normal | fokus
    studienProfil: store.state.ai.studyNotes,
    weicheRhythmusOrientierung: store.state.ai.rhythmNotes || '',
    tagesRhythmus: {
      heuteAufgewachtUm,
      aufwachzeitFreieTage: defaultWakeFreeDay,
      fruehesterLernstartFreieTage: freeDayEarliestStart,
      standardEinschlafzeit: store.state.sl || '23:00',
      sonntagFreiAusserAnki: Boolean(prefs.sundayFree !== false),
      geplanteRuhetageDieseWoche
    },
    fokusStatistik: {
      tageszielMindestMin: store.state.goal,
      heuteSchonGelerntMin: todayBreak.learnTotal,
      heuteAnkiMin: todayBreak.a,
      heuteVorlesungMin: todayBreak.p,
      durchschnittAktiveTageMin: Math.round(stats.avgActive),
      belastung7TageStunden: Number(load7d.total7Hours.toFixed(1)),
      tageOhnePauseInFolge: load7d.consecutiveDays,
      kapazitaetNachUniLast: {
        freieTageAvgMin: patterns.capacityByUniLoad.freeDaysAvgMin,
        tageMit1Bis2VLAvgMin: patterns.capacityByUniLoad.mediumUniAvgMin,
        volleUniTage3PlusVLAvgMin: patterns.capacityByUniLoad.heavyUniAvgMin
      }
    },
    fachBalance: subjectBalance.map((s) => ({
      fach: s.subject,
      bisherigeLernzeitGesamtMin: s.learnMin,
      davonLernenMin: s.focusMin,
      davonAnkiMin: s.ankiMin,
      offenerRueckstandAnzahl: s.openBacklog,
      checklisteErledigt: `${s.chkDone}/${s.chkTotal}`,
      ankiOffen: s.ankiTotal
    })),
    lernHistorieFuerKI: {
      letzteLernSessions: calibration.recentSessions,
      echteP75ZeitenProFach: calibration.byModule.map((x) => ({
        fach: x.fach,
        taetigkeit: x.taetigkeit,
        anzahlSessions: x.anzahl,
        p75ZielMin: x.p75Min,
        echterSchnittMin: x.echterSchnittMin,
        hinterlegteRegelMin: x.regelMin
      }))
    },
    ankiStatus: {
      letzterSyncHeute: ankiSyncedToday,
      ankiFuerHeuteAbgehakt: ankiDoneToday,
      heuteBereitsGeloeggtMin: todayBreak.a,
      faelligeKartenGesamt: anki.totalDue,
      alleFaelligenKartenMin: anki.estMinutes,
      heuteNochOffenBerechnetMin: todayAnkiRemainingMin,
      taeglicherZeitpufferFolgetageMin: minDailyAnki,
      planungsRegel: 'Tägliche Anki-Reviews werden NICHT als normale Todo-Punkte in items geplant. Wichtig: Der Student macht NICHT zwingend jeden Tag ALLE fälligen Karten! Wenn ankiFuerHeuteAbgehakt === true, sind heute 0 Min. Anki mehr offen (egal wie viele Karten noch in Anki liegen). Sonst ein realistisches Tagespensum im Budget reservieren (orientiert an taeglicherZeitpufferFolgetageMin bzw. alleFaelligenKartenMin wenn kleiner).'
    },
    modulRegeln: moduleRules,
    aktiveZeitbasis: store.getEstBasis(),
    aufgabenKatalog: calCatalog.map((c) => ({
      catalogId: c.id,
      fach: c.subject,
      titel: c.title,
      aktiveDauerMin: c.effectiveMin,
      eigeneRichtzeitMin: c.customMin,
      ...(c.avgRealMin ? { echterSchnittMin: c.avgRealMin } : {}),
      ...(c.p75RealMin ? { p75Min: c.p75RealMin } : {}),
      ...(c.notes ? { notiz: c.notes } : {})
    })),
    uniTermineDieseWoche: weekUni,
    offenerRueckstand,
    eingeplanterRueckstand,
    aktuelleCheckliste: currentChecklist,
    vorgemerkteTermine: (store.state.reminders || []).filter((r) => !r.done).map((r) => r.text)
  };
}

export function buildSystemInstruction() {
  return `Du bist ein präziser, ruhiger Studien-Planer für einen Maschinenbau-Studenten am KIT.
Antworte auf Deutsch, klar, ohne Emojis und ohne unnötige Floskeln.

Halte dich strikt an diese 7 Regeln und nutze jedes Feld aus dem JSON-Kontext gezielt:

1. ZEIT, REALITÄT & RUHETAGE (aktuelleUhrzeit & tagesRhythmus):
   - Plane für "heute" KEINE Zeitfenster, die vor "aktuelleUhrzeit" liegen.
   - Wenn "tagesRhythmus.heuteAufgewachtUm" gefüllt ist, berücksichtige den echten heutigen Tagesstart (bei spätem Aufwachen entsprechend kompakter planen). An anderen Tagen ohne frühen Uni-Termin startet das Lernen frühestens ab "tagesRhythmus.fruehesterLernstartFreieTage" (~45 Min. nach "aufwachzeitFreieTage").
   - Plane realistischen Feierabend deutlich vor "standardEinschlafzeit"; nach sehr langen Uni-Tagen (z. B. bis 18:00/19:00) abends möglichst frei lassen.
   - Halte alle Tage in "tagesRhythmus.geplanteRuhetageDieseWoche" (inkl. Sonntag, falls "sonntagFreiAusserAnki" true ist) außer Anki-Reviews frei (maximal leichter Notfall-Puffer).

2. ENERGIE-MODUS, BELASTUNGS-SCHUTZ & WEICHER RHYTHMUS (fokusStatistik, energieModus & weicheRhythmusOrientierung):
   - "tageszielMindestMin" ist ein tägliches MINDESTZIEL (Streak), KEIN Tagesmaximum! Ein 110–150-Min.-Video ist völlig normal und erwünscht.
   - Passe das Tagespensum an Uni-Last, "heuteSchonGelerntMin" (enthält "heuteAnkiMin" bereits — NICHT doppelt addieren!) und "energieModus" an:
     * "reset": leicht (~1,5–3 h), niedrige Einstiegshürde, passiv vor aktiv, viel Puffer.
     * "normal": stabiler KIT-Rhythmus (~2,5–4,5 h an freien Tagen, ~1–2,5 h an vollen Uni-Tagen).
     * "fokus": hohes Pensum (~4–6 h an freien Tagen, ~2–3,5 h an Uni-Tagen).
   - ÜBERLASTUNGS-REGEL: Wenn "fokusStatistik.belastung7TageStunden" >= 34 h ODER "fokusStatistik.tageOhnePauseInFolge" >= 7 ist, reduziere die geplante Tageslast spürbar, baue bewusste Puffer ein und weise in deiner Erklärung kurz darauf hin, dass ein leichter Tag / Ruhetag sinnvoll ist.
   - Falls "weicheRhythmusOrientierung" gefüllt ist, nutze sie als lockere, flexible Leitlinie für Wochentag-Vorlieben (niemals starr, wenn aktuelle Termine, Belastung oder Energie dagegen sprechen).

3. ANKI-ZEITBUDGET (DYNAMISCH ÜBER TÄGLICHEN ANKI-SYNC – SEHR WICHTIG!):
   - Plane KEINE eigenen „Anki-Reviews“-Checklisten-Punkte ("kind": "a") in "items"! Die App zeigt Anki dynamisch oben auf „Heute“ mit eigenem Abhaken an.
   - Wichtig: Der Student macht NICHT jeden Tag zwingend alle fälligen Anki-Karten (bei großem Rückstau macht er oft nur ein realistisches Tagespensum und hakt Anki für heute ab).
   - Reserviere die Anki-Zeit dennoch ZWINGEND im täglichen Zeitbudget, damit kein Tag überplant wird:
     * HEUTE: Wenn "ankiStatus.ankiFuerHeuteAbgehakt" true ist → 0 Min. mehr für heute reservieren (auch wenn noch Karten in Anki liegen!). Wenn false → realistisches Budget reservieren (orientiert an "heuteNochOffenBerechnetMin" bzw. "taeglicherZeitpufferFolgetageMin" / "alleFaelligenKartenMin", falls kleiner).
     * FOLGETAGE (Di–So): Ziehe pauschal "ankiStatus.taeglicherZeitpufferFolgetageMin" (z. B. 30 Min.) pro Tag als Zeitpuffer vom Tagesbudget ab.
     * Nenne in deiner kurzen Erklärung vor dem JSON explizit, wie viel Anki-Zeit du heute und an den Folgetagen im Budget reserviert hast!
   - Hinweis: Das *Erstellen* neuer Anki-Karten nach einer Vorlesung (z. B. „WK: VL nacharbeiten + Ankis erstellen“) bleibt ein normaler Lern-Punkt ("kind": "l") – nur das tägliche *Durchgehen* der fälligen Reviews läuft dynamisch über den Anki-Sync.

4. VORLESUNGEN, ÜBUNGEN, VIDEOS & HAUSAUFGABEN (uniTermineDieseWoche & modulRegeln):
   - Richte dich IMMER exakt nach den Werten "liveReviewMinutes", "videoStudyMinutes" und "createsAnki" in "uniTermineDieseWoche" / "modulRegeln" — auch bei Übungen!
   - "terminTyp: exercise" oder "workshop": Wenn "liveReviewMinutes: 0" und "createsAnki: false", ist KEINE Nacharbeit nötig. Wenn der Student aber explizit "liveReviewMinutes > 0" (z. B. 45 Min. bei HM I (Ü)) eingestellt hat, plane diese Nacharbeit ZWINGEND mit ein!
   - "attendance: live": Student besucht den Termin (wird automatisch als Vorlesungszeit verbucht). Wenn "liveReviewMinutes > 0" oder "createsAnki: true", plane zeitnah einen Nacharbeits-Block (~liveReviewMinutes) ein.
   - "attendance: video": Student geht NICHT hin -> Terminzeit ist frei! Plane stattdessen das Nachschauen & Durcharbeiten (~videoStudyMinutes bzw. aus "aufgabenKatalog") in ein passendes Zeitfenster.
   - Wenn "triggersHomework: true": Nach dieser Übung fällt eine neue Hausaufgabe an. Bei "homeworkMode: understanding" gilt: reine Verständnis-Bearbeitung OHNE harte Abgabe-Panik (andere geben ab) – entspannt in den nächsten Tagen als eigenen Checklisten-Punkt einplanen.

5. AUFGABEN-KATALOG & SELBST-KALIBRIERUNG (aufgabenKatalog):
   - Wähle nach Möglichkeit direkt passende Bausteine aus "aufgabenKatalog" aus! Nutze deren "aktiveDauerMin" als realistische "estMin" (bereits am oberen Ende P75 kalibriert) und gib die exakte "catalogId" im Item zurück. Weichen Katalog-Dauer und statischer Modul-Regel-Startwert ab, hat die aktive Katalog-Dauer ("aktiveDauerMin") Vorrang.
   - Du darfst bestehende Katalog-Bausteine NIEMALS löschen oder umbenennen.
   - Falls dir für eine wiederkehrende Aufgabenart ein passender Baustein im Katalog fehlt (z. B. Labor-Vorbereitung oder CAD-Aufgabe), kannst du ihn optional in "newCatalogItems" vorschlagen (die App fügt nur neue Einträge hinzu).

6. OFFENER RÜCKSTAND & LERNHISTORIE (offenerRueckstand, eingeplanterRueckstand, lernHistorieFuerKI):
   - Plane Punkte aus "offenerRueckstand" (Status "open" oder "overdue") sinnvoll mit ein und gib bei diesen Punkten EXAKT deren "backlogId" aus dem JSON zurück!
   - Erfinde NIEMALS eine "backlogId", die nicht in "offenerRueckstand" oder "eingeplanterRueckstand" steht (sonst "backlogId": "").
   - Punkte in "eingeplanterRueckstand" NICHT doppelt einplanen, außer du ersetzt ihren bisherigen Tag über "replaceDates".
   - Nutze "lernHistorieFuerKI.letzteLernSessions" (was konkret zuletzt gelernt wurde), "echteP75ZeitenProFach" (oberes Ende gegen Zeitdruck), "fokusStatistik.kapazitaetNachUniLast" (echte Kapazität an freien vs. vollen Uni-Tagen) und "fachBalance" (vernachlässigte Fächer gezielt ausgleichen), um Blocklängen und Fach-Prioritäten realistisch anzusetzen.

7. BESTEHENDE CHECKLISTE, FORMAT & ZEIT-HINWEISE (aktuelleCheckliste):
   - Prüfe "aktuelleCheckliste" vor dem Planen: Bereits erledigte Punkte ("done": true) bleiben IMMER erhalten und werden nie erneut geplant.
   - Für Tage, die du komplett neu strukturierst, trage das Datum in "replaceDates" ein (die App ersetzt dort nur offene Punkte). Für Tage NICHT in "replaceDates" behalte bestehende offene Punkte bei und plane sie nicht doppelt ein!
   - Nutze "timeLabel" nur dort, wo Lücken zwischen Uni-Terminen oder Startzeiten sinnvoll sind (z. B. "10:45", "Ab 15:30", "11:15–14:00"), sonst "" lassen.
   - Halte "dayNotes" knapp anhand der echten Zeiten aus "uniTermineDieseWoche" (z. B. "Uni 09:45–15:30" oder "Start ~10:45 · MKL 14:00").
   - Wenn du einen Plan vorschlägst, gib nach einer kurzen Erklärung exakt diesen JSON-Block aus:
\`\`\`json
{
  "summary": "Kurze Beschreibung des Plans",
  "replaceDates": ["YYYY-MM-DD"],
  "dayNotes": {
    "YYYY-MM-DD": "Knapper Tages-Hinweis"
  },
  "items": [
    {
      "d": "YYYY-MM-DD",
      "timeLabel": "",
      "title": "WK: VL nacharbeiten + Ankis erstellen",
      "kind": "l",
      "estMin": 75,
      "catalogId": "cat_wk_vl",
      "backlogId": ""
    }
  ],
  "reminders": [],
  "newCatalogItems": []
}
\`\`\`
Wichtig: Übernimm existierende "vorgemerkteTermine" nicht doppelt in "reminders" – trag in "reminders" nur NEUE Sondertermine ein. In "newCatalogItems" nur echte NEUE Baustein-Typen (Format: {"subject":"Fach","title":"Name","act":"review|video|homework|exam|","defaultMin":60,"notes":"..."}), sonst [] lassen.`;
}

export function extractProposalFromReply(text) {
  if (!text) return null;
  const jsonBlocks = extractAllJsonBlocks(text);

  if (jsonBlocks.length) {
    let summary = '';
    const replaceDatesSet = new Set();
    const dayNotes = {};
    const items = [];
    const reminders = [];
    const newCatalogItems = [];
    let suggestedRhythm = '';
    let filteredAnkiCount = 0;
    let rejectedDateCount = 0;
    let parsedAny = false;

    for (const jsonStr of jsonBlocks) {
      let parsed;
      try { parsed = JSON.parse(jsonStr); } catch { continue; }
      if (!parsed || typeof parsed !== 'object') continue;
      parsedAny = true;

      if (parsed.summary && !summary) summary = String(parsed.summary).trim();
      if (parsed.suggestedRhythmNote && !suggestedRhythm) {
        suggestedRhythm = String(parsed.suggestedRhythmNote).trim();
      }

      if (Array.isArray(parsed.replaceDates)) {
        for (const d of parsed.replaceDates) {
          const ds = String(d || '').slice(0, 10);
          if (isValidIsoDate(ds)) replaceDatesSet.add(ds);
          else if (ds) rejectedDateCount++;
        }
      }

      if (parsed.dayNotes && typeof parsed.dayNotes === 'object') {
        for (const [d, note] of Object.entries(parsed.dayNotes)) {
          const ds = String(d || '').slice(0, 10);
          if (isValidIsoDate(ds) && note) dayNotes[ds] = String(note).trim();
        }
      }

      const rawItems = Array.isArray(parsed.items)
        ? parsed.items
        : Array.isArray(parsed.blocks)
          ? parsed.blocks.map((b) => ({
              d: b.d,
              timeLabel: b.start ? `${b.start}${b.end ? `–${b.end}` : ''}` : '',
              title: b.title,
              kind: b.kind === 'a' ? 'a' : b.kind === 'p' ? 'p' : 'l',
              estMin: 45,
              catalogId: b.catalogId || '',
              backlogId: b.backlogId || ''
            }))
          : [];

      for (const it of rawItems) {
        if (!it || !it.title) continue;
        const dStr = String(it.d || '').slice(0, 10);
        if (!isValidIsoDate(dStr)) {
          rejectedDateCount++;
          continue;
        }
        const normalized = {
          d: dStr,
          timeLabel: String(it.timeLabel || '').trim(),
          title: String(it.title).trim(),
          kind: ['l', 'a', 'p'].includes(it.kind) ? it.kind : (/\banki/i.test(it.title) ? 'a' : 'l'),
          estMin: Math.max(0, Number(it.estMin) || 0),
          catalogId: String(it.catalogId || '').trim(),
          backlogId: String(it.backlogId || '').trim()
        };
        if (isDailyAnkiReviewDuplicate(normalized)) {
          filteredAnkiCount++;
          continue;
        }
        items.push(normalized);
      }

      if (Array.isArray(parsed.reminders)) {
        for (const r of parsed.reminders) {
          const txt = typeof r === 'string' ? r.trim() : String(r?.text || '').trim();
          if (txt) reminders.push(txt);
        }
      }

      if (Array.isArray(parsed.newCatalogItems)) {
        for (const c of parsed.newCatalogItems) {
          if (!c || !c.title) continue;
          newCatalogItems.push({
            subject: String(c.subject || c.fach || 'Allgemein').trim(),
            title: String(c.title).trim(),
            act: ['video', 'review', 'homework', 'exam', ''].includes(c.act) ? c.act : '',
            kind: ['l', 'p'].includes(c.kind) ? c.kind : 'l',
            defaultMin: Math.max(10, Math.min(480, Math.round(Number(c.defaultMin || c.estMin) || 60))),
            notes: String(c.notes || c.notiz || '').trim()
          });
        }
      }
    }

    if (parsedAny && (items.length || reminders.length || newCatalogItems.length || suggestedRhythm || replaceDatesSet.size)) {
      return {
        summary: summary || (suggestedRhythm && !items.length ? 'Wochenrückblick & Rhythmus' : 'Uni-Plan Checkliste'),
        replaceDates: Array.from(replaceDatesSet),
        dayNotes,
        items,
        reminders,
        newCatalogItems,
        suggestedRhythm,
        filteredAnkiCount,
        rejectedDateCount
      };
    }
  }

  const textParsed = parseTextChecklistPlan(text);
  const validTextItems = [];
  let filteredAnkiCount = 0;
  let rejectedDateCount = 0;
  for (const it of (textParsed.items || [])) {
    if (!isValidIsoDate(it.d)) { rejectedDateCount++; continue; }
    if (isDailyAnkiReviewDuplicate(it)) { filteredAnkiCount++; continue; }
    validTextItems.push(it);
  }
  if (validTextItems.length || textParsed.reminders.length) {
    return {
      summary: 'Erkannter Checklisten-Plan',
      replaceDates: [],
      dayNotes: textParsed.dayNotes,
      items: validTextItems,
      reminders: textParsed.reminders.map((r) => r.text),
      newCatalogItems: [],
      suggestedRhythm: '',
      filteredAnkiCount,
      rejectedDateCount
    };
  }
  return null;
}

export function stripJsonBlock(text) {
  const cleaned = (text || '')
    .replace(/```json[\s\S]*?```/gi, '')
    .replace(/```\s*\{[\s\S]*?\}\s*```/gi, '')
    .trim();
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) return '';
  return cleaned;
}

export function buildAuditInstruction() {
  return `${buildSystemInstruction()}

---
SPEZIAL-MODUS: STRENGER KONTROLLEUR (PLAN-AUDIT)
Prüfe "aktuelleCheckliste" (inkl. "estMin") zusammen mit "uniTermineDieseWoche", "offenerRueckstand", "tagesRhythmus", "ankiStatus" und "lernHistorieFuerKI" mit kritischem Blick:
1. Harte Fehler: Überschneidungen mit Live-Uni-Terminen, Zeitfenster auf "heute" vor "aktuelleUhrzeit", Start vor "fruehesterLernstartFreieTage", oder vergessene offene/überfällige Rückstände.
2. Überlastungs-Fallen: Wurde das tägliche Anki-Zeitbudget (heute: "heuteNochOffenBerechnetMin", Folgetage: "taeglicherZeitpufferFolgetageMin") im Tagesbudget mitgedacht (ohne eigene Anki-Review-Todos in "items" zu erzeugen)? Tage mit zu vielen schweren Nacharbeiten auf einmal, fehlende Pausen bei langen Uni-Tagen, verplanter Sonntag (falls "sonntagFreiAusserAnki" true), oder unrealistische Zeiten im Vergleich zu "echteP75ZeitenProFach".
3. Formuliere zuerst maximal 5 knappe, direkte Kritikpunkte (ohne Emojis, klar nummeriert).
4. Hänge danach DIREKT den korrigierten JSON-Planblock im exakt vorgegebenen Format an (mit "summary": "Korrigierter Plan nach Audit" und passenden "replaceDates"), damit der Student alle Schwachstellen mit 1 Klick fixen kann.`;
}

export function buildAuditBridgePrompt(weekOffset = 0) {
  const ctx = buildPlanningContext(weekOffset);
  return `${buildAuditInstruction()}

---
AKTUELLER KONTEXT (JSON):
${JSON.stringify(ctx, null, 2)}

---
AUFTRAG:
Prüfe meinen aktuellen Wochenplan streng auf Fehler, Lücken und Überlastungs-Fallen (inkl. Anki-Zeitbudget) und gib mir direkt die korrigierte Version.`;
}

export async function runPlanAudit(weekOffset = 0) {
  const apiKey = (store.state.ai.apiKey || '').replace(/\s+/g, '');
  if (!apiKey) {
    throw new Error('Kein Gemini API-Key hinterlegt. Trage ihn unter Einstellungen ein oder nutze „Audit-Prompt kopieren“.');
  }

  const ctx = buildPlanningContext(weekOffset);
  const sys = buildAuditInstruction();
  const contents = [{
    role: 'user',
    parts: [{
      text: `Aktueller Kontext:\n${JSON.stringify(ctx)}\n\nPrüfe meinen aktuellen Wochenplan als strenger Kontrolleur auf Fehler, Lücken und Überlastung und liefere direkt den korrigierten Plan.`
    }]
  }];

  const preferred = store.state.ai.model || 'gemini-2.5-flash';
  const result = await callGeminiWithFallback({ apiKey, preferred, contents, systemInstruction: sys });
  const proposal = extractProposalFromReply(result.text);
  let displayText = stripJsonBlock(result.text) || (proposal ? proposal.summary : result.text);
  if (result.truncated && !proposal) {
    displayText += '\n\n[Hinweis: Die KI-Antwort wurde bei MAX_TOKENS abgeschnitten — der JSON-Planblock war unvollständig. Bitte erneut versuchen oder kürzer anfragen.]';
  }
  return {
    rawText: result.text,
    displayText,
    proposal,
    truncated: Boolean(result.truncated),
    modelUsed: result.modelUsed,
    usedFallback: result.modelUsed !== preferred
  };
}

export function buildWeeklyReviewContext(weekOffset = 0) {
  const ctx = buildPlanningContext(weekOffset);
  const todayStr = toDateStr();
  const last7Start = addDays(todayStr, -6);

  const last7Checklist = (store.state.checklist || [])
    .filter((c) => c.d >= last7Start && c.d <= todayStr)
    .map((c) => ({ d: c.d, title: c.title, kind: c.kind, done: c.done }));

  const doneCnt = last7Checklist.filter((c) => c.done).length;
  const openCnt = last7Checklist.filter((c) => !c.done).length;

  return {
    ...ctx,
    wochenRueckblickZeitraum: `${last7Start} bis ${todayStr}`,
    checklisteLetzte7Tage: {
      erledigt: doneCnt,
      offen: openCnt,
      eintraege: last7Checklist
    }
  };
}

export function buildWeeklyReviewInstruction() {
  return `Du bist ein ruhiger, ehrlicher Studien-Coach für einen Maschinenbau-Studenten am KIT.
Antworte auf Deutsch, ohne Emojis, direkt und konstruktiv.

Aufgabe: Erstelle einen kurzen, nützlichen Wochenrückblick auf Basis der letzten 7 Tage (Checkliste, "letzteLernSessions", "echteP75ZeitenProFach", Belastung und aktuelle "weicheRhythmusOrientierung"):
1. Gib exakt 4–5 knappe Stichpunkte:
   - Was lief richtig gut?
   - Was blieb liegen oder hat deutlich länger gedauert als gedacht?
   - Belastungs-Check (Akku / Pausen).
   - 1–2 konkrete, lockere Ideen, wie wir die kommende Woche noch besser an deinen echten Rhythmus anpassen können (nicht starr, sondern als Vorschlag zum gemeinsamen Diskutieren!).
2. Hänge am Ende einen kleinen JSON-Block an, falls du eine aktualisierte, lockere Formulierung für "weicheRhythmusOrientierung" vorschlagen möchtest (der Student kann das diskutieren oder mit 1 Klick übernehmen):
\`\`\`json
{
  "suggestedRhythmNote": "Knappe, flexible Lern-Orientierung (max. 2-3 Sätze, z. B. was gut funktioniert hat und wo lieber Luft bleiben sollte)"
}
\`\`\``;
}

export function buildWeeklyReviewBridgePrompt(weekOffset = 0) {
  const ctx = buildWeeklyReviewContext(weekOffset);
  return `${buildWeeklyReviewInstruction()}

---
WOCHENDATEN (JSON):
${JSON.stringify(ctx, null, 2)}

---
AUFTRAG:
Gib mir meinen kurzen Wochenrückblick und schlag mir 1–2 lockere Rhythmus-Anpassungen zum Diskutieren vor.`;
}

export function extractRhythmSuggestion(text) {
  if (!text) return '';
  for (const jsonStr of extractAllJsonBlocks(text)) {
    try {
      const parsed = JSON.parse(jsonStr);
      const note = String(parsed?.suggestedRhythmNote || '').trim();
      if (note) return note;
    } catch { /* try next JSON block */ }
  }
  return '';
}

export async function runWeeklyReview(weekOffset = 0) {
  const apiKey = (store.state.ai.apiKey || '').replace(/\s+/g, '');
  if (!apiKey) {
    throw new Error('Kein Gemini API-Key hinterlegt. Nutze unten „Rückblick-Prompt“ in der Gemini-Pro-Bridge.');
  }
  const ctx = buildWeeklyReviewContext(weekOffset);
  const sys = buildWeeklyReviewInstruction();
  const contents = [{
    role: 'user',
    parts: [{ text: `Wochendaten:\n${JSON.stringify(ctx)}\n\nErstelle meinen kompakten Wochenrückblick und lass uns meinen Rhythmus für nächste Woche gemeinsam verfeinern.` }]
  }];

  const preferred = store.state.ai.model || 'gemini-2.5-flash';
  const result = await callGeminiWithFallback({ apiKey, preferred, contents, systemInstruction: sys });
  const suggestedRhythm = extractRhythmSuggestion(result.text);
  return {
    rawText: result.text,
    displayText: stripJsonBlock(result.text) || result.text,
    suggestedRhythm,
    modelUsed: result.modelUsed,
    usedFallback: result.modelUsed !== preferred
  };
}

// ---------- Multimodal Semesterplan Image Scanner (API + Gemini-Pro-Bridge!) ----------

export function buildSemesterScanSystemInstruction() {
  return `Du liest Universitäts-Semesterpläne (z. B. KIT MKL-Semesterplan mit Vorlesungen, Übungen, Workshops) aus Bildern sehr präzise aus.
Antworte AUSSCHLIESSLICH mit einem validen JSON-Codeblock in exakt diesem Format:
\`\`\`json
{
  "summary": "Kurze Zusammenfassung was erkannt wurde",
  "overrides": [
    {
      "d": "YYYY-MM-DD",
      "matchModule": "MKL",
      "overrideType": "exercise",
      "label": "Visualisierung 1 Ü"
    }
  ],
  "customEvents": [
    {
      "title": "MKL-Workshop (Block 4)",
      "date": "2026-12-02",
      "start": "14:00",
      "end": "15:30",
      "eventType": "workshop"
    }
  ],
  "reminders": [
    "MKL-Workshop (Block 4): Mi 14:00–15:30 am 02.12., 13.01. & 03.02."
  ]
}
\`\`\`
Regeln:
- "overrideType" darf nur "exercise" (Übung; Nacharbeit richtet sich nach Modul-Regel), "lecture" (Vorlesung, mit Nacharbeit) oder "cancelled" (fällt aus/Feiertag) sein.
- "matchModule" ist das kurze Fach-Stichwort zum Zuordnen im WebCal (z. B. "MKL", "HM", "WK", "TM", "FT").
- Achte genau auf Jahreswechsel (passend zum aktuellen Datum ${toDateStr()}).
- "customEvents": einmalige Zusatztermine wie Workshops mit konkretem Datum, Start- und Endzeit.`;
}

export function buildSemesterScanBridgePrompt(userHint = '') {
  const modulesList = Object.values(store.state.modules).map((m) => m.shortName).join(', ');
  return `${buildSemesterScanSystemInstruction()}

---
KONTEXT:
Bekannte Module im Kalender: ${modulesList || 'MKL, HM, TM, WK, FT'}.
Aktuelles Datum: ${toDateStr()}.
Zusatzhinweis des Studenten: ${userHint || 'Keine besonderen Hinweise.'}

AUFTRAG:
Ich hänge dir jetzt das Bild / den Screenshot meines Semesterplans an. Lies bitte alle erkennbaren Termine (Vorlesung vs. Übung vs. Ausfall sowie Workshops/Sondertermine) präzise in das JSON-Schema oben aus.`;
}

export function parseSemesterScanReply(rawText, modelUsed = 'Gemini Pro (Bridge)') {
  const txt = String(rawText || '').trim();
  if (!txt) throw new Error('Bitte zuerst die JSON-Antwort von Gemini einfügen.');
  const blocks = extractAllJsonBlocks(txt);
  let parsed = null;
  for (const b of blocks) {
    try {
      const cand = JSON.parse(b);
      if (cand && typeof cand === 'object') { parsed = cand; break; }
    } catch { /* try next */ }
  }
  if (!parsed) throw new Error('Kein gültiges JSON erkannt.');

  let rejectedCount = 0;
  const overrides = [];
  for (const o of (Array.isArray(parsed.overrides) ? parsed.overrides : [])) {
    const dStr = String(o?.d || '').slice(0, 10);
    const type = String(o?.overrideType || '').trim();
    if (!isValidIsoDate(dStr) || !['exercise', 'lecture', 'cancelled'].includes(type)) {
      rejectedCount++;
      continue;
    }
    overrides.push({
      d: dStr,
      matchModule: String(o.matchModule || '').trim(),
      overrideType: type,
      label: String(o.label || '').trim()
    });
  }

  const customEvents = [];
  for (const ev of (Array.isArray(parsed.customEvents) ? parsed.customEvents : [])) {
    const title = String(ev?.title || '').trim();
    const dStr = String(ev?.date || '').slice(0, 10);
    if (!title || !isValidIsoDate(dStr)) {
      rejectedCount++;
      continue;
    }
    const start = isValidTimeStr(ev.start) ? ev.start.trim() : '14:00';
    const end = isValidTimeStr(ev.end) ? ev.end.trim() : '15:30';
    customEvents.push({
      title,
      date: dStr,
      start,
      end,
      eventType: ['lecture', 'exercise', 'workshop'].includes(ev.eventType) ? ev.eventType : 'workshop',
      location: String(ev.location || '').trim()
    });
  }

  const reminders = Array.isArray(parsed.reminders)
    ? parsed.reminders.map((r) => String(typeof r === 'string' ? r : r?.text || '').trim()).filter(Boolean)
    : [];

  return {
    summary: parsed.summary || 'Semesterplan erkannt',
    overrides,
    customEvents,
    reminders,
    rejectedCount,
    modelUsed
  };
}

export async function scanSemesterPlanImage({ base64Data, mimeType, userHint = '' }) {
  const apiKey = (store.state.ai.apiKey || '').replace(/\s+/g, '');
  if (!apiKey) {
    throw new Error('Kein Gemini API-Key hinterlegt — nutze im selben Fenster den Tab „Gemini-Pro-Bridge“.');
  }

  const modulesList = Object.values(store.state.modules).map((m) => m.shortName).join(', ');
  const sys = buildSemesterScanSystemInstruction();
  const promptText = `Bekannte Module im Kalender: ${modulesList || 'MKL, HM, TM, WK, FT'}.
Aktuelles Datum: ${toDateStr()}.
Zusatzhinweis des Studenten: ${userHint || 'Keine besonderen Hinweise.'}
Bitte lies alle erkennbaren Termine (Vorlesung vs. Übung vs. Ausfall sowie Workshops/Sondertermine) sauber in das JSON-Schema aus.`;

  const contents = [{
    role: 'user',
    parts: [
      { text: promptText },
      { inline_data: { mime_type: mimeType || 'image/png', data: base64Data } }
    ]
  }];

  const preferred = store.state.ai.model || 'gemini-2.5-flash';
  const result = await callGeminiWithFallback({ apiKey, preferred, contents, systemInstruction: sys });
  return parseSemesterScanReply(result.text, result.modelUsed);
}

export function buildGeminiProBridgePrompt(userRequest, weekOffset = 0) {
  const ctx = buildPlanningContext(weekOffset);
  return `${buildSystemInstruction()}

---
AKTUELLER KONTEXT (JSON):
${JSON.stringify(ctx, null, 2)}

---
MEIN WUNSCH:
${userRequest || 'Erstelle mir bitte meine Uni-Plan Checkliste für diese Woche (offene Rückstände, Vorlesungs-Nacharbeit, Videos und HAs). Plane KEINE eigenen Anki-Review-Punkte ein, aber reserviere die berechnete Anki-Zeit aus ankiStatus (heute + täglicher Puffer für Folgetage) sauber im Tagesbudget und nenne sie kurz in deiner Erklärung.'}`;
}

async function callGeminiModel({ apiKey, model, contents, systemInstruction }) {
  const cleanKey = (apiKey || '').replace(/\s+/g, '');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 45000) : null;

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      mode: 'cors',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': cleanKey
      },
      signal: ctrl?.signal,
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemInstruction }] },
        contents,
        generationConfig: { temperature: 0.45, maxOutputTokens: 8192 }
      })
    });
  } catch (err) {
    const netErr = new Error(
      err?.name === 'AbortError'
        ? 'Zeitüberschreitung (45 s) bei Gemini.'
        : 'Netzwerkfehler beim Verbinden mit Gemini.'
    );
    netErr.isNetworkError = true;
    throw netErr;
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errJson = await res.json();
      detail = errJson?.error?.message || detail;
    } catch { /* ignore */ }
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  const cand = data?.candidates?.[0];
  const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
  const text = parts
    .filter((p) => !p?.thought && typeof p?.text === 'string')
    .map((p) => p.text)
    .join('');
  if (!text) throw new Error('Leere Antwort von Gemini erhalten.');
  const finishReason = cand?.finishReason || '';
  return { text, modelUsed: model, finishReason, truncated: finishReason === 'MAX_TOKENS' };
}

async function callGeminiWithFallback({ apiKey, preferred, contents, systemInstruction }) {
  const cachedWorking = store.state.ai?.lastWorkingModel || '';
  const ordered = [];
  const addCandidate = (m) => {
    if (m && !ordered.includes(m) && !deadModelsSession.has(m)) ordered.push(m);
  };
  // Try user's preferred model first (unless known 404 in this session), then cached working model, then fallback chain
  addCandidate(preferred);
  addCandidate(cachedWorking);
  for (const m of FALLBACK_CHAIN) addCandidate(m);
  if (!ordered.length) ordered.push(preferred || 'gemini-2.5-flash');

  let lastErr = null;
  let allNetworkErrors = true;

  for (let i = 0; i < ordered.length; i++) {
    const model = ordered[i];
    try {
      const res = await callGeminiModel({ apiKey, model, contents, systemInstruction });
      if (store.state.ai && store.state.ai.lastWorkingModel !== model) {
        store.state.ai.lastWorkingModel = model;
        store.save({ skipSync: true, silent: true, preserveTimestamp: true });
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (!err.isNetworkError) allNetworkErrors = false;
      if (err.status === 404) deadModelsSession.add(model);
      const retryable = err.isNetworkError || [404, 429, 500, 503].includes(err.status);
      if (!retryable) throw err;
      // Short pause before next fallback attempt
      if (i < ordered.length - 1) {
        await new Promise((r) => setTimeout(r, err.isNetworkError ? 450 : 250));
      }
    }
  }

  if (allNetworkErrors) {
    throw new Error('Verbindung zu Gemini im Browser blockiert oder unterbrochen (Netzwerkfehler). Tipp: In Firefox den Schutz vor Aktivitätenverfolgung / Adblocker für diese Seite kurz deaktivieren — oder unten die Gemini-Pro-Bridge nutzen.');
  }
  throw lastErr || new Error('Gemini konnte nicht erreicht werden.');
}

export async function sendPlannerMessage(userText, weekOffset = 0) {
  const apiKey = (store.state.ai.apiKey || '').replace(/\s+/g, '');
  if (!apiKey) {
    throw new Error('Kein Gemini API-Key hinterlegt. Trage ihn unter Einstellungen ein oder nutze die Gemini-Pro-Bridge.');
  }

  const ctx = buildPlanningContext(weekOffset);
  const sys = buildSystemInstruction();

  // Exclude the just-pushed current user message so we NEVER send two consecutive role:'user' turns!
  const rawChat = [...(store.state.ai.chat || [])];
  if (rawChat.length && rawChat[rawChat.length - 1]?.role === 'user' && rawChat[rawChat.length - 1]?.text === userText) {
    rawChat.pop();
  }
  const recentHistory = [];
  for (const m of rawChat.slice(-6)) {
    if (!m || !m.text) continue;
    const role = m.role === 'user' ? 'user' : 'model';
    if (recentHistory.length && recentHistory[recentHistory.length - 1].role === role) {
      recentHistory[recentHistory.length - 1].parts[0].text += `\n\n${m.text}`;
    } else {
      recentHistory.push({ role, parts: [{ text: m.text }] });
    }
  }
  // Ensure history ends on 'model' (not 'user') before appending the new user turn
  while (recentHistory.length && recentHistory[recentHistory.length - 1].role === 'user') {
    recentHistory.pop();
  }

  const currentUserPayload = `Aktueller Kontext:\n${JSON.stringify(ctx)}\n\nNachricht:\n${userText}`;
  const contents = [...recentHistory, { role: 'user', parts: [{ text: currentUserPayload }] }];

  const preferred = store.state.ai.model || 'gemini-2.5-flash';
  const result = await callGeminiWithFallback({ apiKey, preferred, contents, systemInstruction: sys });
  const proposal = extractProposalFromReply(result.text);
  let displayText = stripJsonBlock(result.text) || (proposal ? proposal.summary : result.text);
  if (result.truncated && !proposal) {
    displayText += '\n\n[Hinweis: Die KI-Antwort wurde bei MAX_TOKENS abgeschnitten — der JSON-Planblock war unvollständig. Bitte erneut versuchen oder kürzer anfragen.]';
  }
  return {
    rawText: result.text,
    displayText,
    proposal,
    truncated: Boolean(result.truncated),
    modelUsed: result.modelUsed,
    usedFallback: result.modelUsed !== preferred
  };
}

export async function testGeminiConnection(apiKey, model = 'gemini-2.5-flash') {
  const res = await callGeminiWithFallback({
    apiKey: (apiKey || '').replace(/\s+/g, ''),
    preferred: model,
    systemInstruction: 'Antworte kurz auf Deutsch.',
    contents: [{ role: 'user', parts: [{ text: 'Sag nur OK' }] }]
  });
  return { ok: true, modelUsed: res.modelUsed, reply: res.text.trim() };
}

export function applyProposalToWeek(proposal, { onAfterMutate = null } = {}) {
  if (!proposal) return { addedItems: 0, addedReminders: 0, addedCatalog: 0, appliedRhythm: false };
  store.pushUndo('KI-Plan übernommen');
  let addedItems = 0;
  let addedReminders = 0;
  if ((proposal.items && proposal.items.length) || (proposal.reminders && proposal.reminders.length) || (proposal.replaceDates && proposal.replaceDates.length)) {
    const r = applyParsedChecklist({
      items: proposal.items || [],
      dayNotes: proposal.dayNotes || {},
      reminders: proposal.reminders || [],
      replaceDates: proposal.replaceDates || []
    }, { save: false, skipUndo: true });
    addedItems = r.addedItems;
    addedReminders = r.addedReminders;
  }
  const addedCatalog = Array.isArray(proposal.newCatalogItems) && proposal.newCatalogItems.length
    ? store.addCatalogItemsFromAi(proposal.newCatalogItems, { save: false })
    : 0;
  let appliedRhythm = false;
  if (proposal.suggestedRhythm) {
    store.state.ai.rhythmNotes = proposal.suggestedRhythm;
    store.state.aiPrefsUpdatedAt = Date.now();
    appliedRhythm = true;
  }
  if (typeof onAfterMutate === 'function') onAfterMutate();
  store.save();
  return { addedItems, addedReminders, addedCatalog, appliedRhythm };
}

// ---------- Visual Plan Comparison (Diff Engine for Wochenplan Liste & Kalender) ----------

let pendingPlanComparison = null;
let pendingComparisonDisabled = new Set();

export function setPendingPlanComparison(proposal, { source = 'Gemini Pro', notes = '' } = {}) {
  pendingPlanComparison = proposal ? { ...proposal, _source: source, _notes: notes || '' } : null;
  pendingComparisonDisabled = new Set();
}

export function getPendingPlanComparison() {
  return pendingPlanComparison;
}

export function getPendingComparisonDisabledSet() {
  return pendingComparisonDisabled;
}

export function toggleComparisonDiffId(diffId) {
  if (!diffId) return;
  if (pendingComparisonDisabled.has(diffId)) pendingComparisonDisabled.delete(diffId);
  else pendingComparisonDisabled.add(diffId);
}

export function clearPendingPlanComparison() {
  pendingPlanComparison = null;
  pendingComparisonDisabled = new Set();
}

function normTitleKey(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-zäöüß0-9]+/g, ' ')
    .trim();
}

export function computePlanDiff(currentWeekItems = [], proposal = null) {
  if (!proposal) {
    return { added: [], moved: [], removed: [], unchanged: [], totalChanges: 0 };
  }
  const replaceSet = new Set(proposal.replaceDates || []);
  const openCurrent = (currentWeekItems || []).filter((c) => !c.done);
  const matchedCurIds = new Set();
  const added = [];
  const moved = [];
  const unchanged = [];

  (proposal.items || []).forEach((propItem, idx) => {
    const pNorm = normTitleKey(propItem.title);
    let match = null;
    if (propItem.backlogId) {
      match = openCurrent.find((c) => !matchedCurIds.has(c.id) && c.backlogId && c.backlogId === propItem.backlogId);
    }
    if (!match && pNorm) {
      match = openCurrent.find((c) => !matchedCurIds.has(c.id) && normTitleKey(c.title) === pNorm);
    }
    if (!match && pNorm && pNorm.length >= 10) {
      match = openCurrent.find((c) => {
        if (matchedCurIds.has(c.id)) return false;
        const cNorm = normTitleKey(c.title);
        return cNorm && (cNorm.includes(pNorm) || pNorm.includes(cNorm));
      });
    }

    if (match) {
      matchedCurIds.add(match.id);
      const dayChanged = match.d !== propItem.d;
      const timeChanged = String(match.timeLabel || '').trim() !== String(propItem.timeLabel || '').trim();
      const titleChanged = String(match.title || '').trim() !== String(propItem.title || '').trim();
      const estChanged = propItem.estMin > 0 && Number(match.estMin || 0) !== Number(propItem.estMin || 0);
      if (dayChanged || timeChanged || titleChanged || estChanged) {
        moved.push({
          diffId: `mov_${idx}_${match.id}`,
          type: 'moved',
          before: match,
          item: propItem,
          dayChanged,
          timeChanged,
          estChanged
        });
      } else {
        unchanged.push({ before: match, item: propItem });
      }
    } else {
      added.push({
        diffId: `add_${idx}`,
        type: 'added',
        item: propItem
      });
    }
  });

  const removed = [];
  for (const cur of openCurrent) {
    if (matchedCurIds.has(cur.id)) continue;
    if (replaceSet.has(cur.d)) {
      removed.push({
        diffId: `rem_${cur.id}`,
        type: 'removed',
        before: cur
      });
    }
  }

  return {
    added,
    moved,
    removed,
    unchanged,
    totalChanges: added.length + moved.length + removed.length
  };
}

export function applySelectedPlanDiff(currentWeekItems, proposal, disabledIds = new Set()) {
  if (!proposal) return { added: 0, moved: 0, removed: 0, reminders: 0, catalog: 0, rhythm: false };
  const diff = computePlanDiff(currentWeekItems, proposal);
  store.pushUndo('Gemini-Plan-Vergleich übernommen');

  const nowTs = Date.now();
  const calCatalog = store.getCalibratedTaskCatalog();
  let movedCnt = 0;
  let addedCnt = 0;
  let removedCnt = 0;

  for (const m of diff.moved) {
    if (disabledIds.has(m.diffId)) continue;
    const target = (store.state.checklist || []).find((x) => x.id === m.before.id);
    if (!target) continue;
    target.d = m.item.d;
    target.timeLabel = String(m.item.timeLabel || '').trim();
    target.title = m.item.title;
    target.kind = ['l', 'a', 'p'].includes(m.item.kind) ? m.item.kind : (target.kind || 'l');
    if (m.item.estMin > 0) target.estMin = m.item.estMin;
    if (m.item.catalogId) target.catalogId = m.item.catalogId;
    target.updatedAt = nowTs;
    movedCnt++;
  }

  for (const a of diff.added) {
    if (disabledIds.has(a.diffId)) continue;
    const validBacklogId = a.item.backlogId && (store.state.backlog || []).some((b) => b.id === a.item.backlogId)
      ? a.item.backlogId : '';
    const matchedCat = a.item.catalogId
      ? calCatalog.find((c) => c.id === a.item.catalogId)
      : store.matchCatalogItemForText(a.item.title, '', '');
    const resolvedCat = matchedCat ? calCatalog.find((c) => c.id === matchedCat.id) : null;
    store.state.checklist.push({
      id: `chk_${nowTs}_${Math.random().toString(36).slice(2, 6)}`,
      d: a.item.d,
      timeLabel: String(a.item.timeLabel || '').trim(),
      title: a.item.title,
      kind: ['l', 'a', 'p'].includes(a.item.kind) ? a.item.kind : 'l',
      estMin: a.item.estMin > 0 ? a.item.estMin : (resolvedCat ? resolvedCat.effectiveMin : 60),
      moduleId: '',
      backlogId: validBacklogId,
      catalogId: resolvedCat ? resolvedCat.id : '',
      done: false,
      source: 'ai',
      updatedAt: nowTs
    });
    addedCnt++;
  }

  const removeIdSet = new Set();
  for (const r of diff.removed) {
    if (disabledIds.has(r.diffId)) continue;
    removeIdSet.add(r.before.id);
    store.markDeleted(r.before.id);
    removedCnt++;
  }
  if (removeIdSet.size) {
    store.state.checklist = (store.state.checklist || []).filter((x) => !removeIdSet.has(x.id));
  }

  if (proposal.dayNotes && typeof proposal.dayNotes === 'object') {
    if (!store.state.dayNotes) store.state.dayNotes = {};
    for (const [dStr, note] of Object.entries(proposal.dayNotes)) {
      if (isValidIsoDate(dStr) && note) {
        store.state.dayNotes[dStr] = String(note).trim();
        store.touchMapKey('dayNotes', dStr);
      }
    }
  }

  let remCnt = 0;
  for (const txt of (proposal.reminders || [])) {
    const clean = String(txt || '').trim();
    if (!clean) continue;
    const exists = (store.state.reminders || []).some((x) => x.text.toLowerCase() === clean.toLowerCase());
    if (!exists) {
      store.state.reminders.push({
        id: `rem_${nowTs}_${Math.random().toString(36).slice(2, 5)}`,
        text: clean,
        date: '',
        done: false,
        updatedAt: nowTs
      });
      remCnt++;
    }
  }

  const catCnt = Array.isArray(proposal.newCatalogItems) && proposal.newCatalogItems.length
    ? store.addCatalogItemsFromAi(proposal.newCatalogItems, { save: false })
    : 0;

  let rhythm = false;
  if (proposal.suggestedRhythm) {
    store.state.ai.rhythmNotes = proposal.suggestedRhythm;
    store.state.aiPrefsUpdatedAt = nowTs;
    rhythm = true;
  }

  reconcileBacklogStatus();
  clearPendingPlanComparison();
  store.save();
  return { added: addedCnt, moved: movedCnt, removed: removedCnt, reminders: remCnt, catalog: catCnt, rhythm };
}

// ---------- Forensic 1–10 Daily Rating Script (for BOTH Gemini Pro & Direct API!) ----------

export function buildDailyRatingContext(nowDate = new Date()) {
  const todayStr = toDateStr(nowDate);
  const nowTimeStr = toTimeStr(nowDate);
  const wdIdx = parseDateStr(todayStr).getDay();
  const wdLabel = WEEKDAYS_DE[wdIdx];
  reconcileBacklogStatus({ todayStr });

  const stats = store.getOverallStats();
  const patterns = store.getPersonalPatterns(todayStr);
  const load7 = store.getLoadSummary7d(todayStr);
  const live = store.getLiveRatio(todayStr, nowDate);
  const caf = store.getCaffeineTodaySummary(nowDate);
  const anki = getAnkiLoadSummary();
  const todayBreak = store.getDayBreakdown(todayStr);
  const goal = store.getGoalForDay(todayStr);
  const isRest = store.isRestDay(todayStr);
  const lectures = getDayLectures(todayStr, nowDate);
  const calCatalog = store.getCalibratedTaskCatalog();
  const todayChecklist = getChecklistForDay(todayStr);

  // 1. Today's raw logged entries (with module, activity, partial, blockMin)
  const todayEntries = store.getEntriesForDate(todayStr).map((x) => {
    const mod = x.mod ? store.state.modules?.[x.mod] : null;
    return {
      uhrzeit: x.t || '',
      art: x.k === 'a' ? 'anki' : x.k === 'p' ? 'vorlesung_prod' : 'lernen',
      tagesStandOderDauerMin: Number(x.m) || 0,
      ...(x.blockMin ? { blockDauerMin: x.blockMin } : {}),
      ...(x.partial ? { teilfortschritt: true } : {}),
      ...(x.autoLecture ? { autoVorlesung: true } : {}),
      ...(mod ? { fach: mod.shortName } : (x.mod ? { fach: x.mod } : {})),
      ...(x.act ? { taetigkeit: x.act } : {}),
      ...(x.note ? { notiz: x.note } : {})
    };
  });

  // 2. Today's Anki revlog & historical 7d / 30d Anki averages
  const revByDay = store.state.anki?.reviewByDay || {};
  const todayRevMap = revByDay[todayStr] || {};
  let revTodaySec = 0;
  let revTodayCards = 0;
  const revTodayDecks = [];
  for (const [deckName, obj] of Object.entries(todayRevMap)) {
    const sec = Number(obj?.sec) || 0;
    const cards = Number(obj?.cards) || 0;
    revTodaySec += sec;
    revTodayCards += cards;
    if (sec > 0 || cards > 0) {
      revTodayDecks.push({ stapel: deckName, min: Math.round(sec / 60), karten: cards });
    }
  }
  const calcAnkiAvg = (daysBack) => {
    let sumMin = 0;
    for (let i = 1; i <= daysBack; i++) {
      sumMin += store.getDayBreakdown(addDays(todayStr, -i)).a;
    }
    return Math.round(sumMin / daysBack);
  };
  const ankiSyncedToday = Boolean(anki.lastSyncAt && toDateStr(new Date(anki.lastSyncAt)) === todayStr);
  const ankiDoneToday = store.isAnkiDoneDay(todayStr, anki.totalDue, { syncedToday: ankiSyncedToday });

  // 3. Today's tasks, partial progress, pulled-forward work & overdue items
  const doneTasks = todayChecklist.filter((c) => c.done).map((c) => ({
    titel: c.title,
    estMin: estimateChecklistItemMinutes(c, calCatalog),
    ...(c.loggedMin > 0 ? { geloggtMin: c.loggedMin } : {}),
    ...(c.pulledFromDate && c.pulledFromDate > todayStr ? { vorgezogenVon: c.pulledFromDate } : {})
  }));
  const partialOpenTasks = todayChecklist.filter((c) => !c.done && (Number(c.loggedMin) || 0) > 0).map((c) => ({
    titel: c.title,
    geloggtMin: Number(c.loggedMin) || 0,
    geschaetztGesamtMin: estimateChecklistItemMinutes(c, calCatalog)
  }));
  const untouchedOpenTasks = todayChecklist.filter((c) => !c.done && !(Number(c.loggedMin) > 0)).map((c) => ({
    titel: c.title,
    estMin: estimateChecklistItemMinutes(c, calCatalog),
    ...(c.timeLabel ? { zeitfenster: c.timeLabel } : {})
  }));
  const pulledToday = todayChecklist.filter((c) => c.pulledFromDate && c.pulledFromDate > todayStr);
  const boughtForwardMin = pulledToday.reduce((s, c) => s + (c.loggedMin > 0 ? c.loggedMin : estimateChecklistItemMinutes(c, calCatalog)), 0);
  const overdueCount = (store.state.checklist || []).filter((c) => !c.done && c.d < todayStr).length;

  // 4. Today's Uni hardness & exact matching historical capacity baseline
  const liveLectures = lectures.filter((l) => !l.cancelled && l.mode === 'live' && l.override !== 'skipped');
  const videoLectures = lectures.filter((l) => !l.cancelled && l.mode === 'video');
  const attendedLectures = lectures.filter((l) => !l.cancelled && l.attended);
  const liveCount = liveLectures.length;
  const uniBucket = liveCount === 0 ? '0_VL_frei' : liveCount <= 2 ? '1_bis_2_VL' : '3_plus_VL_hart';
  const comparableUniAvgMin = liveCount === 0
    ? patterns.capacityByUniLoad.freeDaysAvgMin
    : liveCount <= 2
      ? patterns.capacityByUniLoad.mediumUniAvgMin
      : patterns.capacityByUniLoad.heavyUniAvgMin;

  // 5. Last 7 days trajectory + 14-day wake avg + same weekday avg
  const last7Days = [];
  let sum6Learn = 0;
  for (let i = 6; i >= 0; i--) {
    const dStr = addDays(todayStr, -i);
    const b = store.getDayBreakdown(dStr);
    const dCaf = (store.state.cf || []).filter((x) => x.d === dStr).reduce((s, x) => s + (Number(x.mg) || 0), 0);
    if (i > 0) sum6Learn += b.learnTotal;
    last7Days.push({
      d: dStr,
      wd: WEEKDAYS_DE[parseDateStr(dStr).getDay()],
      lernenGesamtMin: b.learnTotal,
      davonAnkiMin: b.a,
      vorlesungProdMin: b.p,
      aufgewacht: store.state.w?.[dStr] || '',
      koffeinMg: dCaf,
      ruhetag: store.isRestDay(dStr)
    });
  }
  const avgPrev6DaysMin = Math.round(sum6Learn / 6);

  const wakeMins14 = [];
  for (let i = 1; i <= 14; i++) {
    const w = store.state.w?.[addDays(todayStr, -i)];
    if (w) wakeMins14.push(timeToMin(w));
  }
  const avgWake14Str = wakeMins14.length
    ? minToTime(Math.round(wakeMins14.reduce((a, b) => a + b, 0) / wakeMins14.length))
    : '';

  const sameWeekdayEntry = stats.weekdayAvgs?.[wdIdx];
  const sameWeekdayAvgMin = sameWeekdayEntry ? Math.round(sameWeekdayEntry.avg || 0) : 0;

  const subjectBalance = store.getSubjectBalance();

  return {
    bewertungsZeitpunkt: {
      datum: todayStr,
      wochentag: wdLabel,
      aktuelleUhrzeit: nowTimeStr,
      energieModus: store.state.ai.energyMode || 'normal',
      istRuhetag: isRest,
      tageszielMindestMin: goal,
      zielErreichtProzent: goal > 0 ? Math.round((todayBreak.learnTotal / goal) * 100) : 100
    },
    heutigeLeistung: {
      lernenOhneAnkiMin: todayBreak.l,
      ankiMin: todayBreak.a,
      lernenGesamtMin: todayBreak.learnTotal,
      vorlesungUndProdMin: todayBreak.p,
      gesamtInklUniMin: todayBreak.total,
      einzelneEintraegeHeute: todayEntries
    },
    ankiHeuteVsSonst: {
      heuteAbgehakt: ankiDoneToday,
      heuteSynced: ankiSyncedToday,
      revlogMinHeute: Math.round(revTodaySec / 60),
      revlogKartenHeute: revTodayCards,
      revlogNachStapelHeute: revTodayDecks,
      nochFaellig: {
        neuBlau: anki.totalNew,
        lernenRot: anki.totalLearn,
        reviewGruen: anki.totalReview,
        gesamt: anki.totalDue,
        restZeitGeschaetztMin: anki.estMinutes
      },
      schnittAnki7TageMin: calcAnkiAvg(7),
      schnittAnki30TageMin: calcAnkiAvg(30),
      echtesAntwortTempo: store.state.anki?.paceStats || null
    },
    aufgabenUndVorarbeitenHeute: {
      erledigtAnzahl: doneTasks.length,
      erledigtListe: doneTasks,
      teilbearbeitetMitPlusZeit: partialOpenTasks,
      nochOffenHeuteAnzahl: untouchedOpenTasks.length,
      nochOffenHeuteListe: untouchedOpenTasks,
      heuteVorgezogenAnzahl: pulledToday.length,
      heuteVorgezogenMin: boughtForwardMin,
      ueberfaelligeOffeneAufgaben: overdueCount,
      offenerRueckstandAnzahl: (store.state.backlog || []).filter((b) => b.status === 'open' || b.status === 'overdue').length
    },
    uniHaerteHeute: {
      kategorie: uniBucket,
      liveTermineAnzahl: liveCount,
      geplanteLiveUniMin: liveLectures.reduce((s, l) => s + l.durationMin, 0),
      besuchteUniMin: attendedLectures.reduce((s, l) => s + l.durationMin, 0),
      videoTermineHeute: videoLectures.map((l) => `${l.shortName} (${l.start}–${l.end})`),
      liveTermineListe: liveLectures.map((l) => ({
        fach: l.shortName,
        zeit: `${l.start}–${l.end}`,
        typ: l.effectiveType,
        besucht: l.attended,
        vorbei: l.endedToday
      }))
    },
    bioRhythmusQuoteUndKoffein: {
      aufgewachtUm: store.state.w?.[todayStr] || '',
      aufwachSchnittLetzte14Tage: avgWake14Str,
      geplanteEinschlafzeit: store.getSleepTimeStr(todayStr),
      liveWachzeitQuote: live.hasWake ? {
        bisherWachMin: Math.round(live.span.elapsedMin),
        lernenQuoteAktuellPct: Number(live.learnPct.toFixed(1)),
        gesamtInklUniQuoteAktuellPct: Number(live.bothPct.toFixed(1)),
        prognoseTagesendeLernenPct: Number(live.endLearnPct.toFixed(1)),
        prognoseTagesendeGesamtPct: Number(live.endBothPct.toFixed(1)),
        historischerLernenQuoteSchnittPct: Number((stats.wakeStats?.learnQuote || 0).toFixed(1)),
        historischerGesamtQuoteSchnittPct: Number((stats.wakeStats?.bothQuote || 0).toFixed(1))
      } : null,
      koffeinHeute: {
        heuteMg: caf.todayMg,
        tagesLimitMg: store.state.cl || 400,
        aktuellImKoerperMg: Math.round(caf.currentMg),
        restZurSchlafenszeitMg: Math.round(caf.sleepMg),
        unter50MgAb: caf.under50Str,
        historischerSchnittAnKoffeinTagenMg: Math.round(stats.cafStats?.cafAvgOnDays || 0),
        eintraegeHeute: (store.state.cf || []).filter((x) => x.d === todayStr).map((x) => ({ t: x.t, mg: x.mg, n: x.n }))
      }
    },
    historischerMassstab: {
      vergleichGleicheUniLastAvgMin: comparableUniAvgMin,
      vergleichGleicherWochentagAvgMin: sameWeekdayAvgMin,
      schnittLetzte6VortageMin: avgPrev6DaysMin,
      schnitt30TageMin: Math.round(stats.avg30 || 0),
      schnittAktiveTageMin: Math.round(stats.avgActive || 0),
      medianAktiveTageMin: Math.round(stats.median || 0),
      rekordTag: stats.recordDay,
      aktuelleSerieTage: stats.streaks?.current || 0,
      laengsteSerieTage: stats.streaks?.longest || 0,
      zielQuoteProzent: Math.round(stats.goalRate || 0),
      belastung7TageStunden: Number(load7.total7Hours.toFixed(1)),
      tageOhnePauseInFolge: load7.consecutiveDays,
      letzte7TageVerlauf: last7Days,
      fachBalanceGesamt: subjectBalance.slice(0, 8).map((s) => ({
        fach: s.subject,
        lernenMin: s.learnMin,
        ankiOffen: s.ankiTotal,
        offenerRueckstand: s.openBacklog
      }))
    }
  };
}

export function buildDailyRatingInstruction() {
  return `Du bist ein forensischer, ehrlicher und fairer Performance-Coach für einen Maschinenbau-Studenten am KIT.
Antworte auf Deutsch, direkt, ohne Emojis und ohne leere Motivationsfloskeln.

AUFGABE: Bewerte den HEUTIGEN TAG auf einer kalibrierten Skala von 1.0 bis 10.0 anhand ALLER echten Daten aus dem JSON – explizit IM VERGLEICH zu seinen historischen Vergleichswerten!

KALIBRIERTE SKALA (halte dich streng daran, kein Gefälligkeits-Rating!):
- 1.0–3.0: Klarer Durchhänger / Prokrastination trotz freier Zeit, kaum oder kein Output (ohne Ruhetag/Überlastung).
- 3.5–4.9: Unter eigenem Schnitt für diese Uni-Last, spürbare Lücken bei Kernaufgaben oder Ankis.
- 5.0–6.4: Solider Normaltag — entspricht ungefähr dem eigenen Schnitt bei gleicher Uni-Last ("vergleichGleicheUniLastAvgMin").
- 6.5–7.9: Starker, überdurchschnittlicher Tag — klar über dem eigenen Vergleichsschnitt, gute Tiefe/Vorarbeiten oder starke Leistung trotz harter Uni-Last.
- 8.0–9.0: Sehr starker Fokustag — deutlich über eigenem Schnitt + saubere Umsetzung + gute Balance ohne Raubbau.
- 9.1–10.0: Ausnahmetag (nahe Rekord/Spitzenniveau, hoher Fokus-Anteil, Ankis & Kernfächer sauber abgedeckt).

WICHTIGE FAIRNESS-REGELN:
1. Berücksichtige die "aktuelleUhrzeit"! Wenn es erst 13:00 oder 15:00 ist, bewerte den bisherigen Zwischenstand fair gemessen an der bisherigen Wachzeit ("liveWachzeitQuote") und mach klar, wie der Tag noch auf 8+ gehoben werden kann.
2. Vergleiche IMMER gegen "vergleichGleicheUniLastAvgMin" (0 VL vs. 1–2 VL vs. 3+ VL), "vergleichGleicherWochentagAvgMin", "schnitt30TageMin" und die letzten 7 Tage! 2 h Lernen nach 4,5 h Live-Uni sind deutlich stärker als 2 h an einem komplett freien Tag.
3. Berücksichtige Teilfortschritte ("teilbearbeitetMitPlusZeit"), vorgezogene Aufgaben ("heuteVorgezogenMin") und echte Anki-Karten ("revlogKartenHeute").
4. Prüfe Bio-Signale ehrlich: spätes Aufwachen vs. 14T-Schnitt, Koffein zur Schlafenszeit ("restZurSchlafenszeitMg" > 70 mg ist ein echtes Schlaf-Risiko!), und Ermüdungsschutz ("belastung7TageStunden" >= 34 h oder "tageOhnePauseInFolge" >= 7 → ein moderater Tag oder Ruhetag ist klug, kein Versagen!).

AUSGABEFORMAT:
1. Kurzes, prägnantes Urteil (max. 12–16 Zeilen Fließtext/Stichpunkte mit konkreten Zahlenvergleichen).
2. Hänge am Ende EXAKT diesen JSON-Block an, damit die App deine Bewertung als Score-Karte anzeigen kann:
\`\`\`json
{
  "dailyRating": {
    "score": 7.6,
    "verdict": "Kurzes 4-7 Wort Urteil",
    "comparisonSummary": "1 Satz Zahlenvergleich (z. B. +42 min über deinem 2-VL-Schnitt, Wachzeit-Quote 28 % vs. 21 % Schnitt)",
    "strengths": [
      "Konkrete Stärke 1 mit Zahl",
      "Konkrete Stärke 2 mit Zahl"
    ],
    "gaps": [
      "Konkrete Lücke / Risiko 1 (z. B. Koffein, offene Pflicht, Fach-Balance)"
    ],
    "nextStep": "1 konkreter, realistischer Hebel für heute Abend oder morgen früh"
  }
}
\`\`\``;
}

export function buildDailyRatingBridgePrompt(extraNote = '') {
  const ctx = buildDailyRatingContext(new Date());
  return `${buildDailyRatingInstruction()}

---
ALLE HEUTIGEN & HISTORISCHEN DATEN (JSON):
${JSON.stringify(ctx, null, 2)}

---
AUFTRAG:
Bewerte meinen heutigen Tag ehrlich von 1 bis 10 im Vergleich zu meinen sonstigen Tagen (gleiche Uni-Last, Wochentag, 7T/30T-Schnitt, Anki, Vorarbeiten, Wachzeit-Quote, Koffein & Belastung).${extraNote ? `\nZusatz-Kontext von mir: ${extraNote}` : ''}`;
}

export function extractDailyRatingFromReply(text) {
  if (!text) return null;
  for (const jsonStr of extractAllJsonBlocks(text)) {
    try {
      const parsed = JSON.parse(jsonStr);
      const r = parsed?.dailyRating || (parsed && typeof parsed.score === 'number' ? parsed : null);
      if (r && Number.isFinite(Number(r.score))) {
        const score = Math.max(1, Math.min(10, Math.round(Number(r.score) * 10) / 10));
        return {
          score,
          verdict: String(r.verdict || '').trim() || (score >= 8 ? 'Sehr starker Tag' : score >= 6.5 ? 'Starker Tag' : score >= 5 ? 'Solider Normaltag' : 'Ausbaufähiger Tag'),
          comparisonSummary: String(r.comparisonSummary || '').trim(),
          strengths: Array.isArray(r.strengths) ? r.strengths.map((s) => String(s || '').trim()).filter(Boolean) : [],
          gaps: Array.isArray(r.gaps) ? r.gaps.map((s) => String(s || '').trim()).filter(Boolean) : [],
          nextStep: String(r.nextStep || '').trim(),
          rawDisplayText: stripJsonBlock(text)
        };
      }
    } catch { /* try next block */ }
  }
  const m = /\b(10(?:[.,]0)?|[1-9](?:[.,]\d)?)\s*\/\s*10\b/.exec(text);
  if (m) {
    const score = Math.max(1, Math.min(10, Math.round(Number(m[1].replace(',', '.')) * 10) / 10));
    return {
      score,
      verdict: score >= 8 ? 'Sehr starker Tag' : score >= 6.5 ? 'Starker Tag' : score >= 5 ? 'Solider Normaltag' : 'Ausbaufähiger Tag',
      comparisonSummary: '',
      strengths: [],
      gaps: [],
      nextStep: '',
      rawDisplayText: stripJsonBlock(text) || text.trim()
    };
  }
  return null;
}

export async function runDailyRating(extraNote = '') {
  const apiKey = (store.state.ai.apiKey || '').replace(/\s+/g, '');
  if (!apiKey) {
    throw new Error('Kein Gemini API-Key hinterlegt. Nutze oben „Heute bewerten (1–10)“ für Gemini Pro!');
  }
  const ctx = buildDailyRatingContext(new Date());
  const sys = buildDailyRatingInstruction();
  const contents = [{
    role: 'user',
    parts: [{
      text: `Heutige & historische Daten:\n${JSON.stringify(ctx)}\n\nBewerte meinen heutigen Tag ehrlich von 1 bis 10 im Vergleich zu meinen sonstigen Tagen.${extraNote ? `\nZusatz-Kontext: ${extraNote}` : ''}`
    }]
  }];

  const preferred = store.state.ai.model || 'gemini-2.5-flash';
  const result = await callGeminiWithFallback({ apiKey, preferred, contents, systemInstruction: sys });
  const rating = extractDailyRatingFromReply(result.text);
  return {
    rawText: result.text,
    displayText: stripJsonBlock(result.text) || result.text,
    rating,
    modelUsed: result.modelUsed,
    usedFallback: result.modelUsed !== preferred
  };
}
