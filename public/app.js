// L'interface ne calcule rien d'elle-même : elle lit l'état publié par le serveur (/api/events)
// et le met en forme. Chaque zone n'est réécrite que si son contenu change.

const app = document.getElementById('app');
const statusEl = document.getElementById('status');
const navEl = document.getElementById('nav');
const toastEl = document.getElementById('toast');
const API = `${location.origin}/v1`;

let state = null;
let live = null;
let catalog = [];
let benchMarks = null;
const benchMarksOf = () => JSON.stringify(Object.values(state.profiles ?? {}).map((p) => [p.iq?.at, p.bench?.winner?.tps, p.tuning?.context]));
let view = 'home';
let doc = { text: '', at: null };
let piSystem = { text: null, file: '' };
let ketchTest = null;
let access = null;  // clés API et réseau local (/api/access)
let newKey = null;  // la clé tout juste créée : affichée une seule fois
const approvalsEl = document.getElementById('approvals');
const baseTitle = document.title;

document.querySelector('#endpoint .endpoint-v').textContent = API.replace('http://', '');
document.getElementById('endpoint').addEventListener('click', () => copy(API, 'Adresse de l’API copiée'));

// ── Utilitaires ────────────────────────────────────────────
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fr = (value, digits = 0) => Number(value).toLocaleString('fr-FR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const gb = (bytes) => `${fr(bytes / 1e9, bytes >= 1e11 ? 0 : 1)} Go`;
const rate = (bps) => (bps >= 1e6 ? `${fr(bps / 1e6)} Mo/s` : `${fr(bps / 1e3)} ko/s`);
const kTokens = (tokens) => `${Math.round(tokens / 1024)}k`;
const clock = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
function duration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return `${Math.ceil(seconds)} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${Math.floor(seconds / 3600)} h ${String(Math.round((seconds % 3600) / 60)).padStart(2, '0')}`;
}
const modelOf = (id) => catalog.find((m) => m.id === id);
const verdictOf = (id) => state.plan?.verdicts?.find((v) => v.id === id);
// Note globale (mesurée ou estimée) et, pour la cible, pourquoi elle passe devant un modèle plus intelligent.
const ratingFact = (id) => { const v = verdictOf(id); return v?.rating != null ? `<div class="fact" title="Intelligence 60 % · taille 10 % · vitesse 15 % · contexte 15 %"><b>${v.rating}</b>note globale${v.ratingMeasured ? '' : ' estimée'}</div>` : ''; };
const whyTarget = (id) => (state.plan?.targetWhy && state.plan.targetModel === id ? `<p class="why">${esc(state.plan.targetWhy)}</p>` : '');
const moeOf = (model) => Boolean(model?.rating?.moe ?? (model?.sparse || model?.moe));
const nameOf = (id) => modelOf(id)?.name ?? id;
const iqOf = (id) => { const v = verdictOf(id); return { value: v?.intelligence ?? modelOf(id)?.quality ?? null, tested: Boolean(v?.tested) }; };
// Même règle que le serveur : la meilleure note globale parmi les modèles installés, autre que celui en cause, qui savent manier des outils.
const ratingOf = (id) => modelOf(id)?.rating?.score ?? state.profiles[id].iq.score * 0.6;
const helperFor = (failedId) => Object.entries(state.profiles ?? {})
  .filter(([id, p]) => id !== failedId && state.models[id]?.installedAt && p.iq?.version === IQ_VERSION && p.iq.categories.outils.ratio >= 0.4)
  .sort(([a], [b]) => ratingOf(b) - ratingOf(a))[0]?.[0] ?? null;
// Même version que src/iq-test.mjs : les résultats d'un ancien banc sont à refaire.
const IQ_VERSION = 5; // = IQ_VERSION de src/iq-test.mjs (vérifié par tests/iq-test.test.mjs)
// La note va jusqu'à 150 : 125 au test, puis 25 en finale (un projet à réparer, palier expert partout).
const IQ_MAX = 150;
const finalPending = (id) => { const iq = iqResult(id); return Boolean(iq && !iq.final && Object.values(iq.categories).every((c) => c.level === 'expert')); };
const iqResult = (id) => (state.profiles[id]?.iq?.version === IQ_VERSION ? state.profiles[id].iq : null);
// Les cinq domaines du banc d'intelligence : [clé, nom, poids dans la note].
const CATS = [['outils', 'Outils', 35], ['code', 'Code', 25], ['raisonnement', 'Raisonnement', 20], ['contexte', 'Long contexte', 10], ['honnetete', 'Honnêteté', 10]];
// Un modèle peut être meilleur généraliste et un autre meilleur sur une tâche : pour chaque
// domaine, le modèle testé qui devance strictement tous les autres (pas de badge à égalité).
function domainLeaders() {
  const tested = Object.keys(state.profiles ?? {}).filter((id) => state.models[id]?.installedAt && iqResult(id) && modelOf(id));
  const leaders = {};
  if (tested.length < 2) return leaders;
  for (const [key, label] of CATS) {
    const ranked = tested.map((id) => [id, iqResult(id).categories[key]?.points ?? 0]).sort((a, b) => b[1] - a[1]);
    if (ranked[0][1] > ranked[1][1]) (leaders[ranked[0][0]] ??= []).push(label);
  }
  return leaders;
}
function domainStrip(id) {
  const iq = iqResult(id);
  if (!iq) return '';
  return `<div class="domains" title="Banc d’intelligence par domaine (le poids dans la note entre parenthèses)">${CATS.map(([key, label, weight]) => {
    const points = iq.categories[key]?.points ?? 0;
    return `<div class="dom" title="${label} (${weight} %) : ${points}/125${points > 100 ? ' (palier expert)' : ''}"><div class="top"><span>${label}</span><b>${points}</b></div><div class="bar"><i style="width:${points / 1.25}%"></i></div></div>`;
  }).join('')}</div>`;
}
const clientOf = (ua = '') => (/^pi/i.test(ua) ? 'pi agent' : ua.includes('harn') ? 'Harn' : ua.split(/[/ (]/)[0] || 'client');

const icon = {
  heart: '<svg viewBox="0 0 16 16" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M8 13.8S1.8 10.2 1.8 5.9A3.2 3.2 0 0 1 8 4.4a3.2 3.2 0 0 1 6.2 1.5C14.2 10.2 8 13.8 8 13.8z"/></svg>',
  eye: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>',
  trash: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v4.5M9.2 6.5v4.5"/></svg>',
  check: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5l3 3 6-7"/></svg>',
  cross: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  minus: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 8h8"/></svg>',
  terminal: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M6 8l2.5 2L6 12M10.5 12.5h3.5"/></svg>',
  power: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M10 2.8v6.4"/><path d="M5.6 5.4a6.5 6.5 0 1 0 8.8 0"/></svg>',
  copy: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/></svg>',
  bolt: '<svg viewBox="0 0 20 20" fill="currentColor"><path d="M11.3 1.8 3.8 11.2h5l-1 7 7.4-9.4h-5z"/></svg>',
  alert: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3 2.5 16.5h15z"/><path d="M10 8.5v3.5M10 14.5v.01"/></svg>',
  info: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10" cy="10" r="7.5"/><path d="M10 9v4.5M10 6.5v.01"/></svg>',
};

function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(toast.timer);
  // Le temps de lire : ~60 ms par caractère, 2,4 s au moins.
  toast.timer = setTimeout(() => toastEl.classList.remove('show'), Math.max(2400, String(message).length * 60));
}
async function copy(text, message) {
  try { await navigator.clipboard.writeText(text); toast(message); } catch { toast(text); }
}
async function post(path, body) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? `Erreur ${response.status}`);
  return payload;
}

const regions = new Map();
function paint(id, html) {
  const el = document.getElementById(id);
  if (!el || regions.get(id) === html) return;
  regions.set(id, html);
  el.innerHTML = html;
}
function mount(name, html) {
  if (app.dataset.view === name) return false;
  app.dataset.view = name;
  regions.clear();
  app.innerHTML = html;
  return true;
}

function downloadsFor(prefix) {
  return Object.entries(state.downloads ?? {}).filter(([id]) => id.startsWith(prefix)).map(([, d]) => d);
}
function progressBlock(items) {
  if (!items.length) return '';
  return `<div class="progress">${items.map((d) => {
    const pct = d.total ? Math.min(100, (d.received / d.total) * 100) : 0;
    const eta = d.speed > 0 && d.total ? (d.total - d.received) / d.speed : null;
    const right = d.done ? 'terminé' : d.paused ? 'en pause' : `${d.speed ? rate(d.speed) : '…'}${eta ? ` · reste ${duration(eta)}` : ''}`;
    return `<div class="file-row"><div class="name">${esc(d.label)}</div>
      <div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div>
      <div class="progress-meta"><span class="num">${d.total ? `${gb(d.received)} / ${gb(d.total)}` : gb(d.received)}</span><span>${right}</span></div></div>`;
  }).join('')}</div>`;
}

// Actions lancées mais pas encore visibles dans l'état du serveur : le clic a une réponse
// immédiate (carte en « Lancement… », panneau « En cours »), et un second clic ne relance rien.
const pending = new Map(); // clé → { label, since, model?, known? }
const PENDING_MAX_MS = 90_000;
const busyModels = () => Object.keys(state.models).filter((id) => { const m = state.models[id]; return m.phase || m.installing || m.tuning || m.waitingGpu; });
function settlePending() {
  for (const [key, job] of pending) {
    const started = job.model && busyModels().includes(job.model);
    const appeared = job.known && busyModels().some((id) => !job.known.has(id));
    if (started || appeared || Date.now() - job.since > PENDING_MAX_MS) pending.delete(key);
  }
}

// Ce que Harn télécharge lui-même pour un modèle. L'archive du moteur Strata n'y compte que tant
// qu'elle arrive : une fois reçue, ses 14 Mo afficheraient « 100 % » pendant que Strata tire 70 Go.
function downloadItems(id) {
  const engine = modelOf(id)?.engine;
  const runtime = ['strata', 'hyperqwen'].includes(engine) ? downloadsFor(`runtime:${engine}`).filter((d) => !d.done) : [];
  return downloadsFor(`model:${id}`).concat(runtime).filter((d) => d.total);
}
// Dernière ligne lisible du journal d'un installeur (codes de terminal et retours chariot retirés).
function installerLine(log) {
  const lines = String(log ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean);
  return lines.at(-1)?.slice(0, 160) ?? null;
}

// Le modèle qui tient la carte en ce moment (banc, test ou analyse en cours).
const busyName = () => { const id = busyModels().find((m) => !state.models[m].waitingGpu && state.models[m].phase && state.models[m].phase !== 'download'); return id ? nameOf(id) : null; };

// Panneau « En cours » : les actions longues, sur toutes les vues, avec leur avancement.
const tasksEl = document.getElementById('tasks');
let tasksOpen = true;
function renderTasks() {
  if (!state) return;
  settlePending();
  const rows = [];
  for (const id of busyModels()) {
    const entry = state.models[id];
    const phase = entry.phase ?? (entry.installing ? 'download' : entry.tuning ? 'tune' : null);
    // Un banc ou un test relancé à la main, en file derrière une autre tâche.
    if (!phase) { rows.push({ key: id, title: nameOf(id), step: 'En file', detail: `En attente de la carte graphique${busyName() ? ` (${busyName()} passe avant)` : ''}`, pct: null }); continue; }
    const step = Math.max(0, PHASES.findIndex(([key]) => key === phase));
    let pct = null;
    let detail = PHASES[step][2];
    if (phase === 'download') {
      const items = downloadItems(id);
      const total = items.reduce((sum, d) => sum + d.total, 0);
      if (items.some((d) => !d.done)) {
        const received = items.reduce((sum, d) => sum + Math.min(d.received, d.total), 0);
        const speed = items.reduce((sum, d) => sum + (d.done ? 0 : d.speed ?? 0), 0);
        pct = (received / total) * 100;
        detail = `${gb(received)} / ${gb(total)}${speed ? ` · ${rate(speed)} · reste ${duration((total - received) / speed)}` : ''}`;
      } else {
        // Rien (ou plus rien) que Harn télécharge lui-même : Strata tire le modèle avec son
        // propre installeur. On montre sa dernière ligne, et son pourcentage s'il en donne un.
        const line = installerLine(entry.log);
        const shown = line?.match(/(\d{1,3}(?:[.,]\d+)?)\s?%/);
        if (shown && Number.parseFloat(shown[1].replace(',', '.')) <= 100) pct = Number.parseFloat(shown[1].replace(',', '.'));
        detail = line ?? entry.phaseDetail ?? entry.detail ?? 'Préparation…';
      }
    } else if (phase === 'tune') detail = entry.tuneDetail ?? 'Chargement du modèle';
    else if (phase === 'iq') detail = state.profiles[id]?.iqRunning ?? 'Préparation';
    // Une seule tâche à la fois sur la carte : les autres attendent leur tour.
    if (entry.waitingGpu && phase !== 'download') { detail = `En attente de la carte graphique${busyName() ? ` (${busyName()} passe avant)` : ''}`; pct = null; }
    // Le nom seul ne suffit pas : plusieurs variantes d'un même modèle peuvent coexister.
    const variant = modelOf(id)?.variant?.split(' · ').find((part) => /\d/.test(part));
    rows.push({ key: id, title: variant ? `${nameOf(id)} · ${variant}` : nameOf(id), step: `Étape ${step + 1}/4 · ${PHASES[step][1]}`, detail, pct });
  }
  for (const [id, profile] of Object.entries(state.profiles ?? {})) {
    if (profile.iqRunning && !busyModels().includes(id)) rows.push({ key: `iq:${id}`, title: nameOf(id), step: 'Intelligence', detail: profile.iqRunning, pct: null });
  }
  for (const [key, job] of pending) rows.push({ key: `pending:${key}`, title: job.label, step: 'Lancement', detail: 'Demande prise en compte…', pct: null });
  if (!rows.length) { tasksEl.replaceChildren(); return; }
  // Mise à jour sur place : l'état arrive plusieurs fois par seconde pendant un téléchargement.
  // Reconstruire le panneau relancerait ses animations à chaque fois (clignotement).
  let panel = tasksEl.querySelector('.tasks');
  if (!panel) {
    tasksEl.innerHTML = `<section class="card tasks" aria-label="Actions en cours">
      <button class="tasks-head" type="button" data-task="toggle"><span class="dot live"></span><b>En cours</b><span class="count"></span><span class="chev"></span></button>
      <ul></ul>
    </section>`;
    panel = tasksEl.querySelector('.tasks');
  }
  const set = (el, value) => { if (el.textContent !== value) el.textContent = value; };
  set(panel.querySelector('.count'), String(rows.length));
  set(panel.querySelector('.chev'), tasksOpen ? 'Réduire' : 'Afficher');
  panel.querySelector('.tasks-head').setAttribute('aria-expanded', String(tasksOpen));
  const list = panel.querySelector('ul');
  list.hidden = !tasksOpen;
  const seen = new Set();
  for (const r of rows) {
    seen.add(r.key);
    let li = [...list.children].find((item) => item.dataset.key === r.key);
    if (!li) {
      li = document.createElement('li');
      li.dataset.key = r.key;
      li.innerHTML = `<button type="button" data-task="go" title="Voir dans Modèles">
        <span class="t-top"><span class="t-name"></span><span class="t-step"></span></span>
        <span class="bar"><i></i></span>
        <span class="t-detail"><b></b><span></span></span>
      </button>`;
      list.append(li);
    }
    set(li.querySelector('.t-name'), r.title);
    set(li.querySelector('.t-step'), r.step);
    const bar = li.querySelector('.bar');
    bar.classList.toggle('indeterminate', r.pct === null);
    const width = r.pct === null ? '' : `${r.pct.toFixed(1)}%`;
    if (bar.firstElementChild.style.width !== width) bar.firstElementChild.style.width = width;
    set(li.querySelector('.t-detail b'), r.pct === null ? '' : `${fr(r.pct)} % · `);
    set(li.querySelector('.t-detail span'), r.detail);
  }
  for (const item of [...list.children]) if (!seen.has(item.dataset.key)) item.remove();
}
tasksEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-task]');
  if (!button) return;
  if (button.dataset.task === 'toggle') { tasksOpen = !tasksOpen; renderTasks(); }
  if (button.dataset.task === 'go' && view !== 'onboard') go('models');
});

// L'avancement d'une installation : les quatre étapes, la courante en avant, et ce qu'elle fait.
const PHASES = [
  ['download', 'Téléchargement', 'Téléchargement des fichiers'],
  ['tune', 'Réglages', 'Recherche des meilleurs réglages'],
  ['iq', 'Intelligence', 'Test de l’intelligence'],
  ['analysis', 'Analyse', 'Analyse des mesures par l’IA locale'],
];
function phaseBlock(id) {
  const entry = state.models[id] ?? {};
  const phase = entry.phase ?? (entry.installing || pending.has(id) ? 'download' : entry.tuning ? 'tune' : null);
  if (!phase) return '';
  const current = PHASES.findIndex(([key]) => key === phase);
  let detail = '';
  if (phase === 'download') {
    const items = downloadItems(id).filter((d) => !d.done);
    detail = progressBlock(items) || `<span class="phase-detail">${esc(installerLine(entry.log) ?? entry.phaseDetail ?? entry.detail ?? 'Préparation…')}</span>`;
  } else {
    const text = phase === 'tune' ? (entry.tuneDetail ?? 'Chargement du modèle') : phase === 'iq' ? (state.profiles[id]?.iqRunning ?? 'Préparation') : 'L’IA locale relit ses mesures et l’écrit dans le carnet';
    detail = `<span class="phase-detail">${esc(text)}</span>`;
  }
  return `<div class="phases">
    <ol>${PHASES.map(([, short], i) => `<li class="${i < current ? 'done' : i === current ? 'now' : ''}">${i < current ? icon.check : `<b>${i + 1}</b>`}${short}</li>`).join('')}</ol>
    <div class="phase-now"><span class="dot"></span>Étape ${current + 1}/4 · ${PHASES[current][2]}</div>
    ${detail}
  </div>`;
}

// Le moteur qui sert le modèle actif (llamAmpere ou llama.cpp officiel), avec sa version.
function engineLabel() {
  const tuning = state.profiles?.[state.active?.modelId]?.tuning;
  const runtimes = state.runtimes ?? {};
  const kind = tuning?.fork ?? 'llama';
  const runtime = runtimes[`${kind}-${tuning?.backend ?? state.plan?.backend?.id}`] ?? Object.values(runtimes).find((r) => r.kind === kind);
  const known = { llama: 'llama.cpp', prism: 'llama.cpp Prism', llamampere: 'llamAmpere' };
  return `${runtime?.label ?? known[kind] ?? kind} ${runtime?.tag ?? ''}`.trim();
}

const STAGE = { 'Départ': 'Point de départ', 'Spéculation MTP': 'Anticipation', 'DFlash2': 'Brouillon', 'KV en profondeur': 'Mémoire de contexte', 'Flash Attention': 'Attention', 'Backend': 'Moteur', 'Strata': 'Strata', 'Réglages Strata': 'Point de départ', 'Réglages HyperQwen': 'Point de départ', 'HyperQwen': 'Anticipation', 'Gemma Challenge': 'Point de départ' };
const stageOf = (arm) => STAGE[arm.stage] ?? (arm.stage?.startsWith('Moteur ') ? 'Moteur' : arm.stage) ?? '';

// Les réglages en mots simples ; le libellé technique reste visible en second plan.
function plainArm(arm) {
  const label = arm.label ?? '';
  const mtp = label.match(/MTP(\d)/);
  if (arm.stage === 'KV en profondeur') {
    const kv = label.match(/KV (\S+)/)?.[1];
    return `Mémoire de contexte ${kv === 'f16' ? '16' : kv === 'q4_0' ? '4' : '8'} bits`;
  }
  if (/DFlash2/.test(label)) return 'Brouillon DFlash2';
  if (arm.stage === 'Flash Attention') return 'Sans Flash Attention';
  if (arm.stage === 'Backend') return `Moteur ${label.split(' · ').pop()}`;
  if (mtp) return `Anticipe ${mtp[1]} token${mtp[1] > 1 ? 's' : ''}`;
  return label;
}

// ── Markdown minimal pour le carnet ────────────────────────
function inline(text) {
  return esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (m, t, u) => (/^https?:/.test(u) ? `<a href="${u}" target="_blank" rel="noopener">${t}</a>` : t));
}
function markdown(source) {
  const lines = source.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    const heading = line.match(/^(#{1,4})\s+(.*)/);
    if (heading) { const level = Math.min(3, heading[1].length); out.push(`<h${level}>${inline(heading[2])}</h${level}>`); i += 1; continue; }
    if (line.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) { rows.push(lines[i]); i += 1; }
      const cells = (row) => row.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const body = rows.filter((row, n) => n !== 1 || !/^[\s|:-]+$/.test(row));
      out.push(`<div class="table"><table><thead><tr>${cells(body[0]).map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.slice(1).map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s/.test(lines[i])) { items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s/, '')); i += 1; }
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    if (line.startsWith('>')) {
      const quote = [];
      while (i < lines.length && lines[i].startsWith('>')) { quote.push(lines[i].replace(/^>\s?/, '')); i += 1; }
      out.push(`<blockquote>${inline(quote.join(' '))}</blockquote>`);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\||>|\s*([-*]|\d+\.)\s)/.test(lines[i])) { para.push(lines[i]); i += 1; }
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('');
}

// ── Apparence ──────────────────────────────────────────────
const themes = window.HarnThemes;
const css = (font) => String(font).replaceAll('"', "'");

function themePicker() {
  const base = themes.THEMES.signal.fonts;
  const card = ([id, theme]) => {
    const p = themes.preview(id);
    const f = { ...base, ...theme.fonts };
    return `<button class="skin ${themes.skin === id ? 'on' : ''}" data-skin="${id}" style="background:${p.surface};color:${p.text};border-color:${p.line}">
      <span class="aa" style="font-family:${css(f.display)};font-weight:${f.weight};letter-spacing:${f.tracking}">Aa <span style="font-family:${css(f.figures)};color:${p.signal}">76</span></span>
      <span class="meta"><span class="name" style="font-family:${css(f.sans)}">${esc(theme.name)}</span><span class="dots"><i style="background:${p.signal}"></i><i style="background:${p.violet}"></i><i style="background:${p.bg}"></i></span></span>
      <span class="note" style="font-family:${css(f.sans)};color:${p.muted}">${esc(theme.note)}</span>
    </button>`;
  };
  const family = (group) => Object.entries(themes.THEMES).filter(([, theme]) => theme.group === group).map(card).join('');
  const modeLabel = { auto: 'automatique (suit Windows)', light: 'clair', dark: 'sombre' }[themes.mode];
  return `<div class="picker">
    <div class="skins-group"><span class="label">Terminaux · tons chauds</span><span>bruns, verts, ors</span></div><div class="skins">${family('chaud')}</div>
    <div class="skins-group"><span class="label">Terminaux · tons froids</span><span>bleus, violets</span></div><div class="skins">${family('froid')}</div>
    <div class="skins-group"><span class="label">Expressifs</span><span>plus marqués</span></div><div class="skins">${family('expressif')}</div>
    <div class="skins-foot"><span>Mode ${modeLabel}. Chaque thème existe en clair et en sombre.</span></div></div>`;
}

const pop = document.getElementById('theme-pop');
const MODE_ICON = {
  light: '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="3.6"/><path d="M10 2.5v1.8M10 15.7v1.8M2.5 10h1.8M15.7 10h1.8M4.7 4.7l1.3 1.3M14 14l1.3 1.3M4.7 15.3 6 14M14 6l1.3-1.3"/></svg>',
  dark: '<svg viewBox="0 0 20 20"><path d="M16.2 12.6A6.8 6.8 0 0 1 7.4 3.8a6.8 6.8 0 1 0 8.8 8.8z"/></svg>',
  auto: '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7"/><path d="M10 3a7 7 0 0 0 0 14z" class="fill"/></svg>',
};
const MODE_TITLE = { light: 'Mode clair · passer en sombre', dark: 'Mode sombre · passer en automatique', auto: 'Mode automatique (suit Windows) · passer en clair ou sombre' };

// La barre de préférences : thème, mode clair/sombre, taille du texte.
function renderPrefs() {
  const modeButton = document.getElementById('pref-mode');
  modeButton.innerHTML = MODE_ICON[themes.mode];
  modeButton.title = MODE_TITLE[themes.mode];
  modeButton.setAttribute('aria-label', MODE_TITLE[themes.mode]);
  document.getElementById('pref-scale').textContent = `${Math.round(themes.scale * 100)} %`;
  document.getElementById('pref-smaller').disabled = !themes.canShrink;
  document.getElementById('pref-larger').disabled = !themes.canGrow;
  document.getElementById('pref-theme').classList.toggle('on', !pop.hidden);
}
document.getElementById('pref-theme').addEventListener('click', (event) => {
  event.stopPropagation();
  themes.loadAllFonts();
  pop.innerHTML = themePicker();
  pop.hidden = !pop.hidden;
  renderPrefs();
});
document.getElementById('pref-mode').addEventListener('click', () => themes.cycleMode());
document.getElementById('pref-smaller').addEventListener('click', () => themes.setScale(-1));
document.getElementById('pref-larger').addEventListener('click', () => themes.setScale(1));
document.getElementById('pref-scale').addEventListener('click', () => themes.setScale(0));
document.addEventListener('click', (event) => {
  const skin = event.target.closest('[data-skin]');
  const mode = event.target.closest('[data-mode]');
  if (skin) return themes.apply(skin.dataset.skin, themes.mode);
  if (mode) return themes.apply(themes.skin, mode.dataset.mode);
  if (!pop.hidden && !pop.contains(event.target)) { pop.hidden = true; renderPrefs(); }
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !pop.hidden) { pop.hidden = true; renderPrefs(); } });
window.addEventListener('harn:theme', () => {
  renderPrefs();
  if (!pop.hidden) pop.innerHTML = themePicker();
  // La jauge et le graphique ont des tracés calculés : on les redessine dans le nouveau thème.
  if (view === 'home') { regions.clear(); render(); }
});
renderPrefs();

// ── Barre latérale ─────────────────────────────────────────
function renderShell() {
  const onboarding = view === 'onboard';
  document.body.classList.toggle('onboarding', onboarding);
  for (const button of navEl.querySelectorAll('button')) {
    button.classList.toggle('on', button.dataset.view === view);
    const upgrade = state.plan?.upgradeModel && !state.models[state.plan.upgradeModel]?.installedAt;
    if (button.dataset.view === 'models') {
      const badge = button.querySelector('.count');
      if (upgrade && !badge) button.insertAdjacentHTML('beforeend', '<span class="count">1</span>');
      if (!upgrade && badge) badge.remove();
    }
  }
  const active = state.active;
  let dot = '';
  let text = '';
  if (state.setup.phase === 'running') { dot = 'busy'; text = '<b>Installation</b>en cours'; }
  else if (!active) text = '<b>Aucun modèle</b>chargé';
  else if (active.status === 'loading') { dot = 'busy'; text = `<b>Chargement</b>${esc(nameOf(active.modelId))}`; }
  else if (active.status === 'ready') {
    dot = 'ready';
    // Plusieurs modèles chargés ensemble : le dernier servi, et combien d'autres partagent la carte.
    const others = Object.keys(state.engines ?? {}).filter((id) => id !== active.modelId).length;
    text = `<b>${esc(nameOf(active.modelId))}</b>prêt · ${esc(modelOf(active.modelId)?.variant ?? '')}${others ? ` · +${others} chargé${others > 1 ? 's' : ''}` : ''}`;
  }
  else if (['crashed', 'error'].includes(active.status)) { dot = 'error'; text = `<b>Moteur arrêté</b>${esc(active.error ?? '')}`; }
  else text = `<b>${esc(nameOf(active.modelId))}</b>en pause · carte libérée`;
  const html = `<span class="dot ${dot}"></span><span>${text}</span>`;
  if (statusEl.innerHTML !== html) statusEl.innerHTML = html;
}

// ── Accueil ────────────────────────────────────────────────
const G = { cx: 100, cy: 100, r: 80, start: 135, sweep: 270 };
const polar = (deg, r = G.r) => [G.cx + r * Math.cos((deg * Math.PI) / 180), G.cy + r * Math.sin((deg * Math.PI) / 180)];
function arc(from, to) {
  const [x1, y1] = polar(G.start + G.sweep * from);
  const [x2, y2] = polar(G.start + G.sweep * to);
  const large = G.sweep * (to - from) > 180 ? 1 : 0;
  return `M${x1.toFixed(2)} ${y1.toFixed(2)} A${G.r} ${G.r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function homeSkeleton() {
  mount('home', `<div class="view">
    <section class="card hero">
      <div id="hero-info"></div>
      <div class="gauge" id="gauge">
        <svg viewBox="0 0 200 190" aria-hidden="true">
          <path class="track" d="${arc(0, 1)}"/>
          <path class="slow" id="gauge-slow"/>
          <path class="value idle" id="gauge-value" d="${arc(0, 1)}" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/>
          <g id="gauge-tick"></g>
        </svg>
        <div class="center"><div class="big num" id="gauge-num">—</div><div class="unit">tok/s</div><div class="mode" id="gauge-mode"></div></div>
      </div>
    </section>
    <div class="tiles" id="tiles"></div>
    <div id="sharing"></div>
    <div id="next"></div>
    <section class="card activity" id="activity">
      <div class="main"><div id="act-head"></div><div id="act-spark"></div><div id="act-stats"></div><div id="act-req"></div></div>
      <div class="gpu" id="act-gpu"></div>
    </section>
  </div>`);
}

function renderHero() {
  const active = state.active;
  const model = active ? modelOf(active.modelId) : null;
  const profile = active ? state.profiles[active.modelId] ?? {} : {};
  const ready = active?.status === 'ready';
  const loading = active?.status === 'loading';
  const paused = active && !ready && !loading;
  const dotClass = ready ? '' : loading ? 'busy' : 'off';
  const eyebrow = ready ? 'Votre IA locale est prête' : loading ? 'Chargement du modèle…' : paused ? 'IA en pause · carte graphique libérée' : 'Aucune IA chargée';
  const tuning = profile.tuning;
  const note = tuning ? `${kTokens(tuning.context)} de contexte · ${plainArm({ label: profile.bench?.winner?.label ?? '' }) || 'réglage par défaut'} · ${esc(state.plan?.backend?.label ?? '')}` : '';
  paint('hero-info', `
    <div class="eyebrow"><span class="dot ${dotClass}"></span>${eyebrow}</div>
    <h1>${esc(model?.name ?? 'Harn')}</h1>
    <div class="variant">${esc(model?.variant ?? '')}</div>
    <div class="actions">
      <button class="btn signal big" data-action="pi" ${!state.pi.installed || loading ? 'disabled' : ''}>${icon.terminal} Tester dans pi agent</button>
      <button class="btn big" data-action="copy-api">${icon.copy} Brancher une application</button>
      ${ready || loading
        ? `<button class="btn big ghost" data-action="unload" title="Arrête le modèle et rend toute la mémoire graphique">${icon.power} Libérer la carte graphique</button>`
        : paused ? `<button class="btn big primary" data-action="activate" data-id="${active.modelId}">${icon.power} Recharger l’IA</button>` : ''}
    </div>
    ${paused ? '<p class="note">La carte graphique est libre. pi agent ou une autre application rechargera le modèle tout seul à sa prochaine requête.</p>' : ''}
    ${note ? `<p class="note">${note}</p>` : ''}`);
}

// Petite jauge de la note globale sur les cartes des modèles, dans le style du compteur de l'accueil.
// Le plus haut possible : intelligence 150 (finale comprise), tout le reste au maximum ; le repère marque 100.
const RATING_MAX = 130;
function ratingGauge(verdict) {
  if (verdict.rating == null) return '';
  const pct = Math.max(0, Math.min(100, (verdict.rating / RATING_MAX) * 100));
  const at = 100 / RATING_MAX;
  const [x1, y1] = polar(G.start + G.sweep * at, G.r - 15);
  const [x2, y2] = polar(G.start + G.sweep * at, G.r + 15);
  const est = !verdict.ratingMeasured;
  return `<div class="rating-gauge ${est ? 'est' : ''}" title="Note globale${est ? ' estimée' : ''} : intelligence 60 % · taille 10 % · temps de réponse 15 % · contexte 15 %">
    <svg viewBox="0 0 200 190" aria-hidden="true">
      <path class="track" d="${arc(0, 1)}"/>
      <path class="value" d="${arc(0, 1)}" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${(100 - pct).toFixed(1)}"/>
      <line class="tick" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>
    </svg>
    <div class="center"><b>${est ? '~' : ''}${verdict.rating}</b><span>${est ? 'estimée' : 'note'}</span></div>
  </div>`;
}

function renderGauge() {
  const active = state.active;
  const request = live?.request;
  const benchTps = active ? state.profiles[active.modelId]?.bench?.winner?.tps : null;
  let value = benchTps ?? null;
  let mode = benchTps ? 'mesuré ici' : 'pas encore mesuré';
  let cls = 'value';
  if (request?.phase === 'prefill') { mode = 'lecture du prompt…'; }
  if (request?.phase === 'decode' && request.tps) { value = request.tps; mode = 'en direct'; }
  const paused = active && !['ready', 'loading'].includes(active.status);
  if (paused) { mode = 'en pause'; value = null; }
  if (!value) cls += ' idle';
  const max = Math.max(100, Math.ceil(((Math.max(value ?? 0, benchTps ?? 0)) * 1.25) / 20) * 20);
  const goal = (state.plan?.objective?.minTps ?? 40) / max;
  if (value && value < (state.plan?.objective?.minTps ?? 40)) cls += ' under';
  const pct = value ? Math.min(100, (value / max) * 100) : 0;
  const el = document.getElementById('gauge-value');
  if (!el) return;
  el.setAttribute('class', cls);
  el.setAttribute('stroke-dashoffset', String(100 - pct));
  document.getElementById('gauge-slow').setAttribute('d', arc(0, goal));
  const [x1, y1] = polar(G.start + G.sweep * goal, G.r - 13);
  const [x2, y2] = polar(G.start + G.sweep * goal, G.r + 13);
  const [lx, ly] = polar(G.start + G.sweep * goal, G.r + 25);
  document.getElementById('gauge-tick').innerHTML = `<line class="tick" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><text class="tick-label" x="${lx}" y="${ly + 3}" text-anchor="middle">40</text>`;
  document.getElementById('gauge-num').textContent = value ? fr(value) : '—';
  document.getElementById('gauge-mode').textContent = mode;
}

function tile({ label, ok, value, unit, sub, target, meter }) {
  return `<div class="card tile">
    <div class="head"><span class="label">${label}</span><span class="check ${ok === false ? 'no' : ''}">${ok === null ? icon.minus : ok ? icon.check : icon.alert}</span></div>
    <div class="v">${value}${unit ? `<small>${unit}</small>` : ''}</div>
    <div class="sub">${sub}</div>
    ${meter}
    <div class="target">${target}</div>
  </div>`;
}

function renderTiles() {
  const id = state.active?.modelId;
  if (!id) { paint('tiles', ''); return; }
  const objective = state.plan?.objective ?? { minContext: 102400, maxContext: 153600, minTps: 40 };
  const profile = state.profiles[id] ?? {};
  const model = modelOf(id);
  const tps = profile.bench?.winner?.tps ?? null;
  const usage = profile.usage?.seconds ? profile.usage.tokens / profile.usage.seconds : null;
  const context = profile.tuning?.context ?? verdictOf(id)?.context ?? null;
  const target = modelOf(state.plan?.targetModel);
  const mine = iqOf(id);
  const best = target ? iqOf(target.id) : mine;
  const speedMax = Math.max(120, (tps ?? 0) * 1.2);
  const words = context ? Math.round((context * 0.75) / 1000) * 1000 : 0;
  paint('tiles', [
    tile({
      label: 'Vitesse',
      ok: tps === null ? null : tps >= objective.minTps,
      value: tps ? fr(tps) : '—',
      unit: 'tok/s',
      sub: usage ? `${fr(usage)} tok/s en moyenne à l’usage` : 'mesurée sur votre carte',
      meter: `<div class="meter"><i style="width:${Math.min(100, ((tps ?? 0) / speedMax) * 100)}%"></i><b style="left:${(objective.minTps / speedMax) * 100}%"></b></div>`,
      target: `Objectif : ${objective.minTps} tok/s minimum`,
    }),
    tile({
      label: 'Mémoire de travail',
      ok: context === null ? null : context >= objective.minContext,
      value: context ? kTokens(context) : '—',
      unit: 'tokens',
      sub: context ? `≈ ${fr(words)} mots, ${fr(Math.round(words / 400))} pages` : '',
      meter: `<div class="meter"><span style="left:${(objective.minContext / 163840) * 100}%;width:${((objective.maxContext - objective.minContext) / 163840) * 100}%"></span><i style="width:${Math.min(100, ((context ?? 0) / 163840) * 100)}%"></i></div>`,
      target: `Objectif : ${kTokens(objective.minContext)} à ${kTokens(objective.maxContext)}`,
    }),
    tile({
      label: 'Intelligence',
      ok: (best.value ?? 0) <= (mine.value ?? 0),
      value: mine.value ?? '—',
      unit: mine.tested ? `/${IQ_MAX}` : `/${IQ_MAX} estimée`,
      sub: (best.value ?? 0) > (mine.value ?? 0) ? `Jusqu’à ${best.value} possible sur cette machine` : 'Le plus fort possible sur cette machine',
      // Échelle de 150 (finale comprise) : la barre et le repère du meilleur possible restent dans le cadre.
      meter: `<div class="meter"><i style="width:${Math.min(100, (mine.value ?? 0) / IQ_MAX * 100)}%"></i>${(best.value ?? 0) > (mine.value ?? 0) ? `<b style="left:${Math.min(100, best.value / IQ_MAX * 100)}%"></b>` : ''}</div>`,
      target: mine.tested ? 'Banc d’intelligence Harn' : 'À confirmer par le banc d’intelligence (Réglages)',
    }),
  ].join(''));
}

function renderNext() {
  const plan = state.plan;
  const id = plan?.upgradeModel;
  const entry = id ? state.models[id] ?? {} : {};
  if (id && !entry.installedAt) {
    const model = modelOf(id);
    const verdict = verdictOf(id);
    const current = modelOf(state.active?.modelId);
    let side = `<button class="btn violet big" data-action="install" data-id="${id}">${icon.bolt} Installer et régler</button><small>${gb(model.totalBytes)} · en arrière-plan, votre IA reste disponible</small>`;
    if (entry.phase || entry.installing || entry.tuning || pending.has(id)) side = phaseBlock(id);
    paint('next', `<section class="card next">
      <div>
        <div class="label">Prochaine étape</div>
        <h2>Une IA plus forte tient sur votre machine</h2>
        <p>${esc(model.name)} · ${esc(model.variant)}. ${esc(model.tagline)}</p>
        ${whyTarget(id)}
        <div class="facts">
          ${ratingFact(id)}
          <div class="fact"><b>${iqOf(id).value ?? '?'}${current ? ` <span style="color:var(--faint);font-weight:400">vs ${iqOf(current.id).value ?? '?'}</span>` : ''}</b>intelligence${iqOf(id).tested ? '' : ' (estimée)'}</div>
          <div class="fact"><b>~${verdict?.tps ?? '?'} tok/s</b>estimés à 100k</div>
          <div class="fact"><b>${verdict?.context ? kTokens(verdict.context) : '—'}</b>de contexte</div>
        </div>
        ${entry.error ? `<p style="color:var(--danger)">${esc(entry.error)}</p>` : ''}
      </div>
      <div class="side-action">${side}</div>
    </section>`);
    return;
  }
  // Le meilleur modèle est déjà installé mais pas utilisé : on le propose aussi.
  const best = plan?.targetModel;
  if (best && state.models[best]?.installedAt && state.active?.modelId !== best) {
    const model = modelOf(best);
    const verdict = verdictOf(best);
    const current = modelOf(state.active?.modelId);
    const bench = state.profiles[best]?.bench?.winner;
    paint('next', `<section class="card next">
      <div>
        <div class="label">Prochaine étape</div>
        <h2>Un meilleur modèle est déjà installé</h2>
        <p>${esc(model.name)} · ${esc(model.variant)}. Il fait mieux que le modèle actuel sur votre machine.</p>
        ${whyTarget(best)}
        <div class="facts">
          ${ratingFact(best)}
          <div class="fact"><b>${iqOf(best).value ?? '?'}${current ? ` <span style="color:var(--faint);font-weight:400">vs ${iqOf(current.id).value ?? '?'}</span>` : ''}</b>intelligence</div>
          <div class="fact"><b>${bench ? fr(bench.tps) : '~' + (verdict?.tps ?? '?')} tok/s</b>${bench ? 'mesurés ici' : 'estimés'}</div>
          <div class="fact"><b>${verdict?.context ? kTokens(verdict.context) : '—'}</b>de contexte</div>
        </div>
      </div>
      <div class="side-action"><button class="btn violet big" data-action="activate" data-id="${best}">Utiliser ce modèle</button><small>Chargement en quelques secondes</small></div>
    </section>`);
    return;
  }
  paint('next', plan?.advice ? `<div class="tip">${icon.info}<span><b>Pour aller plus loin.</b> ${esc(plan.advice)}</span></div>` : '');
}

function sparkline(series) {
  const points = series.slice(-120);
  const goal = state.plan?.objective?.minTps ?? 40;
  const max = Math.max(goal * 2, ...points.map((p) => p.tps)) * 1.12;
  const w = 600;
  const h = 110;
  const gy = h - 2 - (goal / max) * (h - 10);
  const defs = '<defs><linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".28"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>';
  const frame = `<line class="base" x1="0" x2="${w}" y1="${h - 1}" y2="${h - 1}"/><line class="goal" x1="0" x2="${w}" y1="${gy}" y2="${gy}"/>`;
  if (points.length < 2) return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="color:var(--signal)">${defs}${frame}</svg>`;
  const step = w / 119;
  const offset = (120 - points.length) * step;
  const coords = points.map((p, i) => [offset + i * step, h - 2 - (p.tps / max) * (h - 10)]);
  const line = coords.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const area = `${line}L${coords.at(-1)[0].toFixed(1)},${h}L${coords[0][0].toFixed(1)},${h}Z`;
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="color:var(--signal)" role="img" aria-label="Débit des deux dernières minutes">${defs}${frame}<path class="area" d="${area}"/><path class="line" d="${line}"/></svg>`;
}

function renderActivity() {
  const request = live?.request;
  const last = live?.recent?.[0];
  const phase = request?.phase ?? 'idle';
  const pill = { idle: 'Au repos', prefill: 'Lecture du prompt', decode: 'Génération' }[phase];
  paint('act-head', `<div class="top"><span class="label">Activité</span><span class="pill ${phase}"><span class="dot"></span>${pill}${request ? ` · ${esc(request.key ?? clientOf(request.client))}` : ''}</span></div>`);
  paint('act-spark', `${sparkline(live?.series ?? [])}<div class="spark-legend"><span>il y a 2 min</span><span>— — objectif 40 tok/s</span><span>maintenant</span></div>`);
  const ttft = request?.ttft ?? last?.ttft;
  const tokens = request ? request.decoded : last?.generated;
  const prefill = request ? null : last?.prefillTps;
  const accept = request ? null : last?.draftAcceptance;
  paint('act-stats', `<div class="stats">
    <div class="stat"><div class="k">Premier token</div><div class="v">${ttft ? fr(ttft, ttft < 10 ? 1 : 0) : '—'}<small>s</small></div></div>
    <div class="stat"><div class="k">Tokens générés</div><div class="v">${tokens ? fr(tokens) : '—'}</div></div>
    <div class="stat"><div class="k">Lecture du prompt</div><div class="v">${prefill ? fr(prefill) : '—'}<small>tok/s</small></div></div>
    <div class="stat"><div class="k">Anticipations réussies</div><div class="v">${accept ? fr(accept * 100) : '—'}<small>%</small></div></div>
  </div>`);
  const recent = live?.recent ?? [];
  paint('act-req', recent.length
    ? `<ul class="requests">${recent.slice(0, 5).map((r) => `<li><span class="when">${clock(r.at)}</span><span class="what">${esc(r.key ?? clientOf(r.client))} · ${fr(r.generated ?? 0)} tokens${r.ttft ? ` · 1er token ${fr(r.ttft, 1)} s` : ''}${r.error ? ` · ${esc(r.error)}` : ''}</span><span class="tps">${r.tps ? `${fr(r.tps)} tok/s` : '—'}</span></li>`).join('')}</ul>`
    : '<p class="empty" style="margin-top:14px">Aucune requête pour l’instant. Ouvrez pi agent et donnez-lui une tâche : le débit s’affiche ici en direct.</p>');

  const gpu = live?.gpu;
  const name = state.hardware?.primary?.name?.replace(/NVIDIA GeForce |AMD Radeon /, '') ?? 'Processeur';
  if (!gpu) { paint('act-gpu', `<div class="name">${esc(name)}</div><p class="empty">${fr(state.hardware?.ramGiB ?? 0)} Go de RAM</p>`); return; }
  const tight = gpu.freeMiB < 1536 && state.active?.status === 'ready';
  const throttled = request?.phase === 'decode' && /P([3-9])/.test(gpu.pstate);
  paint('act-gpu', `
    <div class="name"><span>${esc(name)}</span><span class="tag">${esc(gpu.pstate)}</span></div>
    <div class="gpu-row"><div class="top"><span>Utilisation</span><b>${gpu.util} %</b></div><div class="bar"><i style="width:${gpu.util}%"></i></div></div>
    <div class="gpu-row vram ${tight ? 'tight' : ''}"><div class="top"><span>Mémoire graphique</span><b>${fr(gpu.usedMiB / 1024, 1)} / ${fr(gpu.totalMiB / 1024)} Go</b></div><div class="bar"><i style="width:${((gpu.usedMiB / gpu.totalMiB) * 100).toFixed(1)}%"></i></div></div>
    <div class="gpu-meta"><div><b>${fr(gpu.freeMiB / 1024, 1)} Go</b>libres</div><div><b>${gpu.tempC} °C</b>température</div><div><b>${gpu.powerW ? `${fr(gpu.powerW)} W` : '—'}</b>puissance</div><div><b>${fr(gpu.smMHz)}</b>MHz</div></div>
    ${tight ? '<div class="warn-line">Moins de 1,5 Go libre : les longs prompts peuvent ralentir fortement.</div>' : ''}
    ${throttled ? '<div class="warn-line">La carte s’est mise en économie d’énergie pendant la génération.</div>' : ''}`);
}

function renderHome() {
  homeSkeleton();
  renderHero();
  renderGauge();
  renderTiles();
  renderNext();
  renderSharing();
  renderActivity();
}

// La carte partagée : plusieurs modèles chargés, ou plusieurs demandes sur un même modèle.
// Chacun va plus lentement : on dit qui, et ce qu'on peut fermer.
function renderSharing() {
  const items = state.sharing ?? [];
  const lines = items.map((item) => {
    if (item.kind === 'sessions') {
      const who = [...new Set(item.clients)].join(', ');
      const wait = item.slots < item.clients.length ? ` Le modèle a ${item.slots} session${item.slots > 1 ? 's' : ''}${item.slots < item.max ? '' : ' (le maximum)'} : les autres attendent leur tour${item.slots < item.max ? ', Harn en ajoutera une dès qu’il ne répondra à personne si la carte a la place' : ''}.` : ` ${item.slots} sessions en parallèle.`;
      return `<b>${esc(item.name)}</b> répond à ${item.clients.length} demandes en même temps (${esc(who)}).${wait} Si l’une ne vous sert pas, fermez-la : les autres iront plus vite.`;
    }
    const names = item.models.map((m) => `${esc(m.name)}${m.busy ? ' (répond)' : ''}`).join(', ');
    const buttons = item.models.filter((m) => !m.busy).map((m) => `<button class="btn small ghost" data-action="unload-one" data-id="${esc(m.id)}">${icon.power} Décharger ${esc(m.name)}</button>`).join('');
    return `<b>${item.models.length} modèles se partagent la carte</b> : ${names}. Quand ils répondent ensemble, chacun va moins vite. Déchargez ceux qui ne vous servent pas.${buttons ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">${buttons}</div>` : ''}`;
  });
  paint('sharing', lines.map((line) => `<div class="tip">${icon.info}<span>${line}</span></div>`).join(''));
}

// ── Modèles ────────────────────────────────────────────────
// Architecture qu'aucun moteur connu ne charge (listes tirées du code source des moteurs) : null si chargeable ou inconnu.
function archWithoutEngine(model) {
  const arch = model.profile?.arch;
  const lists = Object.values(state.engineArchs ?? {});
  if (!arch || ['strata', 'hyperqwen', 'radiance', 'gemma-challenge', 'ink2', 'lfm3', 'strata-inkling', 'radiance-native', 'paiton'].includes(model.engine) || !lists.length) return null;
  return lists.some((archs) => archs.includes(arch)) ? null : arch;
}

// Nouvelle carte : les modèles installés à remesurer, ceux qu'elle ne peut pas faire tourner, et
// ce que l'ancienne carte en tirait (gardé pour comparer). Même règle que src/gpu-profiles.mjs.
function benchTodo() {
  const installed = Object.keys(state.models ?? {}).filter((id) => state.models[id]?.installedAt);
  const unusable = installed.filter((id) => verdictOf(id)?.fit === 'no');
  const toMeasure = installed.filter((id) => !unusable.includes(id) && !state.profiles[id]?.bench);
  return { toMeasure, unusable };
}
function measuredElsewhere(id) {
  for (const [card, shelf] of Object.entries(state.gpuArchive ?? {})) {
    const tps = shelf.profiles?.[id]?.bench?.winner?.tps;
    if (tps) return { card: card.replace(/^(NVIDIA|AMD)\s+(GeForce\s+)?/, ''), tps };
  }
  return null;
}
function gpuBanner() {
  const change = state.gpuChange;
  if (!change) return '';
  const { toMeasure, unusable } = benchTodo();
  const running = toMeasure.some((id) => state.models[id]?.tuning || state.models[id]?.waitingGpu);
  const parts = [change.restored
    ? `Harn a repris les réglages déjà mesurés sur cette carte pour ${change.restored} modèle${change.restored > 1 ? 's' : ''}.`
    : `Les réglages et les vitesses mesurés sur la ${esc(change.from)} ne valent pas pour cette carte : ils sont mis de côté (ils reviendront si vous la remettez) et restent affichés en gris pour comparer.`];
  if (toMeasure.length) parts.push(`<b>${toMeasure.length} modèle${toMeasure.length > 1 ? 's' : ''} à mesurer sur cette carte.</b> Chaque banc charge le modèle et essaie plusieurs réglages : comptez quelques minutes par modèle.`);
  if (unusable.length) parts.push(`Ne tournent pas sur cette carte : ${unusable.map((id) => esc(nameOf(id))).join(', ')}.`);
  return `<section class="card check-item warn gpu-banner">
    <div class="icon">${icon.alert}</div>
    <div><h3>Nouvelle carte : ${esc(change.to)}</h3><p>${parts.join(' ')}</p></div>
    <div class="acts">${toMeasure.length ? `<button class="btn small primary" data-action="bench-all" ${running ? 'disabled' : ''}>${running ? 'Mesures en cours…' : `Tout mesurer (${toMeasure.length})`}</button>` : ''}<button class="btn small ghost" data-action="gpu-ok">Masquer</button></div>
  </section>`;
}

function modelCard(model) {
  const verdict = verdictOf(model.id) ?? { fit: 'no', reasons: [] };
  const entry = state.models[model.id] ?? {};
  // Chargé : son moteur tourne (plusieurs modèles peuvent l'être ensemble). Actif : le dernier servi.
  const engine = state.engines?.[model.id];
  const isActive = state.active?.modelId === model.id || Boolean(engine);
  const live_ = engine ?? (state.active?.modelId === model.id ? state.active : null);
  const loading = isActive && live_?.status === 'loading';
  const profile = state.profiles[model.id] ?? {};
  const measured = profile.bench?.winner?.tps;
  const isUpgrade = state.plan?.upgradeModel === model.id && !entry.installedAt;
  const isTarget = state.plan?.targetModel === model.id;
  const off = verdict.fit === 'no' && !entry.installedAt;
  const minTps = state.plan?.objective?.minTps ?? 40;

  const badges = [];
  if (isActive) badges.push(live_?.status === 'ready' || loading ? `<span class="badge active">${loading ? 'Chargement…' : Object.keys(state.engines ?? {}).length > 1 ? 'Chargé' : 'Actif'}</span>` : '<span class="badge">En pause</span>');
  else if (entry.installedAt) badges.push('<span class="badge">Installé</span>');
  const unusableHere = entry.installedAt && verdict.fit === 'no';
  const toMeasureHere = entry.installedAt && !unusableHere && !profile.bench;
  const elsewhere = measuredElsewhere(model.id);
  if (unusableHere) badges.push(`<span class="badge warn" title="${esc(verdict.reasons.join(', '))}">Ne tourne pas sur cette carte</span>`);
  else if (toMeasureHere && !entry.tuning && !entry.waitingGpu) badges.push('<span class="badge warn" title="Aucune mesure sur la carte présente : contexte et vitesse sont des estimations">À mesurer sur cette carte</span>');
  if (isUpgrade) badges.push('<span class="badge upgrade">Recommandé pour vous</span>');
  else if (isTarget && !isActive) badges.push('<span class="badge upgrade" title="Meilleure note globale parmi les modèles qui tiennent 100k de contexte et 40 tok/s">Meilleur choix ici</span>');
  if (model.engine === 'strata') badges.push('<span class="badge">Grand MoE · Strata</span>');
  if (model.engine === 'hyperqwen') badges.push('<span class="badge">vLLM · HyperQwen</span>');
  if (model.engine === 'radiance') badges.push('<span class="badge" title="vLLM pour Radeon RDNA4, dans Podman">vLLM · Radiance</span>');
  if (model.engine === 'paiton') badges.push('<span class="badge" title="vLLM + greffon et noyaux HIP d’ElioVP pour la R9700, dans Podman">vLLM · Paiton</span>');
  if (model.radianceBuild) badges.push(`<span class="badge" title="Version de Radiance à part (${model.radianceBuild === 'glimmer' ? '2.11.0, PR #1433 et #1500, correctifs de Spizzerp' : 'PR #1394, pas encore fusionnée'}) : compilée et lancée isolée, sans réseau ni accès aux fichiers">Expérimental · isolé</span>`);
  if (model.engine === 'radiance-native') badges.push('<span class="badge" title="Moteur C++/HIP natif pour RDNA4 (StillDeadcode/radiance, PR Tangenius/radiance#1), compilé par Harn pour la carte">Radiance natif</span>');
  if (model.engine === 'strata-inkling') badges.push('<span class="badge" title="Le moteur Inkling de Strata (Niko1221/Strata) et ses packs .strata, compilé par Harn pour la carte">Strata · Inkling</span>');
  if (['ink2', 'lfm3'].includes(model.engine)) badges.push('<span class="badge" title="Moteur écrit pour ce modèle (burnoutIA/moteurs), compilé par Harn pour la carte">Moteur sur mesure</span>');
  if (model.engine === 'gemma-challenge') badges.push(model.challengeStack === 'qat'
    ? '<span class="badge" title="Accélérations sans perte du Fast Gemma Challenge sur le checkpoint officiel">vLLM · Gemma Challenge</span>'
    : '<span class="badge warn" title="Pile taillée pour la métrique du challenge : réponses dégradées, surtout en français">vLLM · banc du challenge</span>');
  if (model.vision) badges.push(`<span class="badge icon" title="Vision : comprend les images" aria-label="Vision : comprend les images">${icon.eye}</span>`);
  if (verdict.fit === 'partial' && !entry.installedAt) badges.push('<span class="badge warn">En partie sur le processeur</span>');
  for (const label of domainLeaders()[model.id] ?? []) badges.push(`<span class="badge lead" title="Meilleure note du banc d’intelligence en ${label.toLowerCase()} parmi vos modèles testés">Meilleur en ${label.toLowerCase()}</span>`);
  if (iqResult(model.id)?.verbosity.label === 'bavard') badges.push('<span class="badge warn" title="Réfléchit longtemps avant de répondre">Bavard</span>');

  const before = !measured && elsewhere ? `<div class="before" title="Mesuré sur l’ancienne carte, ne vaut pas ici">avant (${esc(elsewhere.card)}) : ${fr(elsewhere.tps)} tok/s</div>` : '';
  const speed = (measured
    ? `<div class="v ${measured < minTps ? 'bad' : ''}">${fr(measured)}<small>tok/s</small></div>`
    : verdict.tps ? `<div class="v est ${verdict.tps < minTps ? 'bad' : ''}" ${verdict.calibration ? `title="Estimation corrigée ×${fr(verdict.calibration, 2)} d’après les modèles déjà mesurés sur cette machine"` : ''}>~${verdict.tps}<small>${verdict.calibration ? 'estimé ici' : 'estimé'}</small></div>` : '<div class="v est">—</div>') + before;

  let action = '';
  if (entry.phase || entry.installing || entry.tuning || pending.has(model.id)) action = `<div style="width:100%">${phaseBlock(model.id)}</div>`;
  else if (isActive && live_?.status === 'ready') action = Object.keys(state.engines ?? {}).length > 1
    ? `<button class="btn" data-action="view" data-id="tuning">Voir le réglage</button><button class="btn ghost" data-action="unload-one" data-id="${model.id}" title="Décharger ce modèle seulement : les autres restent chargés">${icon.power} Décharger</button>`
    : `<button class="btn" data-action="view" data-id="tuning">Voir le réglage</button><button class="btn ghost" data-action="unload">${icon.power} Libérer la carte</button>`;
  else if (isActive && !loading) action = `<button class="btn primary" data-action="activate" data-id="${model.id}">${icon.power} Recharger</button>`;
  else if (unusableHere) action = `<p class="why">Ne tourne pas sur cette carte : ${esc(verdict.reasons.join(', '))}. Ses fichiers restent là si vous remettez l’ancienne.</p>`;
  else if (entry.installedAt && archWithoutEngine(model)) action = `<p class="why">Architecture « ${esc(archWithoutEngine(model))} » : aucun moteur installé ne sait la charger.</p><button class="btn" data-action="engine-find" data-id="${model.id}">Chercher un moteur</button>`;
  else if (entry.installedAt) action = `<button class="btn primary" data-action="activate" data-id="${model.id}">Utiliser ce modèle</button>`;
  // Le banc d'intelligence se lance depuis la carte : le modèle est chargé si besoin.
  const iqRun = state.profiles[model.id]?.iqRunning;
  if (toMeasureHere && !entry.phase && !entry.installing && !entry.tuning && !entry.waitingGpu && !archWithoutEngine(model)) action += `<button class="btn" data-action="bench" data-id="${model.id}" title="Charge le modèle et essaie plusieurs réglages : quelques minutes">Mesurer sur cette carte</button>`;
  // Un modèle que la carte ne fait pas tourner n'a rien d'autre à proposer (ni test, ni installation).
  if (unusableHere) action += '';
  else if (entry.installedAt && !entry.phase && !entry.installing && !entry.tuning) action += archWithoutEngine(model) ? '' : `<button class="btn ghost" data-action="iq" data-id="${model.id}" ${iqRun ? 'disabled' : ''} title="${iqRun ? esc(iqRun) : 'Une à deux minutes, le modèle est chargé si besoin'}">${iqRun ? 'Banc en cours…' : iqResult(model.id) ? 'Retester l’intelligence' : 'Tester l’intelligence'}</button>` + (finalPending(model.id) && !iqRun ? `<button class="btn" data-action="iq-final" data-id="${model.id}" title="Un petit projet à réparer avec des outils, pour départager les meilleurs : jusqu’à 25 points de plus, quelques minutes">Jouer la finale</button>` : '');
  else if (!off) action = `<button class="btn ${isUpgrade ? 'violet' : ''}" data-action="install" data-id="${model.id}">${icon.bolt} Installer et régler</button>`;

  return `<article class="card model ${isActive ? 'active' : ''} ${isUpgrade ? 'upgrade' : ''} ${off ? 'off' : ''}">
    ${badges.length ? `<div class="badges">${badges.join('')}</div>` : ''}
    <div class="title-row"><div><h3>${esc(model.name)}</h3><div class="variant">${esc(model.variant)}</div>${model.repo ? `<a class="repo" href="https://huggingface.co/${esc(model.repo)}" target="_blank" rel="noopener" title="Voir le dépôt sur Hugging Face">${esc(model.repo)} ↗</a>` : ''}${entry.installedAt ? `<button class="model-id" data-action="copy-text" data-text="${esc(model.id)}" title="Le nom à mettre dans le champ « model » de votre application · cliquer pour copier">${icon.copy}<span>${esc(model.id)}</span></button>` : ''}</div><div class="title-side">${ratingGauge(verdict)}${entry.installedAt ? `<button class="heart ${state.favorite === model.id ? 'on' : ''}" data-action="favorite" data-id="${model.id}" title="${state.favorite === model.id ? 'Modèle par défaut · cliquer pour retirer' : 'En faire le modèle par défaut'}" aria-pressed="${state.favorite === model.id}">${icon.heart}</button>` : ''}</div></div>
    <p class="tagline">${esc(model.tagline)}</p>
    <div class="facts">
      <div title="Nombre de paramètres${moeOf(model) ? ' (tous les experts du MoE)' : ''}"><div class="k">Taille</div>${model.paramsB ? `<div class="v">${fr(model.paramsB, model.paramsB % 1 ? 1 : 0)}B${moeOf(model) ? '<small>MoE</small>' : ''}</div>` : '<div class="v est">—</div>'}</div>
      <div><div class="k">Intelligence</div>${iqOf(model.id).value != null ? `<div class="v ${iqOf(model.id).tested ? '' : 'est'}">${iqOf(model.id).tested ? '' : '~'}${iqOf(model.id).value}<small>${iqOf(model.id).tested ? `/${IQ_MAX}` : 'estimée'}</small></div>` : '<div class="v est">à tester</div>'}</div>
      <div><div class="k">Vitesse ici</div>${speed}</div>
      <div><div class="k">Contexte ici</div><div class="v ${verdict.context && verdict.context < 102400 ? 'bad' : ''}">${verdict.context ? kTokens(verdict.context) : '—'}</div></div>
          </div>
    ${entry.installedAt ? effortPick(model) : ''}
    ${domainStrip(model.id)}
    ${isTarget ? whyTarget(model.id) : ''}
    ${off ? `<p class="why">Pas pour cette machine : ${esc(verdict.reasons.join(', '))}.</p>` : ''}
    ${entry.installing && entry.detail ? `<p class="why">${esc(entry.detail)}</p>` : ''}
    ${entry.error && !archWithoutEngine(model) && !entry.phase ? `<div class="install-error"><p>${esc(entry.error)}</p><div class="row">
        <button class="btn small" data-action="open-log" data-id="${model.id}">Voir le journal</button>
        <button class="btn small" data-action="retry" data-id="${model.id}">Réessayer</button>
        ${Object.keys(entry.engineFailures ?? {}).length ? `<button class="btn small" data-action="engine-find" data-id="${model.id}" title="Ce moteur connaît l’architecture mais pas ce fichier : chercher une autre version du code">Chercher un autre moteur</button>` : ''}
        ${helperFor(model.id) ? `<button class="btn small primary" data-action="ask-pi" data-id="${model.id}" title="pi dépanne avec ${esc(nameOf(helperFor(model.id)))}">${icon.terminal} Demander à pi</button>` : ''}
      </div></div>` : ''}
    <div class="foot">${action}${(entry.installedAt || entry.error) && !entry.installing && !entry.tuning && !loading ? `<button class="btn ghost small" data-action="delete-model" data-id="${model.id}" title="Supprimer ses fichiers et ses réglages">${icon.trash} Supprimer</button>` : ''}<span class="size">${gb(model.totalBytes)}</span></div>
  </article>`;
}

// Le niveau de réflexion : réglé ici seulement, celui que demande un harnais (Copilot…) est ignoré.
const EFFORT_LABELS = { off: 'Coupée', minimal: 'Minimale', low: 'Faible', medium: 'Moyenne', high: 'Haute', xhigh: 'Très haute', max: 'Maximale' };
const effortValue = (model) => { const chosen = state.prefs?.effort?.[model.id]; return model.effort.choices.includes(chosen) ? chosen : model.effort.default; };
function effortPick(model) {
  if (!model.effort?.choices.length) return '';
  const value = effortValue(model);
  return `<label class="effort-pick" title="S’applique à toutes les applications, dès la prochaine requête : le niveau qu’elles demandent est ignoré"><span>Réflexion</span><select data-effort="${esc(model.id)}">${model.effort.choices.map((level) => `<option value="${esc(level)}" ${level === value ? 'selected' : ''}>${esc(EFFORT_LABELS[level] ?? level)}${level === 'off' ? '' : ` (${esc(level)})`}${level === model.effort.default ? ' · par défaut' : ''}</option>`).join('')}</select></label>`;
}

// ── Veille Hugging Face ────────────────────────────────────
const daysAgo = (iso) => { const d = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000); return d <= 0 ? 'aujourd’hui' : d === 1 ? 'hier' : `il y a ${d} jours`; };
function hubSection() {
  const w = state.watch ?? {};
  const items = (w.items ?? []).filter((i) => i.usable)
    .sort((a, b) => (b.best.meetsObjective - a.best.meetsObjective) || (b.likes - a.likes));
  const updates = w.updates ?? [];
  const head = `<div class="group-title hub-head"><h2>Nouveautés sur Hugging Face</h2><span>${w.checking ? 'recherche en cours…' : w.checkedAt ? `vérifié ${daysAgo(w.checkedAt)} à ${clock(w.checkedAt)}` : 'pas encore vérifié'}</span>
    <button class="btn small ghost" data-action="hub-check" ${w.checking ? 'disabled' : ''}>Vérifier maintenant</button></div>`;
  const upd = updates.map((u) => `<div class="tip">${icon.info}<span><b>${esc(nameOf(u.id))} a été mis à jour sur Hugging Face</b> (${esc(u.files.join(', '))}). Supprimez-le puis réinstallez-le pour en profiter. <a href="https://huggingface.co/${esc(u.repo)}" target="_blank" rel="noopener">Voir le dépôt</a></span></div>`).join('');
  const cards = items.map((i) => {
    const b = i.best;
    const tags = [i.moe ? 'MoE' : null, i.vision ? 'vision' : null, b.fit === 'partial' ? 'en partie sur le processeur' : null].filter(Boolean).join(' · ');
    return `<article class="card model hub">
      <div class="badges">${b.meetsObjective ? '<span class="badge upgrade" title="Tient 100k de contexte et 40 tok/s sur cette machine">Atteint l’objectif ici</span>' : ''}<span class="badge">♥ ${fr(i.likes)}</span><span class="badge">${daysAgo(i.lastModified ?? i.createdAt)}</span></div>
      <div class="title-row"><div><h3>${esc(i.name)}</h3><div class="variant">${esc(i.repo)}</div></div></div>
      <div class="facts">
        <div><div class="k">Taille</div><div class="v ${i.paramsB ? '' : 'est'}">${i.paramsB ? `${fr(i.paramsB, i.paramsB % 1 ? 1 : 0)}B` : '—'}</div></div>
        <div><div class="k">Version</div><div class="v" style="font-size:calc(13px * var(--fs))">${esc(b.quant)}</div></div>
        <div><div class="k">Vitesse ici</div><div class="v est">~${b.tps}<small>estimé</small></div></div>
        <div><div class="k">Contexte ici</div><div class="v ${b.context < 102400 ? 'bad' : ''}">${kTokens(b.context)}</div></div>
        <div><div class="k">Téléchargement</div><div class="v">${fr(b.gigabytes, 1)}<small>Go</small></div></div>
      </div>
      ${tags || i.license ? `<p class="why">${esc([tags, i.license ? `licence ${i.license}` : null].filter(Boolean).join(' · '))}</p>` : ''}
      <div class="foot"><button class="btn violet" data-action="hub-install" data-repo="${esc(i.repo)}" data-quant="${esc(b.quant)}" data-mmproj="${esc(i.mmproj ?? '')}">${icon.bolt} Installer et tester</button>
        <a class="btn ghost" href="https://huggingface.co/${esc(i.repo)}" target="_blank" rel="noopener">Voir</a>
        <button class="btn ghost small" data-action="hub-dismiss" data-repo="${esc(i.repo)}" title="Ne plus proposer ce modèle">Écarter</button></div>
    </article>`;
  }).join('');
  const empty = !items.length && !updates.length ? `<p class="empty">${w.error ? `Hugging Face n’a pas répondu : ${esc(w.error)}` : w.checkedAt ? 'Rien de nouveau ces 30 derniers jours qui tourne bien sur cette machine.' : 'Harn regarde une fois par jour les modèles sortis ou mis à jour sur Hugging Face, et ne garde que ceux qui tournent bien ici.'}</p>` : '';
  // Écartés faute de moteur : on les nomme, pour qu'un modèle attendu ne disparaisse pas sans raison.
  const missing = (w.items ?? []).filter((i) => i.engineMissing);
  const noEngine = missing.length ? `<p class="hub-missing">${icon.info}<span><b>Pas encore de moteur pour ${missing.length === 1 ? 'ce modèle' : `ces ${missing.length} modèles`}</b> : ${missing.map((i) => `<a href="https://huggingface.co/${esc(i.repo)}" target="_blank" rel="noopener">${esc(i.name)}</a> (architecture « ${esc(i.engineMissing)} », <button class="link" data-action="engine-find" data-arch="${esc(i.engineMissing)}" data-name="${esc(i.name)}" data-repo="${esc(i.repo)}">chercher un moteur</button>)`).join(', ')}. llama.cpp ne sait pas encore les charger.</span></p>` : '';
  return `<div>${head}<div style="display:grid;gap:12px;margin-top:16px">${upd}${empty}${cards ? `<div class="models">${cards}</div>` : ''}${noEngine}</div></div>`;
}

// ── Veille des moteurs ─────────────────────────────────────
// Chaque moteur est figé sur une version ; une fois par jour, Harn regarde si ses auteurs ont publié
// plus récent et ce que ça apporterait ici. Mettre à jour = installer à côté, repasser les modèles au
// banc, revenir en arrière si l'un échoue ou ralentit.
const shortRef = (ref) => (ref && /^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 7) : ref ?? '?');
function enginesSection() {
  const w = state.engineWatch ?? {};
  const items = w.items ?? [];
  const head = `<div class="group-title hub-head"><h2>Moteurs</h2><span>${w.checking ? 'vérification en cours…' : w.checkedAt ? `vérifié ${daysAgo(w.checkedAt)} à ${clock(w.checkedAt)}` : 'pas encore vérifié'}</span>
    <button class="btn small ghost" data-action="engines-check" ${w.checking || w.applying ? 'disabled' : ''}>Vérifier maintenant</button></div>`;
  const applying = w.applying ? `<div class="tip">${icon.info}<span><b>Mise à jour en cours</b> : ${esc(w.applying.detail ?? w.applying.id)}</span></div>` : '';
  const last = w.last && !w.applying ? `<div class="tip">${icon.info}<span><b>${esc(items.find((i) => i.id === w.last.id)?.label ?? w.last.id)} ${esc(w.last.label ?? '')}</b> : ${w.last.ok ? 'mise à jour gardée' : `version précédente remise${w.last.error ? ` (${esc(w.last.error)})` : ''}`}${(w.last.results ?? []).length ? ` · ${w.last.results.map((r) => `${esc(nameOf(r.id))} ${r.before ? fr(r.before, 1) : '—'} → ${r.after ? `${fr(r.after, 1)} tok/s` : esc(r.error ?? 'échec')}`).join(' · ')}` : ''}</span></div>` : '';
  const rows = items.filter((i) => i.status !== 'current').map((i) => {
    const target = i.target ? (i.target.tag ?? shortRef(i.target.sha)) : null;
    const models = i.models?.length ? `<p class="why">Sert ici : ${i.models.map((id) => esc(nameOf(id))).join(', ')}</p>` : '';
    const unlocks = (i.unlocks ?? []).map((u) => `<p class="why"><b>${esc(nameOf(u.id))}</b> : cette version ${esc(u.what)}</p>`).join('');
    const changes = i.changes?.length ? `<ul class="why">${i.changes.slice(0, 4).map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : '';
    const action = i.status !== 'available' ? '' : i.manual
      ? `<p class="why">À intégrer à la main : ${esc(i.manual)}.</p>`
      : `<button class="btn violet" data-action="engine-update" data-id="${esc(i.id)}" data-label="${esc(i.label)}" data-target="${esc(target)}" data-count="${i.models?.length ?? 0}" ${w.applying ? 'disabled' : ''}>${icon.bolt} Mettre à jour et mesurer</button>`;
    return `<article class="card">
      <div class="title-row"><div><h3>${esc(i.label)}</h3><div class="variant">${esc(shortRef(i.current))}${target ? ` → <a href="${esc(i.target.url)}" target="_blank" rel="noopener">${esc(target)}</a>` : ''}${i.ahead ? ` · ${fr(i.ahead)} commits` : ''}</div></div></div>
      ${i.error ? `<p class="why">${esc(i.error)}</p>` : ''}${unlocks}${models}${changes}
      ${action ? `<div class="foot">${action}</div>` : ''}
    </article>`;
  }).join('');
  const current = items.filter((i) => i.status === 'current');
  const ok = current.length ? `<p class="why">À jour : ${current.map((i) => esc(i.label)).join(', ')}.</p>` : '';
  const empty = !items.length ? `<p class="empty">Harn regarde une fois par jour si les moteurs installés ici ont une version plus récente.</p>` : '';
  return `<div>${head}<div style="display:grid;gap:12px;margin-top:16px">${applying}${last}${empty}${rows ? `<div class="models">${rows}</div>` : ''}${ok}${awaitedCards()}</div></div>`;
}

// Un modèle attendu (support-watch.mjs) : où en sont les moteurs qui pourraient le servir, avant leur
// prochaine version. Rien à installer d'ici : des liens, et ce qui a changé.
const SUPPORT = { files: 'poids publiés', merged: 'PR fusionnée', open: 'PR ouverte', asked: 'demandé', none: 'rien encore' };
function awaitedCards() {
  const items = state.supportWatch?.items ?? [];
  if (!items.length) return '';
  const link = (url, text) => `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
  return `<div class="models">${items.map((m) => {
    const engines = m.engines.map((e) => {
      const main = e.entries?.find((x) => (e.status === 'files' ? x.kind === 'files' : e.status === 'asked' ? x.kind === 'issue' : x.kind === 'pr' && x.state === e.status));
      return `<li>${link(main?.url ?? e.url, e.label)} : ${SUPPORT[e.status] ?? esc(e.status)}${e.error ? ` (pas de réponse : ${esc(e.error)})` : ''}</li>`;
    }).join('');
    const news = (m.news ?? []).slice(0, 5).map((n) => `<li>${esc(daysAgo(n.at))} : ${link(n.url, n.text)}</li>`).join('');
    return `<article class="card">
      <div class="title-row"><div><h3>${esc(m.label)}</h3><div class="variant">Modèle attendu · vérifié ${daysAgo(state.supportWatch.checkedAt)}</div></div></div>
      ${news ? `<p class="why"><b>Du nouveau</b></p><ul class="why">${news}</ul>` : ''}
      <p class="why"><b>Dans les moteurs</b></p><ul class="why">${engines}</ul>
    </article>`;
  }).join('')}</div>`;
}

// ── Modèles d'images ───────────────────────────────────────
// Leur description vient de /api/images, relue quand la liste ou les propositions changent ;
// l'avancement, de l'état diffusé.
let imageCatalog = null;
let imageCatalogKey = null;
let imageInspect = null; // { url, loading, report, error }
const imageKey = () => `${state.images?.listChangedAt ?? ''}|${state.imageWatch?.checkedAt ?? ''}|${state.imageWatch?.checking ?? ''}|${(state.imageWatch?.dismissed ?? []).length}|${Object.keys(state.images?.models ?? {}).length}`;
async function loadImageCatalog() {
  imageCatalogKey = imageKey();
  const report = await fetch('/api/images').then((r) => r.json()).catch(() => null);
  if (!report?.models) return;
  imageCatalog = report;
  if (view === 'models') renderImageModels();
  if (view === 'agents') renderAgents();
}
const gbFr = (value) => `${fr(value, value < 10 ? 1 : 0)} Go`;
// Une carte du même genre que celle d'un modèle de texte.
function imageModelCard(model) {
  const entry = state.images?.models?.[model.id] ?? {};
  const parts = downloadsFor(`image:${model.id}:`).filter((d) => !d.done);
  const percent = parts.length && parts[0].total ? Math.round((parts[0].received / parts[0].total) * 100) : null;
  const working = state.images?.job?.model === model.id;
  const badges = [];
  if (working) badges.push('<span class="badge active">Génère une image</span>');
  else if (entry.installedAt) badges.push('<span class="badge">Installé</span>');
  if (!model.fits) badges.push('<span class="badge warn" title="Votre machine a moins de mémoire que ce modèle n’en demande : lent, ou impossible">Trop gros pour cette carte</span>');
  if (model.edit) badges.push('<span class="badge" title="Sait retoucher une image qu’on lui donne">Retouche</span>');
  if (model.custom) badges.push('<span class="badge">Ajouté par vous</span>');
  const action = entry.installing ? `<div style="width:100%"><p class="why">${esc(entry.detail ?? 'Installation')}${percent !== null ? ` · ${percent} %` : ''}</p>${percent !== null ? `<div class="bar"><i style="width:${percent}%"></i></div>` : ''}</div>`
    : entry.installedAt ? `<button class="btn ghost small" data-action="image-delete" data-id="${model.id}" title="Supprimer ses fichiers${model.custom ? ' et le retirer de la liste' : ''}" ${working ? 'disabled' : ''}>${icon.trash} Supprimer</button>`
    : `<button class="btn" data-action="image-install" data-id="${model.id}">${icon.bolt} ${entry.error ? 'Réessayer' : 'Installer'}</button>${model.custom ? `<button class="btn ghost small" data-action="image-delete" data-id="${model.id}" title="Retirer de la liste">${icon.trash} Retirer</button>` : ''}`;
  return `<article class="card model ${working ? 'active' : ''} ${!model.fits && !entry.installedAt ? 'off' : ''}">
    ${badges.length ? `<div class="badges">${badges.join('')}</div>` : ''}
    <div class="title-row"><div><h3>${esc(model.name)}</h3>${model.family ? `<div class="variant">${esc(model.family)}</div>` : ''}${model.repo ? `<a class="repo" href="https://huggingface.co/${esc(model.repo)}" target="_blank" rel="noopener" title="Voir le dépôt sur Hugging Face">${esc(model.repo)} ↗</a>` : ''}</div></div>
    <p class="tagline">${esc(model.tagline ?? '')}</p>
    <div class="facts">
      <div><div class="k">Mémoire</div><div class="v ${model.fits ? '' : 'bad'}">${esc(String(model.needs).replace(/ Go.*/, ''))}<small>Go</small></div></div>
      <div><div class="k">Téléchargement</div><div class="v">${fr(model.gigabytes, model.gigabytes < 10 ? 1 : 0)}<small>Go</small></div></div>
      <div><div class="k">Dernière image</div>${entry.lastSeconds ? `<div class="v">${fr(Math.round(entry.lastSeconds))}<small>s</small></div>` : '<div class="v est">—</div>'}</div>
    </div>
    ${model.license ? `<p class="why">Licence ${esc(model.license)}</p>` : ''}
    ${entry.error && !entry.installing ? `<div class="install-error"><p>${esc(entry.error)}</p></div>` : ''}
    <div class="foot">${action}<span class="size">${gbFr(model.gigabytes)}</span></div>
  </article>`;
}
function variantLabel(v) {
  return `${v.stem.split('/').pop()} · ${v.familyName} · ${v.quant} · ${gbFr(v.gigabytes)}${v.fits ? '' : ' · trop gros pour cette machine'}`;
}
function imageInspectBlock() {
  if (!imageInspect) return '';
  if (imageInspect.loading) return '<p class="hint">Analyse du dépôt…</p>';
  if (imageInspect.error) return `<p class="hint bad">${esc(imageInspect.error)}</p>`;
  const r = imageInspect.report;
  if (r.problem) return `<p class="hint bad">${esc(r.problem)}</p>`;
  const v = r.variants[0];
  const pick = r.variants.length > 1
    ? `<select id="image-variant" class="image-variant">${r.variants.map((x) => `<option value="${esc(x.file)}">${esc(variantLabel(x))}</option>`).join('')}</select>`
    : `<p class="hint">${esc(variantLabel(v))}</p>`;
  return `<div class="image-inspect">
      <div><h3>${esc(r.name)}</h3>
      <p>${esc(v.familyName)}${v.edit ? ' · sait retoucher une image' : ''} · demande ${fr(Math.ceil(v.needs.vramGiB))} Go de mémoire graphique${r.license ? ` · licence ${esc(r.license)}` : ''}</p>
      ${pick}
      <p class="hint">Harn prend la version qui tient sur votre carte et ajoute le décodeur et le lecteur de consigne de la famille ${esc(v.familyName)}.</p></div>
      <div class="acts"><button class="btn primary small" data-action="image-add" data-repo="${esc(r.repo)}" data-file="${esc(v.file)}">Installer</button></div>
    </div>`;
}
function imageSuggestionCard(i) {
  return `<article class="card model hub">
    <div class="badges"><span class="badge">♥ ${fr(i.likes)}</span>${i.edit ? '<span class="badge">Retouche</span>' : ''}</div>
    <div class="title-row"><div><h3>${esc(i.name)}</h3><div class="variant">${esc(i.familyName)} · ${esc(i.quant)}</div><a class="repo" href="https://huggingface.co/${esc(i.repo)}" target="_blank" rel="noopener">${esc(i.repo)} ↗</a></div></div>
    <div class="facts">
      <div><div class="k">Mémoire</div><div class="v">${fr(Math.ceil(i.needs.vramGiB))}<small>Go</small></div></div>
      <div><div class="k">Téléchargement</div><div class="v">${fr(i.gigabytes, i.gigabytes < 10 ? 1 : 0)}<small>Go</small></div></div>
    </div>
    ${i.license ? `<p class="why">Licence ${esc(i.license)}</p>` : ''}
    <div class="foot"><button class="btn violet" data-action="image-add" data-repo="${esc(i.repo)}" data-file="${esc(i.file)}">${icon.bolt} Installer</button>
      <button class="btn ghost small" data-action="image-hub-dismiss" data-repo="${esc(i.repo)}" title="Ne plus proposer ce modèle">Écarter</button></div>
  </article>`;
}
// Trois zones : la liste (redessinée avec l'avancement), le dépôt analysé et les propositions.
// Le formulaire reste hors de ces zones : ce qui est en train d'être tapé ne s'efface pas.
function renderImageModels() {
  if (!imageCatalog || imageCatalogKey !== imageKey()) loadImageCatalog();
  if (!imageCatalog) return paint('image-models', '<p class="empty">Lecture…</p>');
  const w = imageCatalog.watch ?? {};
  const suggestions = imageCatalog.suggestions ?? [];
  paint('image-models', imageCatalog.models.map(imageModelCard).join(''));
  const installed = imageCatalog.models.filter((m) => m.installed).length;
  paint('image-count', installed ? String(installed) : '');
  paint('image-inspect', imageInspectBlock());
  paint('image-hub', `<div class="group-title hub-head"><h2>Proposés pour votre carte</h2><span>${w.checking ? 'recherche en cours…' : w.checkedAt ? `vérifié ${daysAgo(w.checkedAt)} à ${clock(w.checkedAt)}` : 'pas encore vérifié'}</span>
      <button class="btn small ghost" data-action="image-hub-check" ${w.checking ? 'disabled' : ''}>Vérifier maintenant</button></div>
    ${suggestions.length ? `<div class="models">${suggestions.map(imageSuggestionCard).join('')}</div>` : `<p class="empty">${w.error ? `Hugging Face n’a pas répondu : ${esc(w.error)}` : w.checkedAt ? 'Rien de plus à proposer pour cette machine : les familles qui tiennent sur votre carte sont déjà dans la liste.' : 'Harn regarde une fois par jour les modèles d’images les plus appréciés sur Hugging Face, et ne garde que ceux qui tournent sur cette machine.'}</p>`}`);
}

// ── Modèles de voix ────────────────────────────────────────
// Leur description vient de /api/voice, relue quand l'état de la voix change (installation,
// marche, voix clonées, choix) ou ce que prêtent les autres machines.
let voiceCatalog = null;
let voiceCatalogKey = null;
let voiceAdding = null; // { url, error }
const voiceKey = () => JSON.stringify([state.voice ?? null, state.voiceRemote ?? null, state.runtimes?.['vllm-omni']?.installedAt ?? null]);
async function loadVoiceCatalog() {
  voiceCatalogKey = voiceKey();
  const report = await fetch('/api/voice').then((r) => r.json()).catch(() => null);
  if (!report?.models) return;
  voiceCatalog = report;
  if (view === 'models') renderVoiceModels();
  if (view === 'agents') renderAgents();
}
const voiceKindText = (m) => (m.kind === 'clone' ? 'imite la voix d’un extrait que vous fournissez' : m.kind === 'preset' ? `voix : ${m.voices.join(', ')}` : 'genre de voix non pris en charge');
function voiceModelCard(m, report) {
  const working = report.running === m.id;
  const status = working ? report.status : null;
  const lentBy = (report.remote ?? []).filter((r) => r.models.some((x) => x.id === m.id)).map((r) => r.peer);
  const chosen = report.choice?.model === m.id;
  const badges = [];
  if (status === 'ready') badges.push('<span class="badge active">En marche</span>');
  else if (status === 'starting') badges.push('<span class="badge active">Démarre…</span>');
  else if (m.installed) badges.push('<span class="badge">Installé</span>');
  if (chosen) badges.push('<span class="badge upgrade" title="La voix que disent les agents">Voix des agents</span>');
  if (!m.needMiB && report.canInstall) badges.push('<span class="badge warn">Pas validé sur cette carte</span>');
  else if (m.needMiB && !m.fits) badges.push('<span class="badge warn">Plus gros que votre carte</span>');
  for (const peer of lentBy) badges.push(`<span class="badge" title="Une autre machine Harn reliée le fait tourner pour celle-ci">Prêté par ${esc(peer)}</span>`);
  if (m.custom) badges.push('<span class="badge">Ajouté par vous</span>');
  const action = m.installing ? `<p class="why">${esc(m.detail ?? 'Installation')}</p>`
    : m.installed ? `${working && status === 'ready' ? '<button class="btn" data-action="voice-stop">Arrêter</button>' : `<button class="btn primary" data-action="voice-start" data-id="${esc(m.id)}" ${report.status === 'starting' ? 'disabled' : ''}>Démarrer</button>`}
        <button class="btn ghost small" data-action="voice-delete" data-id="${esc(m.id)}" title="Supprimer ses fichiers${m.custom ? ' et le retirer de la liste' : ''}" ${working && status === 'starting' ? 'disabled' : ''}>${icon.trash} Supprimer</button>`
    : report.canInstall && !m.needMiB ? '<p class="why">Pas encore validé sur cette carte : il s’installe sur une autre machine Harn reliée, qui le prête.</p>'
    : report.canInstall ? `<button class="btn" data-action="voice-install" data-id="${esc(m.id)}">${icon.bolt} ${m.error ? 'Réessayer' : 'Installer'}</button>${m.custom ? `<button class="btn ghost small" data-action="voice-delete" data-id="${esc(m.id)}" title="Retirer de la liste">${icon.trash} Retirer</button>` : ''}`
    : '';
  const kind = m.kind === 'clone' ? 'Clonage' : m.kind === 'preset' ? `${m.voices.length} voix` : '—';
  const off = !m.installed && !lentBy.length && (!report.canInstall || !m.needMiB || !m.fits);
  return `<article class="card model ${status === 'ready' || status === 'starting' ? 'active' : ''} ${off ? 'off' : ''}">
    ${badges.length ? `<div class="badges">${badges.join('')}</div>` : ''}
    <div class="title-row"><div><h3>${esc(m.name)}</h3>${m.familyName ? `<div class="variant">${esc(m.familyName)}</div>` : ''}<a class="repo" href="https://huggingface.co/${esc(m.repo)}" target="_blank" rel="noopener" title="Voir le dépôt sur Hugging Face">${esc(m.repo)} ↗</a>${m.installed ? `<button class="model-id" data-action="copy-text" data-text="${esc(m.id)}" title="Le nom à mettre dans le champ « model » de /v1/audio/speech · cliquer pour copier">${icon.copy}<span>${esc(m.id)}</span></button>` : ''}</div></div>
    <p class="tagline">${esc(m.tagline ?? '')}</p>
    <div class="facts">
      <div title="Mémoire graphique prise en marche"><div class="k">Mémoire</div>${m.needMiB ? `<div class="v ${m.fits ? '' : 'bad'}">~${fr(m.needMiB / 1024, 1)}<small>Go</small></div>` : '<div class="v est">—</div>'}</div>
      <div><div class="k">Téléchargement</div><div class="v">${fr(m.gigabytes, m.gigabytes < 10 ? 1 : 0)}<small>Go</small></div></div>
      <div title="${esc(voiceKindText(m))}"><div class="k">Voix</div><div class="v" style="font-size:calc(14px * var(--fs))">${esc(kind)}</div></div>
    </div>
    <p class="why">${esc(voiceKindText(m))}${m.license ? ` · licence ${esc(m.license)}` : ''}</p>
    ${m.error && !m.installing ? `<div class="install-error"><p>${esc(m.error)}</p></div>` : ''}
    ${working && status === 'error' && report.error ? `<div class="install-error"><p>${esc(report.error)}</p></div>` : ''}
    <div class="foot">${action}<span class="size">${gbFr(m.gigabytes)}</span></div>
  </article>`;
}
// Les modèles qu'on peut faire parler : ceux d'ici, puis ceux des machines reliées.
function voiceChoices(report) {
  const here = report.canInstall ? report.models.filter((m) => m.installed).map((m) => ({ id: m.id, name: m.name, kind: m.kind, voices: m.voices, where: null })) : [];
  const seen = new Set(here.map((m) => m.id));
  const lent = (report.remote ?? []).flatMap((r) => r.models.map((m) => ({ id: m.id, name: m.name ?? m.id, kind: m.kind, voices: m.voices ?? [], where: r.peer })));
  return [...here, ...lent.filter((m) => !seen.has(m.id) && seen.add(m.id))];
}
function voiceSelectBlock(report) {
  const choices = voiceChoices(report);
  if (!choices.length) return `<p class="hint">${report.canInstall ? 'Installez un modèle de voix ci-dessus : il deviendra la voix des agents.' : 'Cette machine n’a ni carte Nvidia ni Radeon RDNA4 avec Podman : installez un modèle de voix dans le Harn d’une machine qui en a une, puis reliez-la (« Autres machines Harn », dans la vue Machine). Elle prêtera sa voix.'}</p>`;
  const c = report.choice ?? {};
  const current = choices.find((m) => m.id === c.model) ?? choices[0];
  const voices = current.kind === 'preset' ? current.voices.map((v) => [v, v]) : report.samples.map((x) => [x.id, x.name]);
  const voicePick = voices.length
    ? `<select data-voice-select="voice" aria-label="Voix">${voices.map(([id, label]) => `<option value="${esc(id)}" ${id === c.voice ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`
    : '<span class="hint bad">Ce modèle imite une voix : ajoutez une voix clonée ci-dessous.</span>';
  const langPick = current.kind === 'clone' ? '' : `<select data-voice-select="language" aria-label="Langue">${report.languages.map(([code, label]) => `<option value="${code}" ${code === c.language ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
  return `<div class="voice-pick">
      <select data-voice-select="model" aria-label="Modèle de voix">${choices.map((m) => `<option value="${esc(m.id)}" ${m.id === current.id ? 'selected' : ''}>${esc(m.name)}${m.where ? ` · sur ${esc(m.where)}` : ''}</option>`).join('')}</select>
      ${voicePick}${langPick}
      <button class="btn small" type="button" data-action="voice-preview" ${voices.length ? '' : 'disabled'}>Écouter</button>
    </div>
    <p class="hint">La première écoute démarre le modèle : une à deux minutes. Le modèle de texte est déchargé s’il manque de place sur la carte, puis rechargé.</p>`;
}
function voiceSampleRows(report) {
  if (!report.samples.length) return '<p class="hint">Aucune. Un extrait de 5 à 15 secondes d’une seule personne, sans musique ni bruit, avec ce qui y est dit mot pour mot.</p>';
  const lang = (code) => report.languages.find(([c]) => c === code)?.[1] ?? code;
  return report.samples.map((x) => `<div class="image-model"><div><h3>${esc(x.name)}</h3>
      <p class="hint">${x.text ? `« ${esc(x.text.length > 140 ? `${x.text.slice(0, 140)}…` : x.text)} »` : 'sans transcription : seul le timbre est imité'} · ${esc(lang(x.language))} · ${fr(Math.round(x.bytes / 1024))} Ko</p></div>
    <div class="acts"><button class="btn ghost small" data-action="voice-sample-delete" data-id="${esc(x.id)}" title="Supprimer cette voix" aria-label="Supprimer ${esc(x.name)}">${icon.trash}</button></div></div>`).join('');
}
function renderVoiceModels() {
  if (!voiceCatalog || voiceCatalogKey !== voiceKey()) loadVoiceCatalog();
  if (!voiceCatalog) return paint('voice-models', '<p class="empty">Lecture…</p>');
  const report = voiceCatalog;
  const installed = report.models.filter((m) => m.installed).length;
  const lent = (report.remote ?? []).reduce((n, r) => n + r.models.length, 0);
  paint('voice-count', installed + lent ? String(installed + lent) : '');
  const failed = report.status === 'error' && report.error && !report.running ? `<p class="hint bad">${esc(report.error)}</p>` : '';
  paint('voice-models', `${failed}${report.canInstall ? '' : '<p class="hint">vLLM-Omni ne tourne ici qu’avec une carte Nvidia, ou une Radeon RDNA4 avec Podman : les modèles s’installent sur une autre machine Harn reliée à celle-ci, qui les prête.</p>'}<div class="models">${report.models.map((m) => voiceModelCard(m, report)).join('')}</div>`);
  paint('voice-select', voiceSelectBlock(report));
  paint('voice-samples', voiceSampleRows(report));
  paint('voice-add-status', voiceAdding?.error ? `<p class="hint bad">${esc(voiceAdding.error)}</p>` : '');
  paint('voice-sample-langs', report.languages.map(([code, label]) => `<option value="${code}" ${code === 'French' ? 'selected' : ''}>${esc(label)}</option>`).join(''));
}

// ── Stockage des modèles ──────────────────────────────────
// Les emplacements (models/ et des disques secondaires) et ce qui est où. Lu à l'ouverture de la vue
// Machine, relu toutes les 5 s tant qu'un déplacement tourne.
let storage = null;
let storageAt = 0;
async function loadStorage({ force = false } = {}) {
  if (!force && Date.now() - storageAt < 5000) return storage;
  storageAt = Date.now();
  const report = await fetch('/api/storage').then((r) => r.json()).catch(() => null);
  if (report?.roots) storage = report;
  if (view === 'machine') renderStorage();
  return storage;
}
const rootName = (root) => (root.main ? 'Principal (models/)' : root.dir);
const freeText = (root) => (!root.mounted ? 'disque absent' : root.freeBytes === null ? '' : `${fr(root.freeBytes / 1e9, 0)} Go libres`);
function renderStorage() {
  if (!storage) return paint('storage-body', '<p class="empty">Lecture…</p>');
  const moving = storage.units.some((u) => u.moving);
  if (moving) setTimeout(() => loadStorage({ force: true }), 5000);
  const mounted = storage.roots.filter((r) => r.mounted);
  const rootRows = storage.roots.map((r) => `<div class="image-model"><div><h3>${esc(rootName(r))}${r.default ? ' <span class="badge upgrade">Par défaut</span>' : ''}${r.mounted ? '' : ' <span class="badge warn">Disque absent</span>'}</h3>
      <p class="hint">${esc(freeText(r))}${r.totalBytes ? ` sur ${fr(r.totalBytes / 1e9, 0)} Go` : ''} · ${fr(storage.units.filter((u) => u.root === r.dir).reduce((n, u) => n + (u.bytes ?? 0), 0) / 1e9, 0)} Go de modèles</p></div>
      <div class="acts">${r.default ? '' : `<button class="btn ghost small" data-action="storage-default" data-id="${esc(r.dir)}" title="Là où vont les installations lancées sans choix (par pi)">Par défaut</button>`}${r.main ? '' : `<button class="btn ghost small" data-action="storage-remove" data-id="${esc(r.dir)}" title="Retirer cet emplacement de Harn (le dossier reste)">${icon.trash}</button>`}</div></div>`).join('');
  const units = [...storage.units].sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
  const unitRows = units.map((u) => {
    const where = storage.roots.find((r) => r.dir === u.root);
    const targets = mounted.filter((r) => r.dir !== u.root);
    const action = u.moving ? `<span class="hint">Déplacement vers ${esc(rootName(storage.roots.find((r) => r.dir === u.moving.to) ?? { dir: u.moving.to }))}…</span>`
      : u.missing ? '<span class="hint bad">Disque absent</span>'
      : targets.map((r) => `<button class="btn ghost small" data-action="storage-move" data-id="${esc(u.rel)}" data-root="${esc(r.dir)}">→ ${esc(r.main ? 'principal' : r.dir.split('/').slice(-3).join('/'))}</button>`).join('');
    return `<div class="storage-row"><div><strong>${esc(u.label)}</strong><span class="hint"> · ${u.bytes === null ? '…' : `${fr(u.bytes / 1e9, u.bytes < 1e10 ? 1 : 0)} Go`} · ${esc(where ? (where.main ? 'principal' : 'secondaire') : u.root ?? '')}</span></div><div class="acts">${action}</div></div>`;
  }).join('');
  paint('storage-body', `<div class="image-list">${rootRows}</div>
    <h3 style="margin:16px 0 8px">Modèles</h3>
    ${storage.roots.length > 1 ? '' : '<p class="hint" style="margin:0 0 8px">Ajoutez un dossier sur un autre disque (ci-dessus) : chaque modèle aura alors un bouton pour l’y déplacer.</p>'}
    <div class="storage-units">${unitRows}</div>`);
}
// Avant une installation : sur quel disque ? null : le principal (ou rien à choisir) ; undefined : annulé.
function chooseStorage(what) {
  return loadStorage({ force: true }).then((report) => {
    const roots = (report?.roots ?? []).filter((r) => r.mounted);
    if (roots.length < 2) return null;
    return new Promise((resolve) => {
      const dialog = document.createElement('dialog');
      dialog.className = 'storage-dialog card';
      dialog.innerHTML = `<h3>Où installer ${esc(what)} ?</h3>
        <div class="storage-choices">${roots.map((r) => `<button class="btn ${r.default ? 'primary' : ''}" value="${esc(r.dir)}">${esc(rootName(r))}<small>${esc(freeText(r))}</small></button>`).join('')}</div>
        <button class="btn ghost small" value="">Annuler</button>`;
      dialog.addEventListener('click', (event) => {
        const b = event.target.closest('button');
        if (!b) return;
        dialog.close();
        dialog.remove();
        resolve(b.value ? b.value : undefined);
      });
      dialog.addEventListener('cancel', () => { dialog.remove(); resolve(undefined); });
      document.body.append(dialog);
      dialog.showModal();
    });
  });
}

// ── Musique ───────────────────────────────────────────────
// Les modèles (ACE-Step), le dossier des morceaux, un formulaire d'essai et les derniers morceaux.
// Le formulaire reste monté : seuls les modèles, l'état du serveur et la liste se redessinent.
let musicCatalog = null;
let musicCatalogKey = null;
let musicAdding = null; // { url, error }
const musicKey = () => JSON.stringify([state.music ?? null, state.runtimes?.['ace-step']?.installedAt ?? null]);
async function loadMusicCatalog() {
  musicCatalogKey = musicKey();
  const report = await fetch('/api/music').then((r) => r.json()).catch(() => null);
  if (!report?.models) return;
  musicCatalog = report;
  if (view === 'models') renderMusicModels();
}
const MUSIC_TASK_LABELS = { text2music: 'un morceau', lego: 'une piste', extract: 'un isolement de piste', complete: 'un complément', repaint: 'une retouche', cover: 'une reprise' };
function musicModelCard(m, report) {
  const working = report.running === m.id;
  const status = working ? report.status : null;
  const badges = [];
  if (status === 'ready') badges.push('<span class="badge active">En marche</span>');
  else if (status === 'starting') badges.push('<span class="badge active">Démarre…</span>');
  else if (m.installed) badges.push('<span class="badge">Installé</span>');
  if (m.installed && report.selected === m.id) badges.push('<span class="badge upgrade" title="Celui que prend une demande sans « model »">Par défaut</span>');
  if (m.custom) badges.push('<span class="badge">Ajouté par vous</span>');
  if (!m.measured) badges.push('<span class="badge warn" title="Mémoire estimée, pas mesurée">Pas mesuré</span>');
  else if (!m.fits) badges.push('<span class="badge warn">Plus gros que votre carte</span>');
  const action = m.installing ? `<p class="why">${esc(m.detail ?? 'Installation')}</p>`
    : m.installed ? `${working && status === 'ready' ? '<button class="btn" data-action="music-stop">Arrêter</button>' : `<button class="btn primary" data-action="music-start" data-id="${esc(m.id)}" ${report.status === 'starting' ? 'disabled' : ''}>Démarrer</button>`}
        ${report.selected === m.id ? '' : `<button class="btn ghost small" data-action="music-select" data-id="${esc(m.id)}">Par défaut</button>`}
        <button class="btn ghost small" data-action="music-delete" data-id="${esc(m.id)}" title="Supprimer ses fichiers" ${working && status === 'starting' ? 'disabled' : ''}>${icon.trash} Supprimer</button>`
    : report.canInstall ? `<button class="btn" data-action="music-install" data-id="${esc(m.id)}">${icon.bolt} ${m.error ? 'Réessayer' : 'Installer'}</button>${m.custom ? `<button class="btn ghost small" data-action="music-delete" data-id="${esc(m.id)}" title="Retirer de la liste">${icon.trash} Retirer</button>` : ''}`
    : '';
  return `<article class="card model ${status === 'ready' || status === 'starting' ? 'active' : ''} ${!m.installed && (!report.canInstall || !m.fits) ? 'off' : ''}">
    ${badges.length ? `<div class="badges">${badges.join('')}</div>` : ''}
    <div class="title-row"><div><h3>${esc(m.name)}</h3><div class="variant">ACE-Step 1.5</div><a class="repo" href="https://huggingface.co/${esc(m.repo)}" target="_blank" rel="noopener">${esc(m.repo)} ↗</a>${m.installed ? `<button class="model-id" data-action="copy-text" data-text="${esc(m.id)}" title="Le nom à mettre dans le champ « model » de /v1/audio/music · cliquer pour copier">${icon.copy}<span>${esc(m.id)}</span></button>` : ''}</div></div>
    <p class="tagline">${esc(m.tagline)}</p>
    <div class="facts">
      <div title="Mémoire graphique prise en marche"><div class="k">Mémoire</div><div class="v ${m.fits ? '' : 'bad'} ${m.measured ? '' : 'est'}">~${fr(m.needMiB / 1024, 0)}<small>Go</small></div></div>
      <div><div class="k">Téléchargement</div><div class="v">${fr(m.gigabytes, 0)}<small>Go</small></div></div>
      <div title="Durée du dernier morceau généré"><div class="k">Dernier</div><div class="v">${m.lastSeconds ? `${fr(m.lastSeconds, 0)}<small>s</small>` : '—'}</div></div>
    </div>
    <p class="why">Licence ${esc(m.license)}</p>
    ${m.error && !m.installing ? `<div class="install-error"><p>${esc(m.error)}</p></div>` : ''}
    ${working && status === 'error' && report.error ? `<div class="install-error"><p>${esc(report.error)}</p></div>` : ''}
    <div class="foot">${action}<span class="size">${gbFr(m.gigabytes)}</span></div>
  </article>`;
}
function renderMusicModels() {
  if (!musicCatalog || musicCatalogKey !== musicKey()) loadMusicCatalog();
  if (!musicCatalog) return paint('music-models', '<p class="empty">Lecture…</p>');
  const report = musicCatalog;
  const installed = report.models.filter((m) => m.installed).length;
  paint('music-count', installed ? String(installed) : '');
  const failed = report.status === 'error' && report.error && !report.running ? `<p class="hint bad">${esc(report.error)}</p>` : '';
  const job = report.job ? `<p class="hint">${esc(report.job.who)} demande ${esc(MUSIC_TASK_LABELS[report.job.task] ?? report.job.task)}…</p>` : '';
  paint('music-add-status', musicAdding?.error ? `<p class="hint bad">${esc(musicAdding.error)}</p>` : '');
  paint('music-models', `${failed}${job}${report.canInstall ? '' : '<p class="hint">La musique demande Linux et une carte Nvidia ou une Radeon.</p>'}<div class="models">${report.models.map((m) => musicModelCard(m, report)).join('')}</div>`);
}

// ── Combo ─────────────────────────────────────────────────
// Le combo d'ici et ceux des autres machines arrivent avec l'état ; les modèles qu'on peut
// combiner viennent de /api/combo (relu quand les modèles installés changent, et chaque minute
// pour ceux des autres machines).
let comboChoicesList = null;
// Les combos qu'on appelle par leur nom (« texte+voix ») : mesurés pour cette carte ou déjà lancés ici.
let comboPresetsList = [];
let comboChoicesKey = null;
let comboPlanShown = null; // { plan } ou { error }
let comboBusy = false;
const comboKey = () => JSON.stringify([Object.keys(state.models ?? {}).filter((id) => state.models[id].installedAt), voiceKey(), Math.floor(Date.now() / 60_000)]);
async function loadComboChoices() {
  comboChoicesKey = comboKey();
  const report = await fetch('/api/combo').then((r) => r.json()).catch(() => null);
  if (!report?.choices) return;
  comboChoicesList = report.choices;
  comboPresetsList = report.presets ?? [];
  if (view === 'models') renderCombo();
}
const comboGb = (mib) => `${fr(mib / 1024, 1)} Go`;
const comboK = (tokens) => `${Math.round(tokens / 1024)}k`;
function comboMembers(models) {
  return models.map((m) => `${esc(m.name)} (${m.kind === 'voice' ? `voix${m.compact ? ' compacte, fp8' : ''}` : `${comboK(m.context ?? 0)} de contexte${m.benchContext && m.benchContext !== m.context ? ` au lieu de ${comboK(m.benchContext)}` : ''}`}, ${comboGb(m.needMiB ?? 0)})`).join(' + ');
}
const comboStatusText = { starting: 'Démarre…', ready: 'En marche', error: 'Échec' };
function comboRow(combo, where, machine) {
  const b = combo.budget;
  const text = (combo.models ?? []).find((m) => m.kind !== 'voice');
  return `<article class="card model ${combo.status === 'error' ? '' : 'active'}">
    <div class="badges"><span class="badge ${combo.status === 'error' ? 'warn' : 'active'}">${comboStatusText[combo.status] ?? esc(combo.status)}</span><span class="badge">${where}</span></div>
    <div class="title-row"><div><h3>${(combo.models ?? []).map((m) => esc(m.name)).join(' + ')}</h3></div></div>
    <p class="tagline">${comboMembers(combo.models ?? [])}</p>
    <div class="facts">
      <div><div class="k">Contexte</div>${text?.context ? `<div class="v">${comboK(text.context)}</div>` : '<div class="v est">—</div>'}</div>
      <div><div class="k">Prévu</div>${b ? `<div class="v">${fr(b.usedMiB / 1024, 1)}<small>Go</small></div>` : '<div class="v est">—</div>'}</div>
      <div><div class="k">Disponible</div>${b ? `<div class="v">${fr(b.availableMiB / 1024, 1)}<small>Go</small></div>` : '<div class="v est">—</div>'}</div>
    </div>
    <p class="why">${comboKeepText(combo)}${b ? ` · carte de ${comboGb(b.totalMiB)}, bureau et marge déduits` : ''}</p>
    ${combo.error ? `<div class="install-error"><p>${esc(combo.error)}</p></div>` : ''}
    <div class="foot"><button class="btn ghost" data-action="combo-stop" ${machine ? `data-id="${esc(machine)}"` : ''} title="Décharge ses deux modèles">${icon.power} ${combo.status === 'error' ? 'Effacer' : 'Arrêter'}</button></div>
  </article>`;
}
function comboPresetCard(p) {
  const running = state.combo && p.models.every((m) => (state.combo.models ?? []).some((x) => x.id === m.id));
  const badges = [];
  if (running) badges.push(`<span class="badge active">${comboStatusText[state.combo.status] ?? 'En marche'}</span>`);
  if (p.measured) badges.push('<span class="badge upgrade" title="Essayé et mesuré sur ce modèle de carte">Mesuré sur cette carte</span>');
  else if (p.last) badges.push('<span class="badge">Déjà lancé ici</span>');
  if (p.models.some((m) => m.kind === 'voice')) badges.push('<span class="badge">Texte + voix</span>');
  if (p.vision) badges.push(`<span class="badge icon" title="Vision : comprend les images" aria-label="Vision : comprend les images">${icon.eye}</span>`);
  const context = p.last?.context ?? p.context;
  return `<article class="card model ${running ? 'active' : ''}">
    <div class="badges">${badges.join('')}</div>
    <div class="title-row"><div><h3>${esc(p.name)}</h3><div class="variant">${p.models.map((m) => (m.kind === 'voice' ? 'voix' : 'texte')).join(' + ')}</div><button class="model-id" data-action="copy-text" data-text="${esc(p.id)}" title="Le nom à mettre dans le champ « model » : la requête lance le combo s’il ne tourne pas · cliquer pour copier">${icon.copy}<span>${esc(p.id)}</span></button></div></div>
    ${p.note ? `<p class="tagline">${esc(p.note)}</p>` : ''}
    <div class="facts">
      <div title="Contexte du modèle de texte dans le combo"><div class="k">Contexte</div>${context ? `<div class="v">${comboK(context)}</div>` : '<div class="v est">—</div>'}</div>
      <div title="Mémoire graphique prévue pour les deux modèles"><div class="k">Mémoire</div>${p.last?.usedMiB ? `<div class="v">${fr(p.last.usedMiB / 1024, 1)}<small>Go</small></div>` : '<div class="v est">—</div>'}</div>
      <div title="Temps du dernier démarrage ici"><div class="k">Prêt en</div>${p.last?.seconds ? `<div class="v">${fr(p.last.seconds)}<small>s</small></div>` : '<div class="v est">—</div>'}</div>
    </div>
    ${p.last ? `<p class="why">Dernier lancement ici ${daysAgo(p.last.at)} à ${clock(p.last.at)}</p>` : ''}
    <div class="foot">${running ? `<button class="btn ghost" data-action="combo-stop" title="Décharge ses deux modèles">${icon.power} Arrêter</button>` : `<button class="btn primary" data-action="combo-preset" data-id="${esc(p.id)}" ${comboBusy || state.combo ? 'disabled' : ''}>${icon.power} Lancer</button>`}</div>
  </article>`;
}
function comboOptions(choices, selected) {
  const option = (m) => `<option value="${esc(m.id)}" ${m.id === selected ? 'selected' : ''}>${m.kind === 'voice' ? '🔊 ' : ''}${esc(m.name)}</option>`;
  return `<option value="">Choisir…</option>${choices.here.length ? `<optgroup label="Ici">${choices.here.map(option).join('')}</optgroup>` : ''}${choices.machines.map((machine) => `<optgroup label="Sur ${esc(machine.name)}">${machine.models.map(option).join('')}</optgroup>`).join('')}`;
}
// keep : un Harn récent ; idleMinutes : une machine reliée pas encore à jour.
const comboKeepText = (combo) => {
  if (combo.keep === true || (combo.keep === undefined && !combo.idleMinutes)) return 'Épinglé : garde la carte jusqu’à son arrêt';
  if (combo.keep === false) return 'Reste chargé ; cède la carte au modèle qui la demande quand il ne sert pas';
  return `S’arrête après ${combo.idleMinutes} min sans requête`;
};
function renderCombo() {
  if (!comboChoicesList || comboChoicesKey !== comboKey()) loadComboChoices();
  const remote = state.comboRemote ?? [];
  const rows = [...(state.combo ? [comboRow(state.combo, 'sur cette machine', null)] : []), ...remote.map((r) => comboRow(r.combo, `sur ${esc(r.peer)}`, r.peerId))];
  paint('combo-count', rows.length ? `${rows.length} en marche` : comboPresetsList.length ? String(comboPresetsList.length) : '');
  paint('combo-current', rows.length ? `<div class="models">${rows.join('')}</div>` : '<p class="hint">Aucun combo en cours.</p>');
  paint('combo-presets', comboPresetsList.length ? `<div class="models">${comboPresetsList.map(comboPresetCard).join('')}</div>` : '<p class="hint">Aucun combo prêt pour cette carte : un combo lancé ici avec succès s’y ajoute.</p>');
  if (!comboChoicesList) return paint('combo-form', '<p class="empty">Lecture…</p>');
  const value = (id) => document.getElementById(id)?.value ?? '';
  const min = value('combo-min');
  const keep = document.getElementById('combo-keep')?.checked ?? false;
  paint('combo-form', `<form class="voice-pick" data-form="combo">
      <select id="combo-a" aria-label="Premier modèle">${comboOptions(comboChoicesList, value('combo-a'))}</select>
      <select id="combo-b" aria-label="Second modèle">${comboOptions(comboChoicesList, value('combo-b'))}</select>
      <select id="combo-min" aria-label="Contexte minimal du texte">${[['', 'Contexte : le plus grand qui tient'], ['32768', 'Au moins 32k'], ['65536', 'Au moins 64k'], ['98304', 'Au moins 96k']].map(([v, l]) => `<option value="${v}" ${v === min ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <label class="hint"><input type="checkbox" id="combo-keep" ${keep ? 'checked' : ''}> Épingler (ne cède pas la carte aux autres modèles)</label>
      <button class="btn small" type="button" data-action="combo-plan" ${comboBusy ? 'disabled' : ''}>Prévoir</button>
      <button class="btn small primary" type="submit" ${comboBusy ? 'disabled' : ''}>${comboBusy ? 'Démarrage…' : 'Lancer'}</button>
    </form>`);
  const shown = comboPlanShown;
  paint('combo-plan', !shown ? '' : shown.error ? `<p class="hint bad">${esc(shown.error)}</p>`
    : shown.plan.ok ? `<p class="hint">Ça tient${shown.machine ? ` sur ${esc(shown.machine)}` : ''} : ${comboMembers(shown.plan.models)}. Il reste ${comboGb(shown.plan.budget.spareMiB)} au-delà de la marge.</p>`
    : `<p class="hint bad">${esc(shown.plan.problem)}</p>`);
}
function comboAsked() {
  const value = (id) => document.getElementById(id)?.value ?? '';
  const models = [value('combo-a'), value('combo-b')];
  if (models.some((m) => !m)) throw new Error('Choisissez deux modèles');
  return { models, ...(value('combo-min') ? { minContext: Number(value('combo-min')) } : {}), keep: document.getElementById('combo-keep')?.checked ?? false };
}

// ── Tri des modèles ─────────────────────────────────────────
// « Récents » : le modèle chargé, puis la dernière utilisation par un client (pi, un agent, une
// clé ; pas les bancs de Harn). Les autres critères dans les deux sens. Un modèle sans valeur
// (jamais utilisé, vitesse inconnue) passe toujours en fin de liste. Choix gardé dans ce navigateur.
const SORTS = [
  ['recent', 'Récents', (m) => (state.active?.modelId === m.id ? Infinity : Date.parse(state.profiles[m.id]?.lastUsedAt ?? '') || null)],
  ['size', 'Taille', (m) => m.paramsB ?? null],
  ['iq', 'Intelligence', (m) => iqOf(m.id).value],
  ['speed', 'Vitesse', (m) => state.profiles[m.id]?.bench?.winner?.tps ?? verdictOf(m.id)?.tps ?? null],
  ['rating', 'Note globale', (m) => verdictOf(m.id)?.rating ?? m.rating?.score ?? null],
];
let modelSort = { key: 'recent', dir: 'desc' };
try { modelSort = { ...modelSort, ...JSON.parse(localStorage.getItem('harn.model-sort') ?? '{}') }; } catch {}
if (!SORTS.some(([key]) => key === modelSort.key)) modelSort.key = 'recent';
function sortModels(list, fallback) {
  const value = SORTS.find(([key]) => key === modelSort.key)[2];
  const sign = modelSort.dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    const va = value(a); const vb = value(b);
    if (va === null || vb === null) return (va === null) - (vb === null) || fallback(a, b);
    return (va - vb) * sign || fallback(a, b);
  });
}
function sortBar() {
  const recent = modelSort.key === 'recent';
  return `<div class="sort-bar" role="group" aria-label="Trier les modèles">
    <span>Trier par</span>
    <div class="modes">${SORTS.map(([key, label]) => `<button type="button" data-action="model-sort" data-id="${key}" class="${modelSort.key === key ? 'on' : ''}" aria-pressed="${modelSort.key === key}">${label}</button>`).join('')}</div>
    <button type="button" class="btn small ghost" data-action="model-sort-dir" title="Inverser l’ordre">${recent
      ? (modelSort.dir === 'desc' ? '↓ Plus récent d’abord' : '↑ Plus ancien d’abord')
      : (modelSort.dir === 'desc' ? '↓ Décroissant' : '↑ Croissant')}</button>
  </div>`;
}

const MODEL_TABS = [['text', 'Texte'], ['images', 'Images'], ['voice', 'Voix'], ['music', 'Musique'], ['combo', 'Combos']];
let modelTab = (() => { try { return localStorage.getItem('harn.models-tab') ?? 'text'; } catch { return 'text'; } })();
if (!MODEL_TABS.some(([key]) => key === modelTab)) modelTab = 'text';
// Changer d'onglet ne redessine rien : les panneaux restent montés (et ce qui est tapé dans leurs formulaires).
function showModelTab(key) {
  modelTab = key;
  try { localStorage.setItem('harn.models-tab', key); } catch {}
  for (const b of app.querySelectorAll('[data-action="models-tab"]')) { const on = b.dataset.id === key; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
  for (const panel of app.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== key;
}
const tabPanel = (key, html) => `<div class="tab-panel image-models" data-panel="${key}" role="tabpanel" ${modelTab === key ? '' : 'hidden'}>${html}</div>`;

function renderModels() {
  mount('models', `<div class="view">
    <div class="view-head"><div><h1>Modèles</h1><p>Pour chacun, ce que votre machine en tire : contexte qui tient sur la carte, vitesse attendue à 100k, intelligence.</p></div></div>
    <div class="model-tabs" role="tablist" aria-label="Genres de modèles">${MODEL_TABS.map(([key, label]) => `<button type="button" role="tab" data-action="models-tab" data-id="${key}" class="${modelTab === key ? 'on' : ''}" aria-selected="${modelTab === key}">${label}<span id="${key === 'text' ? 'text' : key === 'images' ? 'image' : key}-count" class="count"></span></button>`).join('')}</div>
    ${tabPanel('text', `<div id="gpu-banner"></div>
    <section class="card add-model">
      <div><h2>Ajouter un modèle depuis Hugging Face</h2><p>Collez l’adresse d’un dépôt GGUF. pi agent l’analyse pour votre carte, vous propose la meilleure version, puis Harn la télécharge, la règle et teste son intelligence.</p></div>
      <form class="add-form" data-form="add-model">
        <input id="hf-url" type="url" placeholder="https://huggingface.co/auteur/modele-GGUF" autocomplete="off" spellcheck="false" required>
        <button class="btn primary" type="submit">${icon.terminal} Installer avec pi</button>
      </form>
    </section>
    <div id="models-body"></div>`)}
    ${tabPanel('images', `      <p class="intro">Un agent dont la case « Images » est cochée peut générer et retoucher des images. La carte graphique passe au modèle d’images le temps de l’image, puis revient au modèle de texte.</p>
      <div id="image-models" class="models"></div>
      <section class="card image-add">
        <div><h3>Ajouter un modèle d’images depuis Hugging Face</h3><p>Collez l’adresse d’un dépôt GGUF (FLUX, Qwen-Image, Z-Image, Chroma, Krea 2, ERNIE-Image…). Harn reconnaît la famille, prend la version qui tient sur votre carte et ajoute ce qui va avec.</p></div>
        <form class="add-form" data-form="add-image">
          <input id="image-url" type="url" placeholder="https://huggingface.co/auteur/modele-image-GGUF" autocomplete="off" spellcheck="false" required>
          <button class="btn" type="submit">Analyser</button>
        </form>
        <div id="image-inspect"></div>
      </section>
      <div id="image-hub" class="image-list hub-list"></div>
`)}
    ${tabPanel('voice', `      <p class="intro">Un agent dont la case « Voix » est cochée répond en messages vocaux sur Telegram (<code>/parler</code>). Tous les modèles de voix passent par vLLM-Omni ; un seul tourne à la fois, à côté du modèle de texte, et s’arrête après un quart d’heure sans rien dire.</p>
      <div id="voice-models"></div>
      <section class="card image-add">
        <div><h3>Ajouter un modèle de voix depuis Hugging Face</h3><p>Collez l’adresse d’un dépôt Qwen3-TTS (Base, CustomVoice, ou un réglage fin) ou Voxtral TTS. Harn reconnaît la famille et l’installe avec le même moteur.</p></div>
        <form class="add-form" data-form="add-voice">
          <input id="voice-url" type="url" placeholder="https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice" autocomplete="off" spellcheck="false" required>
          <button class="btn" type="submit">Ajouter</button>
        </form>
        <div id="voice-add-status"></div>
      </section>
      <section class="card image-add">
        <div><h3>Voix des agents</h3><p>Le modèle et la voix que disent tous les agents dont la case « Voix » est cochée.</p></div>
        <div id="voice-select"></div>
      </section>
      <section class="card image-add">
        <div><h3>Voix clonées</h3><p>Pour un modèle qui imite une voix (Qwen3-TTS Base) : un extrait et ce qui y est dit. Il part avec chaque demande, même vers une autre machine. N’imitez que votre voix, ou celle de quelqu’un qui vous l’a permis.</p></div>
        <div id="voice-samples" class="image-list"></div>
        <form class="voice-sample-form" data-form="voice-sample">
          <input id="voice-sample-name" type="text" maxlength="60" placeholder="Nom de la voix (ex. Estelle)" autocomplete="off" spellcheck="false" required aria-label="Nom de la voix">
          <input id="voice-sample-file" type="file" accept="audio/wav,audio/x-wav,audio/flac,audio/ogg,audio/mpeg,.wav,.flac,.ogg,.mp3" required aria-label="Extrait audio">
          <select id="voice-sample-lang" aria-label="Langue de l’extrait"><optgroup id="voice-sample-langs" label="Langue"></optgroup></select>
          <textarea id="voice-sample-text" maxlength="2000" placeholder="Ce qui est dit dans l’extrait, mot pour mot (conseillé : sans, seul le timbre est imité)" spellcheck="false" aria-label="Transcription de l’extrait"></textarea>
          <button class="btn small" type="submit">Ajouter la voix</button>
        </form>
      </section>
`)}
    ${tabPanel('music', `      <p class="intro">Le modèle de musique, pour les applications : par <code>/v1/audio/music</code>, une chanson à partir d’une description (et de paroles), ou la piste d’un instrument posée sur un morceau qu’elles envoient. Harn renvoie le morceau et n’en garde rien. Le modèle prend la carte le temps d’une séance (le modèle de texte est déchargé puis rechargé) et la rend après dix minutes sans rien générer.</p>
      <div id="music-models"></div>
      <section class="card image-add">
        <div><h3>Ajouter un modèle de musique depuis Hugging Face</h3><p>Collez l’adresse d’un dépôt ACE-Step 1.5 : un modèle de diffusion (réglage fin, SFT, variante turbo, en 2B ou XL) ou un modèle de langue 5Hz. Harn le complète avec les composants officiels de la même taille et l’installe avec le même moteur.</p></div>
        <form class="add-form" data-form="add-music">
          <input id="music-url" type="url" placeholder="https://huggingface.co/ACE-Step/acestep-v15-xl-sft" autocomplete="off" spellcheck="false" required>
          <button class="btn" type="submit">Ajouter</button>
        </form>
        <div id="music-add-status"></div>
      </section>
`)}
    ${tabPanel('combo', `      <p class="intro">Deux modèles gardés ensemble sur une même carte : un modèle de texte et la voix, ou deux modèles de texte. Harn calcule la place de chacun et le plus grand contexte qui tient, puis les charge. Tant que le combo tient, une demande qui obligerait à les décharger est refusée. Les modèles d’une autre machine reliée (« · pc2 ») font un combo sur sa carte à elle.</p>
      <div id="combo-current" class="image-list"></div>
      <div class="group-title"><h2>Combos prêts</h2></div>
      <p class="intro">Appelés par leur nom, comme un modèle (dans <code>/v1/models</code> et pi) : ils se lancent à la première requête, servie par leur modèle de texte, ou par leur voix pour <code>/v1/audio</code>. Rien ne reste chargé : ils repartent après 10 minutes sans requête.</p>
      <div id="combo-presets" class="image-list"></div>
      <section class="card image-add">
        <div><h3>Lancer un combo</h3><p>« Prévoir » fait le calcul sans rien charger. Le réglage du modèle de texte reste celui du banc, seul son contexte change, le temps du combo. Sans requête pendant un quart d’heure, le combo s’arrête et rend la carte, sauf s’il est gardé.</p></div>
        <div id="combo-form"></div>
        <div id="combo-plan"></div>
      </section>
`)}
  </div>`);
  renderImageModels();
  renderVoiceModels();
  renderMusicModels();
  renderCombo();
  paint('gpu-banner', gpuBanner());
  paint('text-count', String(catalog.filter((m) => state.models[m.id]?.installedAt).length || ''));
  const byQuality = (a, b) => (b.quality ?? 0) - (a.quality ?? 0);
  const mine = sortModels(catalog.filter((m) => state.models[m.id]?.installedAt || state.active?.modelId === m.id), byQuality);
  const upgrade = catalog.filter((m) => !mine.includes(m) && state.plan?.upgradeModel === m.id);
  // Les modèles non installés n'ont pas d'historique : « Récents » les laisse par intelligence.
  const others = catalog.filter((m) => !mine.includes(m) && !upgrade.includes(m));
  const rest = modelSort.key === 'recent' ? others.sort(byQuality) : sortModels(others, byQuality);
  const ok = rest.filter((m) => verdictOf(m.id)?.fit !== 'no');
  const no = rest.filter((m) => verdictOf(m.id)?.fit === 'no');
  const featured = [...mine.map((m) => ['Sur votre machine', m]), ...upgrade.map((m) => ['Recommandé pour vous', m])];
  const group = (title, hint, list) => (list.length ? `<div class="group-title"><h2>${title}</h2><span>${hint}</span></div><div class="models">${list.map(modelCard).join('')}</div>` : '');
  paint('models-body', `<div style="display:grid;gap:20px">
    ${sortBar()}
    <div class="models featured">${featured.map(([title, m]) => `<div class="feature"><div class="group-title"><h2>${title}</h2></div>${modelCard(m)}</div>`).join('')}</div>
    ${hubSection()}
    ${enginesSection()}
    ${group('Compatibles', `${ok.length} modèles`, ok)}
    ${group('Hors de portée', 'le motif est sur chaque carte', no)}
  </div>`);
}

// ── Commande du moteur ─────────────────────────────────────
// La commande exacte du moteur chargé, à copier telle quelle ou à partager : les chemins réduits
// au nom du fichier (ils contiennent le nom d'utilisateur) et sans le fichier de clé de Harn.
let engineCmd = null;
const isPath = (arg) => /^[A-Za-z]:[\\/]|^\//.test(arg);
const baseName = (arg) => arg.split(/[\\/]/).pop();
const quote = (arg) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg);
function commandText(cmd, share) {
  const args = [];
  for (let i = 0; i < cmd.args.length; i += 1) {
    if (share && cmd.args[i] === '--api-key-file') { i += 1; continue; }
    args.push(share && isPath(cmd.args[i]) ? baseName(cmd.args[i]) : cmd.args[i]);
  }
  const exe = share ? baseName(cmd.command) : cmd.command;
  const build = cmd.command.split(/[\\/]/).at(-2)?.match(/^b\d+.*/)?.[0];
  const lines = [`# ${cmd.label}${build ? ` · ${build}` : ''}`, [exe, ...args].map(quote).join(' ')];
  if (cmd.config) lines.push('', `# ${cmd.configName}`, cmd.config.trim());
  return lines.join('\n');
}
function renderEngineCmd() {
  if (!engineCmd) return paint('tune-cmd', '');
  if (engineCmd.error) return paint('tune-cmd', `<section class="card"><p class="empty">${esc(engineCmd.error)}</p></section>`);
  paint('tune-cmd', `<section class="card engine-cmd">
    <div class="view-head" style="margin-bottom:10px"><div><div class="label">Commande du moteur</div><p style="margin-top:6px;font-size:calc(13.5px * var(--fs))">Ce que Harn lance pour ${esc(engineCmd.label)}, avec le réglage retenu par le banc. La version à partager remplace les chemins par le nom des fichiers et retire la clé interne de Harn.</p></div>
      <div class="row"><button class="btn small" data-action="cmd-copy" data-share="1">${icon.copy} Copier pour partager</button><button class="btn small ghost" data-action="cmd-copy">Copier telle quelle</button><button class="btn small ghost" data-action="cmd-close">Fermer</button></div></div>
    <pre>${esc(commandText(engineCmd, false))}</pre></section>`);
}

// ── Réglages ───────────────────────────────────────────────
function renderTuning() {
  mount('tuning', `<div class="view"><div class="view-head" id="tune-head"></div><div id="tune-cmd"></div><div class="tuning-grid"><div style="display:grid;gap:20px"><section class="card" id="tune-arms"></section><section class="card" id="tune-iq"></section></div><aside class="card explain" id="tune-explain"></aside></div></div>`);
  const id = state.active?.modelId;
  const bench = state.profiles[id]?.bench;
  const ready = state.active?.status === 'ready';
  paint('tune-head', `<div><h1>Réglages</h1><p>${bench
    ? `Harn a essayé ${bench.arms.length} réglages de ${esc(nameOf(id))} sur votre carte, en ne changeant qu’une chose à la fois, et garde le plus rapide.${bench.depth ? ` Quand la conversation grossit (${kTokens(bench.depth.tokens)} de contexte), il génère encore <b>${fr(bench.depth.tps)} tok/s</b>${bench.depth.prefillTps ? ` et lit ${fr(bench.depth.prefillTps)} tok/s` : ''}.` : ''}`
    : 'Les réglages s’affichent après la première mesure.'}</p></div>
    <div class="tune-actions">
      <div class="usage" role="group" aria-label="Ce que vous faites surtout">
        <span>Vous faites surtout</span>
        <div class="modes">${[['code', 'du code'], ['balanced', 'un peu de tout'], ['prose', 'du texte']].map(([key, label]) => `<button type="button" data-action="usage" data-id="${key}" class="${(state.prefs?.usage ?? 'balanced') === key ? 'on' : ''}" aria-pressed="${(state.prefs?.usage ?? 'balanced') === key}">${label}</button>`).join('')}</div>
        ${bench && (bench.usage ?? 'balanced') !== (state.prefs?.usage ?? 'balanced') ? '<small>Remesurez pour en tenir compte</small>' : ''}
      </div>
      ${id ? `<button class="btn ghost" data-action="cmd-show">${icon.terminal} Commande du moteur</button><button class="btn" data-action="bench" data-id="${id}" ${!ready ? 'disabled' : ''}>Remesurer</button>` : ''}
    </div>`);
  renderEngineCmd();
  if (!bench) { paint('tune-arms', `<p class="empty">${id && state.hardware?.primary ? `Pas encore de mesure sur la ${esc(state.hardware.primary.name)}. « Remesurer » lance le banc.` : 'Pas encore de mesure.'}</p>`); }
  else {
    const all = bench.arms.flatMap((a) => (a.workloads ?? []).map((w) => w.tps));
    const max = Math.max(...all, 1);
    const hb = (cls, label, w) => (w ? `<div class="hb ${cls}"><span>${label}</span><div class="bar"><i style="width:${(w.tps / max) * 100}%"></i></div><b>${fr(w.tps)}</b></div>` : '');
    paint('tune-arms', `<div class="label">Ce qui a été mesuré · ${esc(bench.arch ?? '')} · ${clock(bench.at)}</div>
      <div class="arms">${bench.arms.map((arm) => {
        const win = arm.id === bench.winner.id;
        const w = (name) => arm.workloads?.find((x) => x.workload === name);
        if (arm.error) return `<div class="arm out"><div><div class="stage">${esc(stageOf(arm))}</div><div class="name">${esc(plainArm(arm))}<small>${esc(arm.label)}</small></div></div><div class="bars"></div><div class="score">—<small>échec</small></div><div class="reason">${esc(arm.error.slice(0, 140))}</div></div>`;
        return `<div class="arm ${win ? 'win' : ''} ${arm.ok === false ? 'out' : ''}">
          <div><div class="stage">${win ? '<span class="badge active">Retenu</span>' : esc(stageOf(arm))}</div><div class="name">${esc(plainArm(arm))}<small>${esc(arm.label)}</small></div></div>
          <div class="bars">${hb('code', 'Code', w('code'))}${hb('prose', 'Texte', w('prose'))}${hb('deep', 'Long', w('deep'))}${hb('deep', '32k', w('depth'))}</div>
          <div class="score">${fr(arm.tps)}<small>tok/s</small></div>
          ${arm.ok === false ? '<div class="reason">Écarté : laissait moins de 1,5 Go libres sur la carte.</div>' : ''}
        </div>`;
      }).join('')}</div>
      ${bench.winner.throttled ? '<div class="warn-line" style="margin-top:14px">La carte était en économie d’énergie pendant la mesure : les chiffres sont sous-évalués.</div>' : ''}`);
  }
  const profileIq = state.profiles[id] ?? {};
  const iq = iqResult(id);
  const LEVEL = { aucun: 'aucun palier', plancher: 'plancher', difficile: 'palier difficile', limite: 'palier limite', expert: 'palier expert' };
  const VERB = { concis: 'Réflexion concise', normal: 'Réflexion normale', bavard: 'Réflexion trop longue' };
  paint('tune-iq', `<div class="view-head" style="margin-bottom:6px"><div><div class="label">Banc d’intelligence</div>
      <p style="margin-top:6px;font-size:calc(13.5px * var(--fs))">Épreuves corrigées automatiquement en cinq domaines : outils, code, raisonnement, long contexte, honnêteté. Chaque domaine commence au palier difficile, monte au palier limite s’il le réussit, redescend au plancher sinon ; un domaine réussi en entier (100) passe au palier expert, jusqu’à 125. Un modèle au palier expert partout joue la finale, qui départage les meilleurs : un petit projet à réparer avec des outils, jusqu’à 25 points de plus.</p></div>
      ${id ? `<button class="btn" data-action="iq" data-id="${id}" ${profileIq.iqRunning || state.active?.status !== 'ready' ? 'disabled' : ''}>${iq ? 'Relancer' : 'Lancer le banc'}</button>` : ''}</div>
    ${profileIq.iqRunning ? `<span class="pill prefill"><span class="dot"></span>${esc(profileIq.iqRunning)}</span>` : ''}
    ${iq ? `<div class="iq-score"><span class="num">${iq.score}<small>/${IQ_MAX}</small></span><span>${iq.seconds} s · ${clock(iq.at)}</span>
        ${modelOf(id)?.rating ? `<span class="badge" title="Intelligence 60 % · taille ${modelOf(id).rating.paramsB ?? '?'}B${modelOf(id).rating.moe ? ' MoE' : ''} 10 % · temps de réponse 15 %${modelOf(id).rating.finalSeconds ? ` (finale en ${fr(modelOf(id).rating.finalSeconds / 60, 1)} min)` : modelOf(id).rating.replySeconds ? ` (${fr(modelOf(id).rating.replySeconds, 1)} s par réponse)` : ''} · contexte 15 %">Note globale ${modelOf(id).rating.score}</span>` : ''}
        <span class="badge ${iq.verbosity.label === 'bavard' ? 'warn' : ''}" title="${iq.verbosity.replyTokens !== undefined ? 'Tokens par réponse au palier difficile, commun à tous les modèles' : 'Moyenne sur tout le test (ancien test : relancer pour la mesure au palier difficile)'}${iq.verbosity.truncated ? ` · ${iq.verbosity.truncated} réponse(s) coupée(s) faute de budget` : ''}">${VERB[iq.verbosity.label]} · ${fr(iq.verbosity.replyTokens ?? iq.verbosity.avgTokens)} tokens/réponse${iq.verbosity.truncated ? ` · ${iq.verbosity.truncated} coupée${iq.verbosity.truncated > 1 ? 's' : ''}` : ''}</span></div>
      <div class="iq-cats">${CATS.map(([key, label, weight]) => { const c = iq.categories[key]; return `<div class="iq-cat"><div class="top"><span>${label} <small>${weight} %</small></span><b>${c.points}/125</b></div><div class="bar"><i style="width:${c.points / 1.25}%"></i></div><div class="iq-mini">${LEVEL[c.level]}${c.tiers.plancher.played ? '' : ' · plancher acquis'}${c.tiers.expert?.played ? ` · expert ${Math.round(c.tiers.expert.ratio * 25)}/25` : ''}</div></div>`; }).join('')}</div>
      ${iq.final ? `<div class="iq-cats">${iq.final.items.map((x) => `<div class="iq-cat" title="${fr(x.tokens)} tokens${x.turns ? `, ${x.turns} tours` : ''}${x.long ? ', réponse coupée faute de budget' : ''}"><div class="top"><span>${esc(x.theme)} <small>finale</small></span><b>${x.passed}/${x.total}</b></div><div class="bar"><i style="width:${x.score * 100}%"></i></div></div>`).join('')}</div>`
        : finalPending(id) ? `<p class="why">Qualifié pour la finale. <button class="btn small" data-action="iq-final" data-id="${esc(id)}" ${profileIq.iqRunning ? 'disabled' : ''}>Jouer la finale</button></p>` : ''}
      <div class="iq-grid">${iq.answers.map((x) => {
        const cls = x.score >= 1 ? 'ok' : x.long ? 'long' : x.score > 0 ? 'part' : 'ko';
        const mark = x.score >= 1 ? '✓' : x.long ? '…' : x.score > 0 ? '½' : '✗';
        const extra = x.total ? ` · ${x.found}/${x.total}${x.invented ? `, ${x.invented} inventée(s)` : ''}` : '';
        const tip = x.error ?? (x.long ? 'Réflexion trop longue : budget épuisé' : x.given ?? '');
        return `<div class="iq-item ${cls}" title="${esc(tip)}"><span>${mark}</span>${esc(x.theme)}${extra}<small class="tier">${esc(x.tier)}</small></div>`;
      }).join('')}</div>` : (profileIq.iqRunning ? '' : '<p class="empty">Pas encore passé. Comptez une à deux minutes.</p>')}`);
  paint('tune-explain', `<h3>Comment lire</h3>
    <p>Chaque réglage écrit du code et du texte, deux fois chacun ; le type de mémoire de contexte se juge aussi en profondeur, après ~32 000 tokens lus. Le score est leur moyenne, pesée selon ce que vous faites surtout.</p>
    <p>Un réglage n’en remplace un autre que s’il va au moins 3 % plus vite : en dessous, c’est la variation normale de la carte.</p>
    <dl class="glossary">
      <dt>Anticipe N tokens</dt><dd>Le modèle devine plusieurs mots d’avance et les vérifie d’un coup. Plus profond va plus vite sur du code prévisible, moins vite sur du texte libre.</dd>
      <dt>Brouillon DFlash2</dt><dd>Un petit modèle annexe propose la suite. Souvent excellent en code.</dd>
      <dt>Mémoire de contexte</dt><dd>Précision de la mémoire de la conversation. 8 bits tient deux fois plus de contexte que 16 bits.</dd>
      <dt>Marge de 1,5 Go</dt><dd>Sous ce seuil, Windows déborde en mémoire système sans prévenir et tout ralentit fortement.</dd>
    </dl>
    <p>Mesures avec l’échantillonnage du modèle (comme en usage réel), sortie de 384 tokens, compteurs du moteur.</p>`);
}

// ── Machine ────────────────────────────────────────────────
const dismissed = new Set((() => { try { return JSON.parse(localStorage.getItem('harn.dismissed') ?? '[]'); } catch { return []; } })());

function renderMachine() {
  mount('machine', `<div class="view">
    <div class="view-head"><div><h1>Machine</h1><p>Ce que Harn sait de votre ordinateur, ce qu’il conseille de régler, et le carnet tenu par l’IA locale.</p></div></div>
    <section class="card specs" id="specs"></section>
    <div class="machine-grid">
      <div style="display:grid;gap:20px">
        <div><div class="group-title" style="margin:0 0 12px"><h2>À vérifier</h2></div><div class="checks" id="checks"></div></div>
        <section class="card" id="notebook"></section>
      </div>
      <aside style="display:grid;gap:20px"><section class="card" id="pi-agent"></section><section class="card" id="connect"></section></aside>
    </div>
    <section class="card storage">
      <div><h2>Stockage des modèles</h2><p>Un dossier sur un autre disque pour les modèles. Chacun garde son chemin dans models/ (un lien), Harn et les moteurs ne voient pas la différence. Chaque installation demande où aller ; « Déplacer » change de disque un modèle déjà là (copie vérifiée, puis l’ancienne est effacée).</p></div>
      <form class="add-form" data-form="storage-add">
        <input id="storage-dir" type="text" placeholder="/chemin/vers/un/dossier/models" autocomplete="off" spellcheck="false">
        <button class="btn" type="submit">Ajouter</button>
      </form>
      <div id="storage-body"></div>
    </section>
  </div>`);
  loadStorage();
  renderStorage();
  const hw = state.hardware;
  const plan = state.plan;
  if (hw) {
    paint('specs', `
      <div><div class="k">Carte graphique</div><div class="v">${esc(hw.primary?.name ?? 'Aucune')}<small>${hw.primary ? `${fr(hw.vramGiB)} Go · pilote ${esc(hw.primary.driver ?? '')}` : 'calcul sur le processeur'}</small></div></div>
      <div><div class="k">Architecture</div><div class="v">${esc(plan?.summary?.arch ?? '—')}<small>~${fr(plan?.summary?.bandwidth ?? 0)} Go/s de bande passante</small></div></div>
      <div><div class="k">Mémoire</div><div class="v">${fr(hw.ramGiB)} Go<small>RAM système</small></div></div>
      <div><div class="k">Processeur</div><div class="v">${hw.cpu.physical} cœurs<small>${esc(hw.cpu.model.replace(/\s+\d+-Core Processor/i, ''))}</small></div></div>
      <div><div class="k">Moteur</div><div class="v">${esc(plan?.backend?.label ?? '—')}<small>${esc(engineLabel())}</small></div></div>
      <div><div class="k">Disque</div><div class="v">${hw.diskFreeGiB !== null ? `${fr(hw.diskFreeGiB)} Go` : '—'}<small>libres</small></div></div>`);
  }
  const checks = (state.checks ?? []).filter((c) => !dismissed.has(c.id));
  paint('checks', checks.length ? checks.map((c) => `<div class="card check-item ${c.level}">
      <div class="icon">${c.level === 'warn' ? icon.alert : icon.info}</div>
      <div><h3>${esc(c.title ?? c.text)}</h3>${c.title ? `<p>${esc(c.text)}</p>` : ''}${c.how ? `<div class="how">${esc(c.how)}</div>` : ''}</div>
      <div class="acts">${c.action ? `<button class="btn small primary" data-action="check" data-id="${c.id}">${esc(c.action.label)}</button>` : ''}${c.level === 'info' ? `<button class="btn small ghost" data-action="dismiss" data-id="${c.id}">C’est fait</button>` : ''}</div>
    </div>`).join('') : '<p class="empty">Rien à signaler.</p>');

  const md = state.machineDoc ?? {};
  // Le carnet sans son introduction ni ses mesures (déjà affichées dans Réglages).
  const start = doc.text.indexOf('<!-- harn:mesures:début -->');
  const body = (start >= 0 ? doc.text.slice(start) : doc.text).replace(/<!-- harn:mesures:début -->[\s\S]*?<!-- harn:mesures:fin -->/, '');
  paint('notebook', `<div class="view-head" style="margin-bottom:14px"><div><div class="label">Carnet de la machine</div>
      <p style="margin-top:6px;font-size:calc(13.5px * var(--fs))">${md.analysing ? 'L’IA locale relit ses mesures et rédige son analyse…' : md.analysedAt ? `Analyse rédigée par l’IA locale le ${new Date(md.analysedAt).toLocaleString('fr-FR')}. Les mesures détaillées sont dans Réglages.` : 'Mesures, analyse de l’IA locale et notes d’usage.'}</p></div>
      <div style="display:flex;gap:6px"><button class="btn small" data-action="analyse" ${md.analysing || state.active?.status !== 'ready' ? 'disabled' : ''}>Relancer l’analyse</button><button class="btn small ghost" data-action="open-doc">Ouvrir le fichier</button></div></div>
    ${md.error ? `<p style="color:var(--danger);font-size:calc(13px * var(--fs))">${esc(md.error)}</p>` : ''}
    <div class="doc">${body.trim() ? markdown(body.replace(/^# .*\n/, '')) : '<p class="empty">Le carnet se remplit après le premier réglage.</p>'}</div>`);

  const ketch = state.ketch;
  paint('pi-agent', `<div class="label">pi agent</div>
    <div class="pi-block">
      <h3>Recherche web</h3>
      <p>${ketch ? `ketch ${esc(ketch.version)} · outils <code>search</code>, <code>scrape</code>, <code>docs</code>, <code>code</code>, sans clé API.` : 'Installation de ketch au prochain démarrage de Harn…'}</p>
      ${ketch ? `<button class="btn" data-action="ketch-test">Tester la recherche</button>` : ''}
      ${ketchTest?.running ? '<p class="hint">Recherche en cours…</p>' : ''}
      ${ketchTest?.error ? `<p class="hint" style="color:var(--danger)">${esc(ketchTest.error)}</p>` : ''}
      ${ketchTest?.results ? `<ul class="ketch-results">${ketchTest.results.map((r) => `<li><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title)}</a><span>${esc(new URL(r.url).hostname)}</span></li>`).join('')}</ul><p class="hint">${ketchTest.results.length} résultats en ${fr(ketchTest.seconds, 1)} s.</p>` : ''}
    </div>`);
  paint('connect', accessCard());
}

// Brancher une application : adresse, clés API (reprises de Llama Control), réseau local.
function accessCard() {
  const id = state.active?.modelId ?? 'modele';
  const head = `<div class="label">Brancher une application</div>
    <div class="connect" style="margin-top:14px">
      <div class="row"><span>Adresse (compatible OpenAI)</span><code>${esc(API)}</code></div>
      <div class="row"><span>Modèle</span><code>${esc(id)}</code></div>`;
  if (!access) return `${head}<p class="empty">Lecture des clés…</p></div>`;
  const used = (k) => (k.lastUsedAt ? `${fr(k.requests)} requêtes · ${fr(k.tokens)} tokens · ${new Date(k.lastUsedAt).toLocaleString('fr-FR')}` : 'jamais utilisée');
  const stateLine = access.state === 'invalid' ? `<p class="access-warn" style="margin:0">${esc(access.error)} : toute requête est refusée.</p>`
    : access.enforced ? '<p class="access-state" style="margin:0">Clé exigée pour toute application. pi agent et Harn ont déjà la leur.</p>'
    : '<p class="access-state" style="margin:0">Aucune clé : l’API répond sans clé, à cette machine seulement. Créer une première clé ferme la porte.</p>';
  const keyUrl = newKey ? `${location.origin}/k/${newKey.token}/v1` : '';
  const secret = newKey ? `<div class="key-secret">
      <p><strong>Copiez « ${esc(newKey.key.label)} » maintenant</strong> : seule son empreinte est gardée, elle ne sera plus jamais affichée. Elle se colle dans le champ <code style="display:inline;padding:1px 5px">api_key</code> du client.</p>
      <code>${esc(newKey.token)}</code>
      <div class="acts"><button class="btn small primary" data-action="copy-text" data-text="${esc(newKey.token)}">${icon.copy} Copier la clé</button><button class="btn small" data-action="copy-text" data-text="${esc(keyUrl)}">Adresse avec la clé</button><button class="btn small ghost" data-action="key-done">C’est noté</button></div>
      <p class="hint">L’adresse avec la clé (<code style="display:inline;padding:1px 5px">/k/&lt;clé&gt;/v1</code>) sert aux clients qui ne laissent pas saisir de clé, comme Copilot. Elle peut finir dans l’historique ou les journaux du client : à réserver à cette machine ou au réseau privé.</p>
    </div>` : '';
  const keys = (access.keys ?? []).map((k) => `<div class="key-row"><div><b>${esc(k.label)}</b>${k.pilot ? ' <span class="pill">pilotage</span>' : ''}<small>${esc(used(k))}</small></div><button class="btn small ghost" data-action="key-revoke" data-id="${esc(k.id)}" data-label="${esc(k.label)}">Révoquer</button></div>`).join('');
  const lan = access.lan;
  const lanBody = !lan.enabled ? '<p style="margin:0">Fermé : seule cette machine joint l’API.</p>'
    : !lan.listening ? `<p class="access-warn" style="margin:0">Activé, mais le port ${lan.port} n’écoute pas (voir data/logs/harn.log).</p>`
    : `<p class="access-state" style="margin:0">Ouvert sur le port ${lan.port}, clé toujours exigée. Depuis un autre appareil :</p>
      ${lan.addresses.map((a) => `<code>${esc(a.url)}</code><p class="hint">${esc(a.name)}${a.virtual ? ' · carte virtuelle : seulement pour les machines virtuelles de ce PC' : ''}</p>`).join('') || '<p class="hint">Aucune carte réseau trouvée.</p>'}
      <p class="hint">Si l’autre appareil n’arrive pas à se connecter, autorisez le port une fois, dans PowerShell lancé en administrateur (réseaux privés seulement) :</p>
      <code>${esc(lan.firewallCommand)}</code>
      <button class="btn small ghost" data-action="copy-text" data-text="${esc(lan.firewallCommand)}">${icon.copy} Copier la commande</button>`;
  return `${head}
      ${stateLine}
      ${secret}
      ${keys ? `<div class="keys">${keys}</div>` : ''}
      <form class="add-form" data-form="key"><input id="key-label" type="text" maxlength="80" placeholder="Portable — Copilot" autocomplete="off" spellcheck="false" aria-label="Nom de la nouvelle clé"><label class="hint" style="display:flex;align-items:center;gap:6px;margin:0" title="Pour une autre machine Harn : elle verra les demandes d’accord d’ici et pourra les accepter d’un clic dans sa fenêtre. Ne sert à rien d’autre."><input id="key-pilot" type="checkbox"> pilotage</label><button class="btn small" type="submit">Créer une clé</button></form>
      <p style="margin:0">Une clé par application ou par appareil : chacune se révoque seule et compte ses requêtes. Demander un autre modèle installé le charge automatiquement.</p>
      <div class="row"><span>Réseau local</span>${lanBody}</div>
      <button class="btn small" data-action="lan" data-on="${lan.enabled ? '' : '1'}" ${!lan.enabled && !access.enforced ? 'disabled title="Créez d’abord une clé"' : ''}>${lan.enabled ? 'Fermer au réseau local' : 'Ouvrir au réseau local'}</button>
      <button class="btn" data-action="copy-api">${icon.copy} Copier l’adresse</button>
      ${peersBlock(access.peers ?? [])}
    </div>`;
}

// Les autres machines Harn : leurs modèles s'utilisent d'ici sous le nom « modele@machine ».
function peersBlock(peers) {
  const rows = peers.map((p) => {
    const status = p.ok === false ? `<small class="access-warn" style="margin:0">${esc(p.error ?? 'injoignable')}</small>`
      : p.ok ? `<small>${p.models.length ? `${p.models.length} modèle${p.models.length > 1 ? 's' : ''}` : 'aucun modèle installé'} · ${esc(p.url)}</small>` : '<small>Vérification…</small>';
    const models = (p.models ?? []).map((m) => `<button class="model-id" data-action="copy-text" data-text="${esc(m.id)}" title="${esc(m.name)}${m.context ? ` · ${kTokens(m.context)} de contexte` : ''} · cliquer pour copier">${icon.copy}<span>${esc(m.id)}</span></button>`).join('');
    const pilot = p.pilot?.on
      ? `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:6px"><small${p.pilot.ok === false ? ' class="access-warn" style="margin:0"' : ''}>${p.pilot.ok === false ? `Pilotage : ${esc(p.pilot.error ?? 'injoignable')}` : 'Pilotée d’ici : ses demandes d’accord s’affichent dans cette fenêtre'}</small><button class="btn small ghost" data-action="peer-unpilot" data-id="${esc(p.id)}" data-label="${esc(p.name)}">Arrêter le pilotage</button></div>`
      : `<form class="add-form" data-form="peer-pilot" data-id="${esc(p.id)}" style="margin-top:6px" title="Sur ${esc(p.name)} : npm run keys -- create --pilot &quot;cette machine&quot;, ou une clé créée avec la case « pilotage »"><input type="password" placeholder="Clé de pilotage de ${esc(p.name)}" autocomplete="off" spellcheck="false" aria-label="Clé de pilotage de ${esc(p.name)}" style="flex:1 1 200px"><button class="btn small" type="submit">Piloter</button></form>`;
    return `<div class="key-row"><div><b>${esc(p.name)}</b>${status}${models ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">${models}</div>` : ''}${pilot}</div><button class="btn small ghost" data-action="peer-remove" data-id="${esc(p.id)}" data-label="${esc(p.name)}">Retirer</button></div>`;
  }).join('');
  return `<div class="row"><span>Autres machines Harn</span><div>
      <p style="margin:0">Les modèles d’une autre machine s’utilisent ici, à la même adresse, sous le nom <code style="display:inline;padding:1px 5px">modele@machine</code>. C’est elle qui les charge, sur sa carte. Sur l’autre machine : ouvrez l’API au réseau local et créez une clé pour celle-ci.</p>
      ${rows ? `<div class="keys" style="margin-top:10px">${rows}</div>` : ''}
      <form class="add-form" data-form="peer" style="flex-wrap:wrap;margin-top:10px">
        <input id="peer-name" type="text" maxlength="40" placeholder="pc2" autocomplete="off" spellcheck="false" aria-label="Nom de la machine" style="flex:0 1 110px">
        <input id="peer-url" type="text" placeholder="http://192.168.1.20:4748/v1" autocomplete="off" spellcheck="false" aria-label="Adresse réseau local de l’autre machine" style="flex:1 1 220px">
        <input id="peer-key" type="password" placeholder="Clé créée sur l’autre machine" autocomplete="off" spellcheck="false" aria-label="Clé API de l’autre machine" style="flex:1 1 200px">
        <button class="btn small" type="submit">Ajouter</button>
      </form>
      ${peers.length ? '<button class="btn small ghost" data-action="peer-refresh" style="margin-top:8px">Revérifier</button>' : ''}
    </div></div>`;
}

async function loadAccess() {
  const next = await fetch('/api/access').then((r) => r.json()).catch(() => null);
  if (!next) return;
  access = next;
  if (view === 'machine') renderMachine();
}

// Ce que pi demande et que seul un clic ici accorde (télécharger, relancer une installation).
let approvalsHtml = '';
const APPROVAL_WORDS = {
  pi: { label: 'pi agent demande', refuse: 'Refuser', accept: 'Accepter' },
  card: { label: 'Inférence occupée', refuse: 'Pas maintenant', accept: 'Laisser ma place' },
  cleanup: { label: 'Ménage des modèles', refuse: 'Garder', accept: 'Supprimer' },
};
function renderApprovals() {
  // Celles des machines pilotées d'ici (clé de pilotage) : décidées ici, exécutées là-bas.
  const pending = [...(state.approvals ?? []).filter((a) => a.status === 'pending'), ...(state.approvalsRemote ?? [])];
  const words = (a) => APPROVAL_WORDS[a.kind] ?? APPROVAL_WORDS.pi;
  const html = pending.map((a) => `<section class="card approval" role="alertdialog" aria-label="${esc(a.title)}">
      <div class="label">${words(a).label}${a.peerId ? ` · sur ${esc(a.peer)}` : ''}</div><h3>${esc(a.title)}</h3><p>${esc(a.detail)}</p>
      <div class="acts"><button class="btn small ghost" data-approval="${esc(a.id)}" data-peer="${esc(a.peerId ?? '')}" data-decision="refuse">${words(a).refuse}</button><button class="btn small primary" data-approval="${esc(a.id)}" data-peer="${esc(a.peerId ?? '')}" data-decision="accept">${words(a).accept}</button></div>
    </section>`).join('');
  if (html !== approvalsHtml) { approvalsHtml = html; approvalsEl.innerHTML = html; }
  document.title = pending.length ? `(${pending.length}) ${baseTitle}` : baseTitle;
}
approvalsEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-approval]');
  if (!button) return;
  for (const b of button.closest('.approval').querySelectorAll('button')) b.disabled = true;
  try {
    const r = await post(button.dataset.peer ? `/api/approvals/remote/${button.dataset.peer}/${button.dataset.approval}/${button.dataset.decision}` : `/api/approvals/${button.dataset.approval}/${button.dataset.decision}`);
    if (r.peerId) { toast(r.status === 'accepted' ? `Accepté : ça démarre sur ${r.peer}` : r.status === 'refused' ? `Refusé sur ${r.peer}` : r.error ?? 'Échec'); return; }
    if (r.kind === 'cleanup') { if (r.status !== 'accepted') toast(r.status === 'refused' ? 'Fichiers gardés : Harn ne les proposera plus' : r.error ?? 'Échec'); }
    else if (r.kind === 'card') toast(r.status === 'accepted' ? 'Place laissée' : 'Refusé : la personne en est avertie');
    else toast(r.status === 'accepted' ? 'Accepté : l’installation démarre' : r.status === 'refused' ? 'Refusé : pi en est averti' : r.error ?? 'Échec');
  } catch (error) {
    toast(error.message);
    for (const b of button.closest('.approval').querySelectorAll('button')) b.disabled = false;
  }
});

async function loadSystem() {
  const next = await fetch('/api/pi/system').then((r) => r.json()).catch(() => null);
  if (!next || next.text === piSystem.text) return;
  piSystem = next;
  if (view === 'agents') renderAgents();
}
window.addEventListener('focus', () => { if (view === 'machine') loadAccess(); if (view === 'agents') loadSystem(); });

// ── Agents ─────────────────────────────────────────────────
// Un agent par personne : ses consignes, son modèle, ses outils, son dossier de travail. La liste
// vient de /api/agents (pas de l'état diffusé : elle portera des secrets).
let agents = null;
let remoteModels = []; // modèles des autres machines Harn (« modele@pc2 »)
const AGENT_OPTIONS = [
  ['shell', 'Shell', 'Exécuter des commandes sur cette machine.'],
  ['harnTools', 'Outils de Harn', 'Installer, mesurer et tester des modèles, lire le carnet de la machine.'],
  ['web', 'Recherche web', 'Chercher et lire des pages web avec ketch.'],
  ['memory', 'Mémoire', 'Note lui-même ce qu’il juge durable et le relit à chaque conversation.'],
  ['images', 'Images', 'Générer et retoucher des images avec un modèle d’images installé (vue Modèles).'],
  ['autostart', 'Lancer avec Harn', 'Démarre en même temps que Harn, pour que son bot Telegram réponde.'],
  ['voice', 'Voix', 'Sur Telegram, /parler le fait répondre en messages vocaux (la voix choisie dans la vue Modèles), les sources à part en texte.'],
];

// La voix d'un agent (case Voix) : celle choisie pour tous les agents dans la vue Modèles, lancée
// par /parler. Peinte à part de la fiche : sa progression ne doit pas effacer ce qu'on y écrit.
function voiceBlock(agent) {
  if (!agent.options.voice) return '';
  const report = voiceCatalog;
  const c = report?.choice;
  let body;
  if (!report) body = '<p class="hint">Lecture…</p>';
  else if (!c) body = `<p class="hint">${report.canInstall ? 'Aucun modèle de voix installé : l’onglet Voix de la vue Modèles en propose.' : 'Pas de voix ici (vLLM-Omni demande une carte Nvidia ou une Radeon RDNA4) ni sur une machine reliée : installez un modèle de voix dans le Harn d’une machine qui en a une, puis reliez-la à celle-ci.'}</p>`;
  else {
    const sample = c.kind === 'clone' ? report.samples.find((x) => x.id === c.voice) : null;
    const voice = c.kind === 'clone' ? (sample ? `la voix clonée « ${esc(sample.name)} »` : '<span class="bad">aucune voix clonée choisie</span>') : `la voix ${esc(c.voice ?? '?')}`;
    const lent = (report.remote ?? []).find((r) => r.peer === c.where);
    const running = c.where ? lent?.running === c.model && lent?.status === 'ready' : report.running === c.model && report.status === 'ready';
    const starting = c.where ? lent?.running === c.model && lent?.status === 'starting' : report.running === c.model && report.status === 'starting';
    const status = running ? 'en marche' : starting ? 'démarre…' : 'arrêté, /parler le démarre (une à deux minutes la première fois)';
    body = `<p class="hint">Sur Telegram, <code>/parler</code> pour des réponses vocales, <code>/ecrire</code> pour revenir au texte. ${esc(c.name)}${c.where ? ` sur <strong>${esc(c.where)}</strong>` : ''}, ${voice} : ${status}. À changer dans la vue Modèles, onglet Voix.</p>${!c.where && report.status === 'error' && report.error ? `<p class="hint bad">${esc(report.error)}</p>` : ''}${running && !c.where ? '<button class="btn small ghost" type="button" data-action="voice-stop">Arrêter la voix</button>' : ''}`;
  }
  return `<h4>Voix</h4>${agent.telegram ? '' : '<p class="hint">La voix passe par Telegram : renseignez le bot ci-dessous.</p>'}${body}`;
}

// Ses LoRA : le dossier lora/ de son workspace, à lui seul. Chacun avec la famille de modèles pour
// laquelle il a été entraîné, et si un modèle de cette famille est installé.
function loraBlock(agent) {
  const loras = agent.loras ?? [];
  const installed = (imageCatalog?.models ?? []).filter((m) => m.installed);
  const rows = loras.map((l) => {
    const fit = installed.filter((m) => m.arch === l.arch);
    const target = l.archName ? `pour ${esc(l.archName)}${fit.length ? '' : ' · aucun modèle de cette famille installé'}` : 'famille inconnue';
    return `<li><div class="lora-head"><code>&lt;lora:${esc(l.name)}:1&gt;</code><span class="hint">${target} · ${gbFr(l.bytes / 1e9)}${l.trigger ? ` · mot déclencheur « ${esc(l.trigger)} »` : ''}</span>
      <button class="btn ghost small" type="button" data-action="lora-delete" data-id="${esc(agent.id)}" data-file="${esc(l.file)}" title="Supprimer ce LoRA" aria-label="Supprimer ${esc(l.name)}">${icon.trash}</button></div>
      <input type="text" name="loraNote:${esc(l.name)}" maxlength="400" value="${esc(l.note ?? '')}" placeholder="Ce qu’il représente et comment s’en servir (ex. le visage de Xavier ; commencer par « a photo of xavier, a man »)" autocomplete="off" spellcheck="false" aria-label="Note du LoRA ${esc(l.name)}"></li>`;
  }).join('');
  // Où en trouver : pour chaque famille de modèles installée, ses LoRA sur Hugging Face et Civitai.
  const targets = imageCatalog?.loraTargets ?? [];
  const find = targets.length ? `<p class="hint">Trouver des LoRA : ${targets.map((t) => `${esc(t.archName)} (${t.sources.filter((s, i) => i === 0 || !s.label.startsWith('Hugging Face')).map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label.replace(/^Hugging Face · .*/, 'Hugging Face'))}</a>`).join(', ')})`).join(' · ')}. ${agent.options.shell ? 'Donnez le lien à l’agent : il le télécharge au bon endroit et l’essaie.' : 'Sans la case Shell, l’agent ne télécharge rien : posez le fichier .safetensors dans le dossier lora/ vous-même.'}</p>` : '';
  return `<div class="loras"><span class="field-label">LoRA (dossier <code>lora/</code> de l’agent)</span>
    ${find}
    ${loras.length ? `<ul>${rows}</ul><p class="hint">À écrire dans la description de l’image. Harn prend un modèle de la bonne famille. L’agent reçoit la liste et vos notes à chaque tour : dites-y ce que chaque LoRA représente.</p>` : '<p class="hint">Aucun. Un fichier .safetensors posé dans <code>lora/</code> s’applique avec &lt;lora:nom:1&gt;.</p>'}</div>`;
}

function agentCard(agent) {
  const installed = Object.keys(state.models).filter((id) => state.models[id].installedAt && modelOf(id));
  const models = [
    '<option value="">Modèle par défaut de Harn</option>',
    ...(agent.modelInstalled ? [] : [`<option value="${esc(agent.model)}" selected>${esc(agent.model)} (${agent.model.includes('@') ? 'machine injoignable' : 'désinstallé'})</option>`]),
    ...installed.map((id) => `<option value="${esc(id)}" ${id === agent.model ? 'selected' : ''}>${esc(nameOf(id))} · ${esc(modelOf(id).variant)}</option>`),
    // Les autres machines : un groupe par machine, c'est elle qui charge le modèle sur sa carte.
    ...[...new Set(remoteModels.map((m) => m.peer))].map((peer) => `<optgroup label="Sur ${esc(peer)}">${remoteModels.filter((m) => m.peer === peer).map((m) => `<option value="${esc(m.id)}" ${m.id === agent.model ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</optgroup>`),
  ].join('');
  // Les modèles d'images installés (lus avec la vue Modèles) ; celui choisi reste affiché s'il a
  // été désinstallé depuis.
  const imageModels = (imageCatalog?.models ?? []).filter((m) => m.installed || m.id === agent.imageModel);
  const imageOptions = [
    '<option value="">Le premier installé</option>',
    ...imageModels.map((m) => `<option value="${esc(m.id)}" ${m.id === agent.imageModel ? 'selected' : ''}>${esc(m.name)}${m.installed ? '' : ' (désinstallé)'}</option>`),
  ].join('');
  return `<section class="card agent"><form data-form="agent-edit" data-id="${esc(agent.id)}">
      <div class="head"><h3>${esc(agent.name)}${agent.running ? ' <span class="live" title="Son pi tourne : il répond sur Telegram, et « Ouvrir » rouvre son terminal">en marche</span>' : ''}</h3>
        <div class="acts"><button class="btn small ghost" type="button" data-action="agent-delete" data-id="${esc(agent.id)}" title="Supprimer cet agent" aria-label="Supprimer cet agent">${icon.trash}</button>${agent.running ? `<button class="btn small ghost" type="button" data-action="agent-stop" data-id="${esc(agent.id)}" title="Arrête son pi et son bot Telegram ; « Ouvrir » reprend la conversation">${icon.power} Arrêter</button>` : ''}<button class="btn small primary" type="button" data-action="agent-launch" data-id="${esc(agent.id)}">${icon.terminal} Ouvrir</button></div></div>
      <label class="field"><span>Nom</span><input type="text" name="name" maxlength="60" value="${esc(agent.name)}" autocomplete="off" spellcheck="false"></label>
      <label class="field"><span>Modèle</span><select name="model">${models}</select></label>
      <div class="opts">${AGENT_OPTIONS.map(([key, label, help]) => `<label class="opt"><input type="checkbox" name="${key}" ${agent.options[key] ? 'checked' : ''}><span>${label}<small>${help}</small></span></label>`).join('')}</div>
      <label class="field"><span>Modèle d’images (case « Images »)</span><select name="imageModel">${imageOptions}</select></label>
      <p class="hint">Pris quand l’agent ne demande pas un modèle précis. ${imageModels.length ? 'Pour une retouche, s’il ne sait pas retoucher, Harn prend un modèle qui sait.' : 'Aucun modèle d’images installé : la vue Modèles en propose.'}</p>
      ${loraBlock(agent)}
      <label class="field"><span>Consignes (ajoutées à son prompt système)</span><textarea name="prompt" spellcheck="false">${esc(agent.prompt)}</textarea></label>
      <label class="field"><span>Mémoire (${fr(agent.memory.length)} / ${fr(agent.memoryMax)} caractères)</span><textarea class="memory" name="memoryNotes" maxlength="${agent.memoryMax}" spellcheck="false" placeholder="Vide : l’agent n’a encore rien noté.">${esc(agent.memory)}</textarea></label>
      <div class="voice" id="voice-${esc(agent.id)}"></div>
      <div class="telegram"><h4>Telegram</h4>
        <label class="field"><span>Identifiant Telegram de la personne</span><input type="text" name="tgOwner" inputmode="numeric" value="${esc(agent.telegram?.ownerId ?? '')}" placeholder="Le nombre donné par @userinfobot" autocomplete="off"></label>
        <label class="field"><span>Jeton du bot</span><input type="password" name="tgToken" placeholder="${agent.telegram ? 'Enregistré · laisser vide pour le garder' : '123456:ABC…, donné par @BotFather'}" autocomplete="new-password"></label>
        <p class="hint">Un bot par agent : seule cette personne peut lui parler. Vider l’identifiant retire Telegram de l’agent.</p></div>
      <p class="hint">Dossier de travail : <code>${esc(agent.workspace)}</code></p>
      <div class="foot"><button class="btn small" type="submit">Enregistrer</button><p class="hint">Un agent en marche est relancé avec ses nouveaux réglages et reprend sa conversation.</p></div>
    </form></section>`;
}

function renderAgents() {
  mount('agents', `<div class="view">
    <div class="view-head"><div><h1>Agents</h1><p>Un agent par personne : ses consignes, son modèle, ses outils et son dossier de travail. Rien n’est partagé entre eux.</p></div></div>
    <form class="add-form agent-new" data-form="agent-new"><input id="agent-name" type="text" maxlength="60" placeholder="Prénom de la personne" autocomplete="off" spellcheck="false" aria-label="Nom du nouvel agent"><button class="btn small" type="submit">Créer un agent</button><span id="agents-all"></span></form>
    <div class="agents" id="agents-list"></div>
    <section class="card" id="pi-test"></section>
  </div>`);
  // Le cadre de la vue n'est posé qu'une fois : ce bouton dépend des agents en marche, il est repeint.
  paint('agents-all', (agents ?? []).filter((a) => a.running).length > 1 ? `<button class="btn small" type="button" data-action="agents-overview" title="Tous les agents en marche dans une seule fenêtre de terminal, un panneau chacun">${icon.terminal} Tout voir</button>` : '');
  const listBefore = regions.get('agents-list');
  paint('agents-list', agents === null ? '<p class="empty">Lecture…</p>' : agents.length ? agents.map(agentCard).join('') : '<p class="empty">Aucun agent pour l’instant.</p>');
  // Une fiche repeinte a perdu son bloc Voix : il est repeint lui aussi.
  const listChanged = regions.get('agents-list') !== listBefore;
  for (const agent of agents ?? []) {
    if (listChanged) regions.delete(`voice-${agent.id}`);
    paint(`voice-${agent.id}`, voiceBlock(agent));
  }
  paint('pi-test', `<div class="label">pi de test</div>
    <div class="pi-block">
      <h3>Instructions</h3>
      <p>Le pi ouvert par « Tester » sur un modèle : tous les outils, son propre dossier de travail, rien en commun avec les agents. Ses instructions sont ajoutées à son prompt système à chaque démarrage (fichier <code>APPEND_SYSTEM.md</code>).</p>
      <div class="pi-preview doc">${piSystem.text === null ? '<p class="empty">Lecture…</p>' : markdown(piSystem.text.split('\n').slice(0, 14).join('\n'))}</div>
      <button class="btn" data-action="edit-system">Modifier les instructions</button>
      <p class="hint">Les changements comptent au prochain lancement de pi, ou après la commande <code>/reload</code>.</p>
    </div>`);
}

async function loadAgents() {
  const next = await fetch('/api/agents').then((r) => r.json()).catch(() => null);
  if (!next?.agents) return;
  agents = next.agents;
  remoteModels = next.remoteModels ?? [];
  if (view === 'agents') renderAgents();
}

async function saveAgent(form) {
  const data = new FormData(form);
  // La mémoire n'est renvoyée que si elle a été retouchée ici : l'agent a pu y écrire depuis
  // l'affichage, et l'ancienne copie de l'écran ne doit pas écraser ses notes.
  const shown = agents.find((a) => a.id === form.dataset.id)?.memory ?? '';
  const memory = data.get('memoryNotes').replace(/\r\n/g, '\n');
  const saved = await post(`/api/agents/${form.dataset.id}`, {
    name: data.get('name'),
    model: data.get('model') || null,
    imageModel: data.get('imageModel') || null,
    prompt: data.get('prompt'),
    telegram: { ownerId: data.get('tgOwner'), token: data.get('tgToken') },
    ...(memory !== shown.replace(/\r\n/g, '\n') ? { memory } : {}),
    options: Object.fromEntries(AGENT_OPTIONS.map(([key]) => [key, data.has(key)])),
    loraNotes: Object.fromEntries([...data.entries()].filter(([key]) => key.startsWith('loraNote:')).map(([key, value]) => [key.slice(9), value])),
  });
  agents = agents.map((a) => (a.id === saved.id ? saved : a));
  renderAgents();
  return saved;
}

async function loadDoc() {
  const key = state.machineDoc?.analysedAt ?? state.profiles[state.active?.modelId]?.bench?.at ?? 'x';
  if (doc.at === key) return;
  doc = { at: key, text: (await fetch('/api/machine-doc').then((r) => r.json()).catch(() => ({}))).text ?? '' };
  if (view === 'machine') { regions.delete('notebook'); renderMachine(); }
}

// ── Parcours d'installation ────────────────────────────────
function renderOnboard() {
  mount('onboard', `<section class="onboard">
    <div class="brand"><svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" class="brand-bg"/><path d="M9 23V9m0 7h14m0-7v14" class="brand-mark"/></svg><span>harn</span></div>
    <div class="eyebrow">Premier démarrage</div>
    <h1 id="ob-title"></h1><p class="lede" id="ob-lede"></p>
    <dl class="machine" id="ob-machine"></dl>
    <ol class="steps" id="ob-steps"></ol>
    <div id="ob-end"></div>
    <div class="aside-note" id="ob-note"></div>
  </section>`);
  const { setup, hardware, plan } = state;
  const first = modelOf(plan?.firstModel);
  const done = setup.phase === 'done';
  const failed = setup.phase === 'error' || setup.phase === 'interrupted';
  paint('ob-title', done ? 'Votre IA locale est prête.' : failed ? 'L’installation s’est arrêtée.' : first ? `On installe ${esc(first.name)} pour vous.` : 'On regarde votre machine…');
  paint('ob-lede', esc(done
    ? 'Elle est réglée et mesurée sur votre carte. Ouvrez pi agent pour lui confier une tâche ; la vitesse s’affiche en direct dans Harn.'
    : plan?.upgradeModel ? `C’est le meilleur choix pour démarrer vite. Ensuite, on vous proposera ${modelOf(plan.upgradeModel)?.name}, encore meilleur sur votre machine.` : 'Rien à configurer : Harn choisit le moteur, le modèle et les réglages les plus rapides pour votre matériel.'));
  if (hardware) {
    const gpu = hardware.primary;
    paint('ob-machine', `
      <div><dt>Carte graphique</dt><dd>${esc(gpu?.name ?? 'Aucune')}<small>${gpu ? `${fr(hardware.vramGiB)} Go de mémoire` : 'calcul sur le processeur'}</small></dd></div>
      <div><dt>Mémoire</dt><dd>${fr(hardware.ramGiB)} Go<small>RAM système</small></dd></div>
      <div><dt>Processeur</dt><dd>${hardware.cpu.physical} cœurs<small>${esc(hardware.cpu.model.replace(/\s+\d+-Core Processor/i, ''))}</small></dd></div>
      <div><dt>Moteur choisi</dt><dd>${esc(plan?.backend?.label ?? '—')}<small>${esc(plan?.summary?.arch ?? '')}${plan?.summary?.bandwidth ? ` · ${fr(plan.summary.bandwidth)} Go/s` : ''}</small></dd></div>`);
  }
  paint('ob-steps', setup.steps.map((step) => {
    let extra = '';
    if (step.status === 'running' && step.id === 'model' && plan?.firstModel) extra = progressBlock(downloadsFor(`model:${plan.firstModel}`));
    if (step.status === 'running' && step.id === 'runtime') extra = progressBlock(downloadsFor('runtime:'));
    const elapsed = step.startedAt && step.status === 'running' ? duration((Date.now() - step.startedAt) / 1000) : step.endedAt && step.startedAt ? duration((step.endedAt - step.startedAt) / 1000) : '';
    return `<li class="step ${step.status}"><span class="step-icon">${step.status === 'done' ? icon.check : step.status === 'error' ? icon.cross : ''}</span>
      <div><div class="step-title">${esc(step.label)}</div>${step.detail ? `<div class="step-detail">${esc(step.detail)}</div>` : ''}${extra}</div>
      <span class="step-time">${elapsed}</span></li>`;
  }).join(''));
  if (done) {
    const profile = state.profiles[state.active?.modelId] ?? {};
    paint('ob-end', `<div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:28px">
      <button class="btn signal big" data-action="pi">${icon.terminal} Tester dans pi agent</button>
      <button class="btn big" data-action="view" data-id="home">Ouvrir Harn</button></div>
      ${profile.bench ? `<p style="color:var(--muted);margin-top:14px;font-size:calc(14px * var(--fs))">Mesuré à <b class="num" style="color:var(--text)">${fr(profile.bench.winner.tps)} tok/s</b> sur votre carte, avec ${kTokens(profile.tuning?.context ?? 0)} de contexte.</p>` : ''}`);
  } else if (failed) {
    paint('ob-end', `<div class="error-box"><p>${esc(setup.error ?? 'Harn a été fermé pendant l’installation.')}</p><button class="btn primary" data-action="retry">Reprendre</button></div>`);
  } else paint('ob-end', '');
  paint('ob-note', done && plan?.upgradeModel
    ? `<b>Et ensuite ?</b> ${esc(modelOf(plan.upgradeModel)?.name)} est encore meilleur sur votre machine. Harn vous le proposera sur l’accueil, et l’installera sans couper celui-ci.`
    : '<b>Pendant ce temps.</b> Les téléchargements reprennent là où ils s’étaient arrêtés si vous fermez Harn. Une fois le modèle chargé, Harn essaie plusieurs réglages et garde le plus rapide pour votre carte.');
}

// ── Mise à jour de Harn ────────────────────────────────────
// « Plus tard » vaut pour cette version-là : une version plus récente se signale de nouveau.
const updateEl = document.getElementById('update');
let updateSkipped = null;
try { updateSkipped = localStorage.getItem('harn.update-skipped'); } catch {}
let updating = false;
function renderUpdate() {
  const u = state.appUpdate;
  let html = '';
  if (u?.restarting || updating) html = `<div class="tip">${icon.info}<span><b>Harn redémarre avec la nouvelle version…</b> La page se recharge toute seule.</span></div>`;
  else if (u?.applying) html = `<div class="tip">${icon.info}<span><b>Mise à jour en cours…</b> ${u.mode === 'zip' ? 'Téléchargement de la nouvelle version.' : 'Récupération depuis GitHub.'}</span></div>`;
  else if (u && ['available', 'unknown'].includes(u.status) && u.remote && updateSkipped !== u.remote.sha) {
    const count = u.behindBy ? `${u.behindBy} changement${u.behindBy > 1 ? 's' : ''}` : 'nouvelle version';
    const list = u.changes?.length ? `<ul>${u.changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : `<br>${esc(u.remote.message)}`;
    html = `<div class="tip">${icon.bolt}<span><b>Une nouvelle version de Harn est disponible</b> (${count}).${list}${u.error ? `<br><b>La mise à jour a échoué :</b> ${esc(u.error)}` : ''}</span>
      <div class="actions"><button class="btn small primary" data-update="apply">Mettre à jour</button><button class="btn small ghost" data-update="skip">Plus tard</button></div></div>`;
  }
  if (updateEl.innerHTML !== html) updateEl.innerHTML = html;
}
updateEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-update]');
  if (!button) return;
  if (button.dataset.update === 'skip') {
    updateSkipped = state.appUpdate?.remote?.sha ?? null;
    try { localStorage.setItem('harn.update-skipped', updateSkipped); } catch {}
    return renderUpdate();
  }
  button.disabled = true;
  try {
    updating = true;
    renderUpdate();
    await post('/api/update/apply');
  } catch (error) {
    updating = false;
    toast(error.message);
    renderUpdate();
  }
});

// ── Rendu ──────────────────────────────────────────────────
function render() {
  if (!state) return;
  if (state.setup.phase !== 'done' && view !== 'onboard') view = 'onboard';
  renderShell();
  renderUpdate();
  renderTasks();
  renderApprovals();
  if (view === 'onboard') renderOnboard();
  else if (view === 'models') renderModels();
  else if (view === 'tuning') renderTuning();
  else if (view === 'machine') { renderMachine(); loadDoc(); if (!access) loadAccess(); }
  else if (view === 'agents') { renderAgents(); loadSystem(); if (!agents) loadAgents(); if (!imageCatalog || imageCatalogKey !== imageKey()) loadImageCatalog(); if (!voiceCatalog || voiceCatalogKey !== voiceKey()) loadVoiceCatalog(); }
  else renderHome();
}

function go(next) {
  view = next;
  try { sessionStorage.setItem('harn.view', next); } catch {}
  if (next === 'machine') loadAccess();
  if (next === 'agents') loadAgents();
  render();
  window.scrollTo({ top: 0 });
}

app.addEventListener('change', async (event) => {
  const select = event.target.closest('[data-effort]');
  if (!select) return;
  try {
    state.prefs = (await post('/api/effort', { modelId: select.dataset.effort, level: select.value })).prefs;
    toast('Réflexion enregistrée, pour toutes les applications');
  } catch (error) { toast(error.message); regions.clear(); }
  render();
});

// La voix des agents : chaque liste enregistre aussitôt. Changer de modèle reprend sa première voix.
app.addEventListener('change', async (event) => {
  const select = event.target.closest('[data-voice-select]');
  if (!select || !voiceCatalog) return;
  const c = voiceCatalog.choice ?? {};
  const next = { model: c.model, voice: c.voice, language: c.language };
  next[select.dataset.voiceSelect] = select.value;
  if (select.dataset.voiceSelect === 'model') next.voice = null;
  try { voiceCatalog = await post('/api/voice/select', next); toast('Voix des agents enregistrée'); } catch (error) { toast(error.message); voiceCatalogKey = null; }
  regions.delete('voice-select');
  renderVoiceModels();
});

app.addEventListener('submit', async (event) => {
  const comboForm = event.target.closest('[data-form="combo"]');
  if (comboForm) {
    event.preventDefault();
    try {
      const asked = comboAsked();
      comboBusy = true;
      comboPlanShown = null;
      renderCombo();
      toast('Le combo démarre : une à trois minutes (la voix est la plus longue)');
      await post('/api/combo/start', asked);
      toast('Combo prêt');
    } catch (error) { comboPlanShown = { error: error.message }; toast(error.message); } finally { comboBusy = false; renderCombo(); }
    return;
  }
  const keyForm = event.target.closest('[data-form="key"]');
  if (keyForm) {
    event.preventDefault();
    const button = keyForm.querySelector('button');
    button.disabled = true;
    try {
      newKey = await post('/api/access/keys', { label: keyForm.querySelector('#key-label').value, pilot: keyForm.querySelector('#key-pilot').checked });
      await loadAccess();
    } catch (error) { toast(error.message); } finally { button.disabled = false; }
    return;
  }
  const pilotForm = event.target.closest('[data-form="peer-pilot"]');
  if (pilotForm) {
    event.preventDefault();
    const button = pilotForm.querySelector('button');
    button.disabled = true;
    try {
      access = await post(`/api/access/peers/${pilotForm.dataset.id}/pilot`, { key: pilotForm.querySelector('input').value });
      renderMachine();
      toast('Pilotage en place : ses demandes d’accord s’afficheront ici');
    } catch (error) { toast(error.message); } finally { button.disabled = false; }
    return;
  }
  const peerForm = event.target.closest('[data-form="peer"]');
  if (peerForm) {
    event.preventDefault();
    const button = peerForm.querySelector('button');
    button.disabled = true;
    const value = (id) => peerForm.querySelector(id).value;
    try {
      access = await post('/api/access/peers', { name: value('#peer-name'), url: value('#peer-url'), key: value('#peer-key') });
      renderMachine();
      toast('Machine ajoutée : ses modèles sont disponibles ici');
    } catch (error) { toast(error.message); } finally { button.disabled = false; }
    return;
  }
  const agentForm = event.target.closest('[data-form="agent-new"], [data-form="agent-edit"]');
  if (agentForm) {
    event.preventDefault();
    const button = agentForm.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      if (agentForm.dataset.form === 'agent-edit') {
        const saved = await saveAgent(agentForm);
        toast(saved.restarted ? `${saved.name} enregistré et relancé avec ses nouveaux réglages` : 'Agent enregistré');
      } else {
        const input = agentForm.querySelector('#agent-name');
        const created = await post('/api/agents', { name: input.value });
        input.value = '';
        agents = [...(agents ?? []), created];
        renderAgents();
        toast(`Agent « ${created.name} » créé`);
      }
    } catch (error) { toast(error.message); } finally { button.disabled = false; }
    return;
  }
  const voiceForm = event.target.closest('[data-form="add-voice"]');
  if (voiceForm) {
    event.preventDefault();
    const input = voiceForm.querySelector('#voice-url');
    const url = input.value.trim();
    if (!/huggingface\.co\/[\w.-]+\/[\w.-]+/.test(url)) return toast('Collez une adresse de dépôt huggingface.co/auteur/modele');
    voiceAdding = { url };
    try {
      const r = await post('/api/voice/add', { url });
      input.value = '';
      toast(voiceCatalog?.canInstall ? `${r.name} ajouté, installation en cours` : `${r.name} ajouté : installez-le sur une machine avec une carte Nvidia ou une Radeon RDNA4`);
      voiceAdding = null;
    } catch (error) { voiceAdding = { url, error: error.message }; }
    voiceCatalogKey = null;
    renderVoiceModels();
    return;
  }
  const musicAddForm = event.target.closest('[data-form="add-music"]');
  if (musicAddForm) {
    event.preventDefault();
    const input = musicAddForm.querySelector('#music-url');
    const url = input.value.trim();
    const where = musicCatalog?.canInstall ? await chooseStorage('ce modèle de musique') : null;
    if (where === undefined) return;
    musicAdding = { url };
    try {
      const r = await post('/api/music/add', { url, storage: where });
      input.value = '';
      toast(musicCatalog?.canInstall ? `${r.name} ajouté, installation en cours` : `${r.name} ajouté`);
      musicAdding = null;
    } catch (error) { musicAdding = { url, error: error.message }; }
    musicCatalogKey = null;
    renderMusicModels();
    return;
  }
  const storageForm = event.target.closest('[data-form="storage-add"]');
  if (storageForm) {
    event.preventDefault();
    try { storage = await post('/api/storage/roots/add', { dir: storageForm.querySelector('#storage-dir').value }); storageForm.reset(); renderStorage(); toast('Emplacement ajouté'); } catch (error) { toast(error.message); }
    return;
  }
  const sampleForm = event.target.closest('[data-form="voice-sample"]');
  if (sampleForm) {
    event.preventDefault();
    const file = sampleForm.querySelector('#voice-sample-file').files[0];
    if (!file) return toast('Choisissez un extrait audio');
    if (file.size > 10 * 1024 * 1024) return toast('Extrait limité à 10 Mo : quelques secondes suffisent');
    const button = sampleForm.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const mime = file.type || ({ wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', mp3: 'audio/mpeg' })[file.name.split('.').pop().toLowerCase()] || '';
      const sample = await post('/api/voice/samples', { name: sampleForm.querySelector('#voice-sample-name').value, text: sampleForm.querySelector('#voice-sample-text').value, language: sampleForm.querySelector('#voice-sample-lang').value, mime, audio: btoa(binary) });
      sampleForm.reset();
      toast(`Voix « ${sample.name} » ajoutée`);
      voiceCatalogKey = null;
      renderVoiceModels();
    } catch (error) { toast(error.message); } finally { button.disabled = false; }
    return;
  }
  const imageForm = event.target.closest('[data-form="add-image"]');
  if (imageForm) {
    event.preventDefault();
    const url = imageForm.querySelector('#image-url').value.trim();
    if (!/huggingface\.co\/[\w.-]+\/[\w.-]+/.test(url)) return toast('Collez une adresse de dépôt huggingface.co/auteur/modele');
    imageInspect = { url, loading: true };
    renderImageModels();
    try { imageInspect = { url, report: await post('/api/images/inspect', { url }) }; } catch (error) { imageInspect = { url, error: error.message }; }
    renderImageModels();
    return;
  }
  const form = event.target.closest('[data-form="add-model"]');
  if (!form) return;
  event.preventDefault();
  const url = form.querySelector('#hf-url').value.trim();
  if (!/huggingface\.co\/[\w.-]+\/[\w.-]+/.test(url)) return toast('Collez une adresse de dépôt huggingface.co/auteur/modele');
  try {
    if (state.active && state.active.status !== 'ready') post(`/api/models/${state.active.modelId}/activate`);
    await post('/api/pi/launch', { model: state.active?.modelId, prompt: `Installe ce modèle avec le skill installer-un-modele : ${url}` });
    toast('pi agent s’ouvre et analyse le modèle');
  } catch (error) { toast(error.message); }
});

navEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-view]');
  if (button) go(button.dataset.view);
});

app.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === 'view') return go(id);
  if (action === 'copy-api') return copy(API, 'Adresse de l’API copiée : collez-la dans votre application');
  if (action === 'copy-text') return copy(button.dataset.text, 'Copié');
  if (action === 'key-done') { newKey = null; return renderMachine(); }
  if (action === 'dismiss') {
    dismissed.add(id);
    try { localStorage.setItem('harn.dismissed', JSON.stringify([...dismissed])); } catch {}
    regions.delete('checks');
    return render();
  }
  button.disabled = true;
  try {
    if (action === 'pi') {
      if (state.active && state.active.status !== 'ready') post(`/api/models/${state.active.modelId}/activate`);
      // « Tester » vise le modèle affiché, celui qui est chargé ; le modèle par défaut (cœur)
      // reste celui des autres lancements de pi et des applications.
      const r = await post('/api/pi/launch', state.active?.modelId ? { model: state.active.modelId } : {}); toast(`pi agent s’ouvre avec ${nameOf(r.model)}`); }
    if (action === 'retry') await post('/api/setup/start');
    if (action === 'install') {
      if (pending.has(id) || busyModels().includes(id)) return toast('Déjà en cours : suivez-la dans « En cours »');
      const where = await chooseStorage(nameOf(id));
      if (where === undefined) return;
      pending.set(id, { label: nameOf(id), since: Date.now(), model: id });
      render();
      try { await post(`/api/models/${id}/install`, { storage: where }); } catch (error) { pending.delete(id); render(); throw error; }
      toast('Installation lancée · suivi dans « En cours », votre IA reste disponible');
    }
    if (action === 'favorite') { const r = await post(`/api/models/${id}/favorite`); toast(r.favorite ? `${nameOf(id)} est le modèle par défaut` : 'Plus de modèle par défaut'); }
    if (action === 'image-install') { const where = await chooseStorage('ce modèle d’images'); if (where === undefined) return; await post(`/api/images/${id}/install`, { storage: where }); toast('Installation du modèle d’images'); }
    if (action === 'image-delete') {
      if (!confirm('Supprimer ce modèle d’images et ses fichiers ?')) return;
      await post(`/api/images/${id}/delete`);
      toast('Modèle d’images supprimé');
    }
    if (action === 'image-add') {
      // Le choix de variante du dépôt analysé l'emporte sur la version conseillée.
      const select = button.closest('.image-inspect')?.querySelector('#image-variant');
      const r = await post('/api/images/add', { repo: button.dataset.repo, file: select?.value || button.dataset.file });
      if (select || button.closest('.image-inspect')) {
        imageInspect = null;
        document.getElementById('image-url').value = '';
        renderImageModels();
      }
      toast(`${r.name} : installation lancée`);
    }
    if (action === 'lora-delete') {
      if (!confirm(`Supprimer le LoRA ${button.dataset.file} ?\n\nLe fichier est effacé du dossier de l’agent.`)) return;
      const saved = await post(`/api/agents/${id}/loras/${encodeURIComponent(button.dataset.file)}/delete`);
      agents = agents.map((a) => (a.id === saved.id ? saved : a));
      renderAgents();
      toast('LoRA supprimé');
    }
    if (action === 'image-hub-check') { await post('/api/images/hub/check'); toast('Recherche de modèles d’images sur Hugging Face'); }
    if (action === 'storage-default') { storage = await post('/api/storage/default', { dir: id }); renderStorage(); toast('Emplacement par défaut enregistré'); }
    if (action === 'storage-remove') { storage = await post('/api/storage/roots/remove', { dir: id }); renderStorage(); toast('Emplacement retiré'); }
    if (action === 'storage-move') {
      const unit = storage?.units.find((u) => u.rel === id);
      if (!confirm(`Déplacer ${unit?.label ?? id} vers ${button.dataset.root} ?\n\nLes fichiers sont copiés, vérifiés, puis effacés de leur disque actuel. Le modèle reste utilisable ailleurs pendant la copie, mais pas lui.`)) return;
      await post('/api/storage/move', { rel: id, root: button.dataset.root });
      toast('Déplacement lancé');
      loadStorage({ force: true });
    }
    if (action === 'music-install') { const where = await chooseStorage('la musique'); if (where === undefined) return; await post(`/api/music/models/${id}/install`, { storage: where }); toast('Installation du modèle de musique lancée, en arrière-plan'); }
    if (action === 'music-delete') {
      if (!confirm('Supprimer ce modèle de musique et ses fichiers ?')) return;
      musicCatalog = await post(`/api/music/models/${id}/delete`); renderMusicModels(); toast('Modèle de musique supprimé');
    }
    if (action === 'music-select') { musicCatalog = await post(`/api/music/models/${id}/select`); renderMusicModels(); toast('Modèle de musique par défaut enregistré'); }
    if (action === 'music-start') { toast('Le modèle de musique démarre : une demi-minute à deux minutes'); musicCatalog = await post(`/api/music/models/${id}/start`); renderMusicModels(); toast('Musique en marche'); }
    if (action === 'music-stop') { musicCatalog = await post('/api/music/stop'); renderMusicModels(); toast('Musique arrêtée'); }
    if (action === 'voice-install') { const where = await chooseStorage('ce modèle de voix'); if (where === undefined) return; await post(`/api/voice/models/${id}/install`, { storage: where }); toast('Installation du modèle de voix lancée, en arrière-plan'); }
    if (action === 'voice-delete') {
      if (!confirm('Supprimer ce modèle de voix et ses fichiers ?')) return;
      voiceCatalog = await post(`/api/voice/models/${id}/delete`); renderVoiceModels(); toast('Modèle de voix supprimé');
    }
    if (action === 'combo-plan') {
      try {
        const answer = await post('/api/combo/plan', comboAsked());
        comboPlanShown = { plan: answer.plan, machine: answer.machine ?? null };
      } catch (error) { comboPlanShown = { error: error.message }; }
      renderCombo();
    }
    if (action === 'combo-preset') {
      const preset = comboPresetsList.find((p) => p.id === id);
      if (!preset) return;
      comboBusy = true;
      renderCombo();
      try {
        toast('Le combo démarre : une à trois minutes (la voix est la plus longue)');
        await post('/api/combo/start', { models: preset.models.map((m) => m.id), ...(preset.minContext ? { minContext: preset.minContext } : {}) });
        loadComboChoices();
      } catch (error) { toast(error.message); } finally { comboBusy = false; renderCombo(); }
    }
    if (action === 'combo-stop') { await post('/api/combo/stop', id ? { machine: id } : {}); toast('Combo arrêté'); }
    if (action === 'voice-start') { toast('Le modèle de voix démarre : une à deux minutes'); voiceCatalog = await post(`/api/voice/models/${id}/start`); renderVoiceModels(); toast('Voix en marche'); }
    if (action === 'voice-sample-delete') {
      if (!confirm('Supprimer cette voix clonée ?')) return;
      voiceCatalog = await post(`/api/voice/samples/${id}/delete`); renderVoiceModels(); toast('Voix supprimée');
    }
    if (action === 'voice-preview') {
      toast('La voix se prépare… (une à deux minutes si le modèle ne tourne pas encore)');
      const response = await fetch('/api/voice/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `Erreur ${response.status}`);
      const audio = new Audio(URL.createObjectURL(await response.blob()));
      audio.addEventListener('ended', () => URL.revokeObjectURL(audio.src));
      await audio.play().catch(() => toast('Le navigateur refuse de lire ce son (Ogg/Opus)'));
    }
    if (action === 'image-hub-dismiss') { await post('/api/images/hub/dismiss', { repo: button.dataset.repo }); toast('Ce modèle ne sera plus proposé'); }
    if (action === 'delete-model') {
      const m = modelOf(id);
      const warn = state.active?.modelId === id ? '\n\nC’est le modèle chargé : il sera déchargé.' : '';
      if (!confirm(`Supprimer ${m.name} · ${m.variant} ?\n\nSes fichiers (${gb(m.totalBytes)}), ses réglages et ses notes seront effacés.${m.custom ? ' Il disparaîtra aussi de la liste ; vous pourrez le rajouter depuis Hugging Face.' : ' Il restera dans le catalogue pour être réinstallé.'}${warn}`)) return;
      const r = await post(`/api/models/${id}/delete`);
      catalog = await fetch('/api/catalog').then((res) => res.json());
      regions.clear(); app.dataset.view = ''; render();
      toast(`${m.name} supprimé${r.freedBytes ? ` · ${gb(r.freedBytes)} libérés` : ''}${r.droppedEngines?.length ? ` · moteur retiré : ${r.droppedEngines.join(', ')}` : ''}`);
    }
    if (action === 'activate') { await post(`/api/models/${id}/activate`); toast('Chargement…'); }
    if (action === 'unload') { await post('/api/engine/stop'); toast('Carte graphique libérée'); }
    if (action === 'unload-one') { await post(`/api/models/${id}/unload`); toast(`${nameOf(id)} déchargé`); }
    if (action === 'open-log') { await post(`/api/models/${id}/log`); toast('Journal ouvert'); }
    if (action === 'retry') { await post(`/api/models/${id}/retry`); toast('Nouvelle tentative'); }
    if (action === 'ask-pi') { const r = await post(`/api/models/${id}/ask-pi`); toast(`pi s’ouvre avec ${nameOf(r.helper)} pour dépanner`); }
    if (action === 'iq-final') { await post(`/api/models/${id}/iq/finale`); toast('Finale lancée : 3 à 25 minutes selon le modèle'); }
    if (action === 'iq') { await post(`/api/models/${id}/iq`); toast('Test d’intelligence lancé'); }
    if (action === 'models-tab') return showModelTab(id);
    if (action === 'model-sort' || action === 'model-sort-dir') {
      if (action === 'model-sort-dir') modelSort.dir = modelSort.dir === 'desc' ? 'asc' : 'desc';
      // Nouveau critère : du plus grand au plus petit (le plus récent, le plus gros…) d'abord.
      else if (modelSort.key !== id) modelSort = { key: id, dir: 'desc' };
      try { localStorage.setItem('harn.model-sort', JSON.stringify(modelSort)); } catch {}
      return render();
    }
    if (action === 'usage') {
      const r = await post('/api/prefs', { usage: id });
      state.prefs = r.prefs;
      regions.delete('tune-head');
      return render();
    }
    if (action === 'engine-find') {
      toast('Recherche d’un moteur…');
      const r = await post('/api/engines/find', id ? { modelId: id } : { arch: button.dataset.arch, name: button.dataset.name, repo: button.dataset.repo });
      toast(r.message);
    }
    if (action === 'bench') { await post(`/api/models/${id}/bench`); toast('Nouvelle mesure en cours'); }
    if (action === 'bench-all') { const r = await post('/api/bench/all'); toast(`${r.count} banc${r.count > 1 ? 's' : ''} en file, l’un après l’autre`); }
    if (action === 'gpu-ok') await post('/api/checks/gpu-change-ok/apply');
    if (action === 'cmd-show') {
      engineCmd = await fetch('/api/engine/command').then(async (r) => (r.ok ? r.json() : { error: (await r.json()).error }));
      renderEngineCmd();
    }
    if (action === 'cmd-close') { engineCmd = null; renderEngineCmd(); }
    if (action === 'cmd-copy' && engineCmd && !engineCmd.error) await copy(commandText(engineCmd, Boolean(button.dataset.share)), button.dataset.share ? 'Commande copiée, prête à partager' : 'Commande copiée');
    if (action === 'engines-check') { await post('/api/engines/watch/check'); toast('Vérification des moteurs'); }
    if (action === 'engine-update') {
      const { id, label, target, count } = button.dataset;
      if (!confirm(`Passer ${label} à ${target} ?\n\nC’est du code tiers que Harn va télécharger, compiler et exécuter. La nouvelle version est installée à côté de l’ancienne, puis ${Number(count) ? `${count === '1' ? 'le modèle qui s’en sert repasse' : `les ${count} modèles qui s’en servent repassent`} au banc (la carte est occupée pendant ce temps)` : 'elle servira aux prochains modèles'}. Si l’un échoue ou ralentit, l’ancienne version et ses réglages reviennent.`)) return;
      await post('/api/engines/watch/apply', { id });
      toast(`Mise à jour de ${label} lancée`);
    }
    if (action === 'hub-check') { await post('/api/watch/check'); toast('Recherche des nouveautés sur Hugging Face'); }
    if (action === 'hub-dismiss') { await post('/api/watch/dismiss', { repo: button.dataset.repo }); toast('Ce modèle ne sera plus proposé'); }
    if (action === 'hub-install') {
      const { repo, quant, mmproj } = button.dataset;
      if (!confirm(`Installer ${repo} · ${quant} ?

Harn le télécharge, le règle pour votre carte et teste son intelligence. Votre IA actuelle reste disponible pendant ce temps.`)) return;
      const key = `hub:${repo}:${quant}`;
      if (pending.has(key)) return toast('Déjà en cours : suivez-la dans « En cours »');
      const where = await chooseStorage(`${repo} · ${quant}`);
      if (where === undefined) return;
      pending.set(key, { label: `${repo} · ${quant}`, since: Date.now(), known: new Set(busyModels()) });
      renderTasks();
      try { await post('/api/custom/install', { url: `https://huggingface.co/${repo}`, quant, mmproj: mmproj || null, storage: where }); } catch (error) { pending.delete(key); renderTasks(); throw error; }
      toast('Installation lancée · suivi dans « En cours »');
    }
    if (action === 'check') { const r = await post(`/api/checks/${id}/apply`); toast(r.message); }
    if (action === 'key-revoke') {
      if (!confirm(`Révoquer la clé « ${button.dataset.label} » ?\n\nLes applications qui l’utilisent seront refusées. Elle ne pourra pas être réactivée.`)) return;
      const r = await post(`/api/access/keys/${id}/revoke`);
      access = r.access;
      renderMachine();
      toast(`Clé « ${r.revoked.label} » révoquée`);
    }
    if (action === 'peer-remove') {
      if (!confirm(`Retirer « ${button.dataset.label} » ?\n\nSes modèles ne seront plus proposés ici. Pensez à révoquer sa clé sur l’autre machine.`)) return;
      access = await post(`/api/access/peers/${id}/remove`);
      renderMachine();
      toast(`« ${button.dataset.label} » retirée`);
    }
    if (action === 'peer-unpilot') {
      access = await post(`/api/access/peers/${id}/pilot`, { key: null });
      renderMachine();
      toast(`« ${button.dataset.label} » n’est plus pilotée d’ici`);
    }
    if (action === 'peer-refresh') {
      access = await post('/api/access/peers/refresh');
      renderMachine();
    }
    if (action === 'lan') {
      access = await post('/api/access/lan', { enabled: Boolean(button.dataset.on) });
      renderMachine();
      toast(access.lan.enabled ? `API ouverte au réseau local (port ${access.lan.port})` : 'API fermée au réseau local');
    }
    if (action === 'agent-launch') {
      // Lancé avec ce qui est à l'écran : la fiche est enregistrée d'abord.
      const saved = await saveAgent(button.closest('form'));
      const r = await post(`/api/agents/${id}/launch`);
      // Avec tmux, Harn sait qu'il tourne : la fiche le montre tout de suite.
      if (r.session) { agents = agents.map((a) => (a.id === id ? { ...a, running: true } : a)); renderAgents(); }
      toast(r.restarted || saved.restarted ? `${saved.name} est relancé avec ses nouveaux réglages` : r.resumed ? `${saved.name} tourne déjà : son terminal est rouvert` : r.restarted ? `${saved.name} est relancé avec ses nouveaux réglages` : `${saved.name} s’ouvre avec ${nameOf(r.model)}`);
    }
    if (action === 'voice-stop') { await post('/api/voice/stop'); toast('Voix arrêtée'); }
    if (action === 'agent-stop') {
      const r = await post(`/api/agents/${id}/stop`);
      agents = agents.map((a) => (a.id === id ? { ...a, running: false } : a));
      renderAgents();
      toast(`${r.name} est arrêté`);
    }
    if (action === 'agents-overview') {
      const r = await post('/api/agents/_overview');
      toast(r.already ? 'La vue d’ensemble est déjà ouverte dans un terminal' : `${r.agents.length} agents dans une seule fenêtre`);
    }
    if (action === 'agent-delete') {
      const agent = agents.find((a) => a.id === id);
      if (!confirm(`Supprimer l’agent « ${agent.name} » ?\n\nSes consignes, ses conversations et tout son dossier de travail seront effacés.`)) return;
      await post(`/api/agents/${id}/delete`);
      agents = agents.filter((a) => a.id !== id);
      renderAgents();
      toast(`Agent « ${agent.name} » supprimé`);
    }
    if (action === 'edit-system') { const r = await post('/api/pi/system/open'); toast(`Instructions ouvertes dans le ${r.editor}`); }
    if (action === 'ketch-test') {
      ketchTest = { running: true };
      renderMachine();
      try { ketchTest = await post('/api/ketch/test'); } catch (error) { ketchTest = { error: error.message }; }
      renderMachine();
    }
    if (action === 'open-doc') { await post('/api/machine-doc/open'); toast('Carnet ouvert'); }
    if (action === 'analyse') { await post('/api/machine-doc/analyse'); toast('L’IA locale relit ses mesures'); }
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
});

async function boot() {
  const initial = await fetch('/api/state').then((r) => r.json());
  catalog = initial.catalog;
  state = initial.state;
  benchMarks = benchMarksOf();
  live = initial.live;
  try { view = sessionStorage.getItem('harn.view') ?? 'home'; } catch { view = 'home'; }
  // Lien direct vers une vue (http://127.0.0.1:4747/#models).
  const linked = location.hash.slice(1);
  if (document.querySelector(`.nav [data-view="${CSS.escape(linked)}"]`)) view = linked;
  if (state.setup.phase !== 'done') view = 'onboard';
  render();

  const source = new EventSource('/api/events');
  source.addEventListener('state', (event) => {
    state = JSON.parse(event.data);
    // La note globale est calculée par le serveur : on recharge le catalogue quand un banc change.
    const marks = benchMarksOf();
    const stale = marks !== benchMarks;
    benchMarks = marks;
    if (stale || Object.keys(state.models).some((id) => !catalog.some((m) => m.id === id))) fetch('/api/catalog').then((r) => r.json()).then((list) => { catalog = list; regions.clear(); app.dataset.view = ''; render(); });
    render();
    if (view === 'machine') loadDoc();
  });
  source.addEventListener('toast', (event) => toast(JSON.parse(event.data)));
  source.addEventListener('live', (event) => {
    live = JSON.parse(event.data);
    if (view === 'home') { renderGauge(); renderActivity(); }
  });
  // Après une mise à jour, le serveur relancé sert le nouveau code : on recharge la page.
  source.onopen = () => { if (updating) location.reload(); };
  source.onerror = () => { statusEl.innerHTML = '<span class="dot error"></span><span><b>Connexion perdue</b>Harn est-il fermé ?</span>'; };
}
setInterval(() => { if (state?.setup.phase === 'running') render(); else if (pending.size) renderTasks(); }, 1000);
boot();
