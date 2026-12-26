import { spawn } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { MODELS, displayName, modelById, totalBytes, variantOf } from './catalog.mjs';
import { globalRating, paramsOf } from './rating.mjs';
import { IQ_VERSION } from './iq-test.mjs';
import { defaultEffort, effortChoices, effortOf } from './effort.mjs';
import { reapOrphans, stopEngine } from './engine.mjs';
import { comboChoices, comboRequest, resetComboState, stopCombo } from './combo.mjs';
import { comboPresets, resolveCombo } from './combo-presets.mjs';
import { comboMember, comboVoice } from './combo-state.mjs';
import { handleV1, handleV1Upgrade, setActivator, setCombos, setImages, setMusic, setVoice } from './gateway.mjs';
import { addViewer, getLive, live, loadRecent } from './metrics.mjs';
import { updateSharing } from './placement.mjs';
import { DIRS, PORTS } from './paths.mjs';
import { APPEND_SYSTEM, configurePi, ensureAppendSystem, ketchSearch, launchPi, openInEditor } from './pi.mjs';
import { installKetch } from './runtimes.mjs';
import { proposeEngine } from './setup.mjs';
import { dropUnusedEngines, readModelCard } from './engines.mjs';
import { sandboxAvailable } from './sandbox.mjs';
import { activate, activationBlocker, busyWith, customJobState, deleteModel, installLogPath, pickHelper, inspectForMachine, inspectLoraFor, installAndTune, installCustom, installLora, refreshHardware, runAnalysis, runFirstSetup, runIq, tuneModel } from './setup.mjs';
import { inspectRepo, installedShas, loadCustomModels, parseRepo } from './custom-models.mjs';
import { machineDocPath, writeMachineFacts } from './machine-doc.mjs';
import { bus, getState, loadState, save, update } from './state.mjs';
import { applyCheck } from './system-checks.mjs';
import { benchWithProgress } from './bench.mjs';
import { benchTodo } from './gpu-profiles.mjs';
import { createKey, flushKeys, internalKey, keysEnforced, listKeys, loadKeys, revokeKey } from './api-keys.mjs';
import { gpuFree, isImageJob } from './gpu-queue.mjs';
import { watchIdle } from './idle.mjs';
import { addImageModel, checkImageHub, dismissImageSuggestion, imageIdOf, inspectImageRepo, loadImageModels, watchImageHub } from './image-hub.mjs';
import { deleteImageModel, generateImage, imageModelById, imagesReport, installImageModel, loraTargets } from './images.mjs';
import { listLoras, loraDirOf } from './loras.mjs';
import { addRoot, listUnits, moveUnit, removeRoot, setDefaultRoot, storageRoots } from './storage.mjs';
import { addMusicModel, deleteMusicModel, generateMusic, inspectMusicModel, installMusicModel, musicReport, resetMusicState, selectMusicModel, startMusic, stopMusic } from './music.mjs';
import { addVoiceModel, addVoiceSample, deleteVoiceModel, deleteVoiceSample, inspectVoiceModel, installVoiceModel, voiceActivity, voiceModelById, openStream, reapVoiceContainer, resetVoiceState, selectVoice, speak, startVoice, stopVoice, voiceOffer, voiceReport } from './voice.mjs';
import { agentForImages, agentForVoice, claimCard, remoteModels, createAgent, deleteAgent, deleteAgentLora, launchAgent, listAgents, openOverview, startAgents, stopAgent, updateAgent } from './agents.mjs';
import { approvalOf, decideApproval, requestApproval } from './approvals.mjs';
import { proposeCleanup } from './cleanup.mjs';
import { lanDetails, startLan, stopLan } from './lan.mjs';
import { addPeer, decideRemote, peersReport, refreshPeers, removePeer, setPilotKey, startPeers } from './peers.mjs';
import { applyUpdate, checkForUpdate, watchForUpdates } from './updater.mjs';
import { checkHub, dismissHub, watchHub } from './watch.mjs';
import { applyEngineUpdate, checkEngines, watchEngines } from './engine-updates.mjs';
import { checkSupport, watchSupport } from './support-watch.mjs';

const ORIGIN = `http://127.0.0.1:${PORTS.app}`;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

// Le catalogue inclut les modèles ajoutés depuis Hugging Face : il se recalcule à chaque lecture.
const catalog = () => MODELS.map((model) => ({ ...model, variant: variantOf(model), totalBytes: totalBytes(model), paramsB: paramsOf(model), rating: globalRating(model, getState().profiles?.[model.id]),
  effort: { choices: effortChoices(model), default: defaultEffort(model), value: effortOf(model) } }));

function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

// Les actions de contrôle ne viennent que de notre propre page : une autre page web ouverte
// dans le navigateur ne doit pas pouvoir lancer un téléchargement de 70 Go.
function sameOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  return !origin || origin === ORIGIN || origin === `http://localhost:${PORTS.app}`;
}

// Un clic dans notre fenêtre, et pas un programme local (pi, son outil bash, un script) : le
// navigateur seul pose ces deux en-têtes. Un programme peut les imiter, mais il faut le vouloir ;
// c'est la frontière entre ce que pi demande et ce que l'utilisateur accorde.
function fromOurPage(req) {
  return req.headers['sec-fetch-site'] === 'same-origin' && Boolean(req.headers.origin) && sameOrigin(req);
}

// DNS rebinding : un site piégé dont le nom pointe vers 127.0.0.1 devient « même origine » pour
// le navigateur et pourrait lire l'état, les chemins, le carnet. Il garde son propre nom dans
// l'en-tête Host : on ne répond qu'aux noms de la boucle locale.
const LOCAL_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
function localHost(req) {
  try { return LOCAL_NAMES.has(new URL(`http://${req.headers.host ?? ''}`).hostname); } catch { return false; }
}

function accessReport(keys) {
  return { ...keys, localUrl: `${ORIGIN}/v1`, lan: { enabled: Boolean(getState().lan), ...lanDetails() }, peers: peersReport() };
}

// Le port réseau ne sert que /v1 (et /k/<clé>/v1) ; tout le reste n'existe pas pour lui.
async function lanHandler(req, res) {
  const url = new URL(req.url, 'http://lan');
  // Un client distant qui échoue ne dit souvent rien d'utile : chaque réponse en erreur laisse
  // une ligne (chemin sans la clé), pour voir s'il frappe à la bonne adresse.
  res.on('finish', () => {
    if (res.statusCode < 400 || res.statusCode === 401) return; // 401 : déjà détaillé par gateway.mjs
    console.warn(`[harn] réseau ${new Date().toLocaleTimeString('fr-FR')} ${req.method} ${url.pathname.replace(/^\/k\/[^/]+/, '/k/<clé>')} → ${res.statusCode} depuis ${req.socket.remoteAddress} (${req.headers['user-agent'] ?? '?'})`);
  });
  try {
    if (url.pathname.startsWith('/v1/') || url.pathname.startsWith('/k/')) return await handleV1(req, res, url, { lan: true });
    json(res, 404, { error: 'introuvable' });
  } catch (error) {
    if (!res.headersSent) json(res, 500, { error: error.message });
    else res.end();
  }
}

async function setLan(enabled) {
  if (enabled) {
    if (!keysEnforced()) throw Object.assign(new Error('Créez d’abord une clé API : le réseau local l’exige.'), { status: 409 });
    await startLan(lanHandler, (req, socket, head) => { handleV1Upgrade(req, socket, head, { lan: true }).catch(() => socket.destroy()); });
  } else {
    await stopLan();
  }
  update((s) => { s.lan = enabled; });
}

async function serveStatic(res, pathname) {
  const file = path.normalize(path.join(DIRS.public, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(DIRS.public)) return json(res, 403, { error: 'interdit' });
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch {
    json(res, 404, { error: 'introuvable' });
  }
}

// Un résumé lisible par un agent : ce qui tourne, ce qui se télécharge, ce qui se mesure.
function compactStatus() {
  const s = getState();
  const downloads = Object.entries(s.downloads).filter(([, d]) => !d.done).map(([id, d]) => ({ id, file: d.label, percent: d.total ? Math.round((d.received / d.total) * 100) : null, speedMBps: d.speed ? +(d.speed / 1e6).toFixed(0) : null }));
  const models = MODELS.filter((m) => s.models[m.id]?.installedAt || s.models[m.id]?.installing).map((m) => {
    const p = s.profiles[m.id] ?? {};
    // Chaque réglage essayé par le banc et son débit : pi y voit ce qui a déjà été mesuré ici
    // (MTP, DFlash2, KV…) au lieu de le croire absent.
    const tried = (p.bench?.arms ?? []).map((a) => ({ etape: a.stage, reglage: a.label, tps: a.tps ?? null, ...Object.fromEntries((a.workloads ?? []).map((w) => [w.workload, Math.round(w.tps)])), ...(a.error ? { erreur: a.error } : {}), ...(a.ok === false && !a.error ? { ecarte: 'marge VRAM insuffisante' } : {}) }));
    return { id: m.id, name: displayName(m), installed: Boolean(s.models[m.id]?.installedAt), installing: Boolean(s.models[m.id]?.installing), tuning: s.models[m.id]?.tuneDetail ?? null, benchTps: p.bench?.winner?.tps ?? null, setting: p.bench?.winner?.label ?? null, reglagesEssayes: tried.length ? tried : null, context: p.tuning?.context ?? null, paramsB: paramsOf(m), noteGlobale: globalRating(m, p)?.score ?? null, intelligence: p.iq?.version === IQ_VERSION ? { score: p.iq.score, ...Object.fromEntries(Object.entries(p.iq.categories).map(([k, c]) => [k, `${c.points}/125, palier ${c.level}`])), reflexion: p.iq.verbosity.label } : null, iqRunning: p.iqRunning ?? null, quality: m.quality, error: s.models[m.id]?.error ?? null };
  });
  const engines = Object.entries(s.runtimes ?? {}).map(([id, r]) => `${id} ${r.tag ?? r.commit?.slice(0, 7) ?? ''}`.trim());
  return { machine: s.plan?.summary?.machine, engines, objective: '100k-150k de contexte, 40 tok/s minimum, le modèle le plus intelligent possible', active: s.active ? { model: s.active.modelId, status: s.active.status } : null, charges: Object.entries(s.engines ?? {}).map(([id, e]) => ({ model: id, status: e.status, vramMiB: s.profiles[id]?.vram?.mib ?? null })), busyWith: busyWith(), downloads, models };
}

function events(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const send = (type, payload) => res.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);
  send('state', getState());
  send('live', getLive());
  const onState = (state) => send('state', state);
  const onLive = (snapshot) => send('live', snapshot);
  const onToast = (message) => send('toast', message);
  bus.on('state', onState);
  bus.on('toast', onToast);
  live.on('live', onLive);
  const release = addViewer();
  const keepAlive = setInterval(() => res.write(': ping\n\n'), 15_000);
  req.on('close', () => {
    bus.off('state', onState);
    bus.off('toast', onToast);
    live.off('live', onLive);
    clearInterval(keepAlive);
    release();
  });
}

// Ce qu'un arrêt interromprait : installations, réglages, bancs, téléchargements, analyse,
// requête d'inférence en vol. Sert à « npm run stop » et « npm run restart ».
function activity() {
  const s = getState();
  const name = (id) => { const m = modelById(id); return m ? displayName(m) : id; };
  const out = [];
  if (s.setup?.phase === 'running') out.push('Première installation de Harn');
  const job = customJobState();
  if (job?.running) out.push(`Ajout d’un modèle depuis Hugging Face (${job.detail ?? job.step})`);
  for (const [id, m] of Object.entries(s.models ?? {})) {
    if (m.installing) out.push(`Installation de ${name(id)}`);
    else if (m.tuneDetail) out.push(`Réglage de ${name(id)} (${m.tuneDetail})`);
  }
  if (isImageJob(busyWith())) out.push('Génération d’une image');
  else if (busyWith() && !s.models?.[busyWith()]?.tuneDetail) out.push(`Banc de vitesse sur ${name(busyWith())}`);
  for (const [id, p] of Object.entries(s.profiles ?? {})) if (p.iqRunning) out.push(`Test d’intelligence de ${name(id)} (${p.iqRunning})`);
  for (const [, d] of Object.entries(s.downloads ?? {})) if (!d.done) out.push(`Téléchargement de ${d.label}`);
  if (s.machineDoc?.analysing) out.push('Analyse de la machine par pi');
  for (const [id, e] of Object.entries(s.engines ?? {})) if (e.status === 'loading') out.push(`Chargement de ${name(id)}`);
  if (getLive().request) out.push('Une réponse est en cours de génération');
  return out;
}

// Les actions longues répondent tout de suite ; leur avancement passe par /api/events.
const background = (promise) => { promise.catch((error) => console.error(`[harn] ${error.message}`)); };

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // api, ...
  if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, { state: getState(), live: getLive(), catalog: catalog() });
  if (req.method === 'GET' && url.pathname === '/api/catalog') return json(res, 200, catalog());
  if (req.method === 'GET' && url.pathname === '/api/images') return json(res, 200, imagesReport());
  if (req.method === 'GET' && url.pathname === '/api/status') return json(res, 200, compactStatus());
  if (req.method === 'GET' && url.pathname === '/api/custom/job') return json(res, 200, customJobState() ?? { running: false });
  if (req.method === 'GET' && url.pathname === '/api/activity') return json(res, 200, { pid: process.pid, activity: activity() });
  if (req.method === 'POST' && url.pathname === '/api/shutdown') {
    // Arrêt demandé par « npm run stop » / « npm run restart » : on répond, puis on ferme proprement.
    json(res, 200, { ok: true, pid: process.pid });
    setTimeout(shutdown, 50);
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/events') return events(req, res);
  // Un identifiant inconnu : on le dit, avec les identifiants valables (pi en devinait un).
  if (req.method === 'GET' && parts[1] === 'models' && parts[3] === 'log' && !modelById(parts[2])) {
    const known = Object.keys(getState().models ?? {});
    return json(res, 404, { error: `Modèle inconnu : « ${parts[2]} ». Identifiants des modèles de cette machine : ${known.join(', ') || 'aucun'}` });
  }
  if (req.method === 'GET' && parts[1] === 'models' && parts[3] === 'log' && modelById(parts[2])) {
    const text = await readFile(installLogPath(parts[2]), 'utf8').catch(() => '');
    const entry = getState().models[parts[2]] ?? {};
    return json(res, 200, { model: parts[2], error: entry.error ?? null, installed: Boolean(entry.installedAt), installing: Boolean(entry.installing), log: text.split(/\r?\n/).slice(-200).join('\n') });
  }
  if (req.method === 'GET' && url.pathname === '/api/pi/system') {
    return json(res, 200, { file: APPEND_SYSTEM, text: await ensureAppendSystem() });
  }
  if (req.method === 'GET' && url.pathname === '/api/machine-doc') {
    const file = getState().hardware ? machineDocPath(getState().hardware) : null;
    const text = file ? await readFile(file, 'utf8').catch(() => '') : '';
    return json(res, 200, { file, text });
  }
  if (req.method === 'GET' && url.pathname === '/api/engine/command') {
    // La commande exacte du moteur chargé, pour la partager. Strata : sa config JSON en plus.
    const active = getState().active;
    if (!active?.command) return json(res, 404, { error: 'Aucun moteur lancé depuis ce démarrage de Harn' });
    const configArg = active.args[active.args.indexOf('--config') + 1];
    const config = active.args.includes('--config') ? await readFile(path.resolve(active.cwd ?? '', configArg), 'utf8').catch(() => null) : null;
    return json(res, 200, { modelId: active.modelId, label: active.label, status: active.status, command: active.command, args: active.args, cwd: active.cwd ?? null, config, configName: config ? configArg : null });
  }
  if (req.method === 'GET' && url.pathname === '/api/access') return json(res, 200, accessReport(await listKeys()));
  if (req.method === 'GET' && url.pathname === '/api/agents') return json(res, 200, { agents: await listAgents(), remoteModels: remoteModels() });
  if (req.method === 'GET' && url.pathname === '/api/voice') return json(res, 200, voiceReport());
  if (req.method === 'GET' && url.pathname === '/api/storage') return json(res, 200, await storageReport());
  if (req.method === 'GET' && url.pathname === '/api/music') return json(res, 200, musicReport());
  if (req.method === 'GET' && url.pathname === '/api/combo') {
    try { return json(res, 200, { ...await comboRequest('status', { machine: url.searchParams.get('machine') }), ...(url.searchParams.get('machine') ? {} : { choices: comboChoices() }) }); } catch (error) { return json(res, error.status ?? 500, { error: error.message }); }
  }
  if (req.method === 'GET' && parts[1] === 'approvals' && parts[2]) {
    const entry = approvalOf(parts[2]);
    return entry ? json(res, 200, entry) : json(res, 404, { error: 'Demande inconnue ou expirée (Harn a-t-il redémarré ?)' });
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'méthode' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'origine refusée' });

  // Clés API et réseau local : réservés à la fenêtre de Harn.
  if (parts[1] === 'access' || parts[1] === 'approvals') {
    if (!fromOurPage(req)) return json(res, 403, { error: 'À faire depuis la fenêtre de Harn' });
    const body = await new Response(req).json().catch(() => ({}));
    try {
      if (url.pathname === '/api/access/keys') return json(res, 200, await createKey(body.label, { pilot: body.pilot === true }));
      if (parts[2] === 'keys' && parts[3] && parts[4] === 'revoke') {
        const revoked = await revokeKey(parts[3], { keepOne: Boolean(getState().lan) });
        return json(res, 200, { revoked, access: accessReport(await listKeys()) });
      }
      if (url.pathname === '/api/access/lan') {
        await setLan(body.enabled === true);
        return json(res, 200, accessReport(await listKeys()));
      }
      // Les autres machines Harn dont on utilise les modèles (peers.mjs).
      if (url.pathname === '/api/access/peers') { await addPeer(body); return json(res, 200, accessReport(await listKeys())); }
      if (url.pathname === '/api/access/peers/refresh') { await refreshPeers(); return json(res, 200, accessReport(await listKeys())); }
      // Piloter une autre machine : sa clé de pilotage (null la retire).
      if (parts[2] === 'peers' && parts[3] && parts[4] === 'pilot') { await setPilotKey(parts[3], body.key ?? null); return json(res, 200, accessReport(await listKeys())); }
      // Une demande d'une machine pilotée, décidée ici d'un clic.
      if (parts[1] === 'approvals' && parts[2] === 'remote' && parts[3] && parts[4] && ['accept', 'refuse'].includes(parts[5])) return json(res, 200, await decideRemote(parts[3], parts[4], parts[5] === 'accept'));
      if (parts[2] === 'peers' && parts[3] && parts[4] === 'remove') { await removePeer(parts[3]); return json(res, 200, accessReport(await listKeys())); }
      if (parts[1] === 'approvals' && parts[2] && ['accept', 'refuse'].includes(parts[3])) return json(res, 200, decideApproval(parts[2], parts[3] === 'accept'));
    } catch (error) {
      return json(res, error.status ?? 500, { error: error.message });
    }
    return json(res, 404, { error: 'inconnu' });
  }

  // Images : un agent en demande une (outil generate_image de son pi). Installer un modèle
  // d'images, depuis la liste ou un dépôt Hugging Face : immédiat depuis la fenêtre de Harn ;
  // depuis pi (outil install_image_model), une demande que l'utilisateur accepte ou refuse.
  // Supprimer, relancer la veille, écarter une proposition : depuis la fenêtre seulement.
  if (parts[1] === 'images') {
    const body = await new Response(req).json().catch(() => ({}));
    const gb = (value) => `${Number(value).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go`;
    try {
      if (parts[2] === 'generate') {
        const { loraNotes, shell, ...from } = body.agent ? await agentForImages(String(body.agent)) : { who: 'pi', workspace: DIRS.workspace };
        return json(res, 200, await generateImage({ ...from, model: body.model, prompt: body.prompt, negative: body.negative, width: body.width, height: body.height, seed: body.seed, references: body.references }));
      }
      if (parts[2] === 'inspect') return json(res, 200, await inspectImageRepo(body.url));
      // Les LoRA d'un agent (son extension image-gen les lit avant chaque tour).
      if (parts[2] === 'loras' && req.method === 'GET') {
        const from = await agentForImages(String(url.searchParams.get('agent') ?? ''));
        return json(res, 200, { loras: await listLoras(from.workspace, from.loraNotes), folder: loraDirOf(from.workspace), canDownload: from.shell, targets: loraTargets() });
      }
      // Ajouter un dépôt (fichier de poids choisi, sinon celui conseillé) puis l'installer.
      if (parts[2] === 'add') {
        if (fromOurPage(req)) {
          const entry = await addImageModel({ repo: body.repo, file: body.file ?? null });
          background(installImageModel(entry.id));
          return json(res, 202, { id: entry.id, name: entry.name });
        }
        // La taille et la licence annoncées viennent du dépôt, pas de ce que pi en dit.
        const report = await inspectImageRepo(body.repo);
        if (report.problem) return json(res, 400, { error: report.problem });
        const variant = body.file ? report.variants.find((v) => v.file === body.file) : report.variants[0];
        if (!variant) return json(res, 400, { error: `« ${body.file} » n’est pas un fichier de poids reconnu. Conseillés : ${report.variants.map((v) => v.file).join(', ')}` });
        const id = imageIdOf(report.repo, variant.file);
        if (getState().images?.models?.[id]?.installedAt) return json(res, 200, { id, installed: true });
        const approval = requestApproval({
          kind: 'install',
          title: `Installer le modèle d’images ${report.name} · ${variant.quant}`,
          detail: `${variant.familyName}, ${gb(variant.gigabytes)} à télécharger depuis huggingface.co (lecteur de consigne et décodeur compris)${variant.fits ? '' : ', plus que ce que cette machine tient bien'}. Licence : ${report.license ?? 'non précisée'}.`,
          run: () => background(addImageModel({ repo: report.repo, file: variant.file }).then((entry) => installImageModel(entry.id))),
        });
        return json(res, 202, { approval, status: 'pending', id });
      }
      if (parts[2] && parts[3] === 'install' && !fromOurPage(req)) {
        const model = imageModelById(parts[2]);
        if (!model) return json(res, 404, { error: 'Modèle d’images inconnu' });
        if (getState().images?.models?.[model.id]?.installedAt) return json(res, 200, { id: model.id, installed: true });
        const approval = requestApproval({
          kind: 'install',
          title: `Installer le modèle d’images ${model.name}`,
          detail: `${gb(model.gigabytes)} à télécharger depuis huggingface.co. Licence : ${model.license}.`,
          run: () => background(installImageModel(model.id)),
        });
        return json(res, 202, { approval, status: 'pending', id: model.id });
      }
      if (!fromOurPage(req)) return json(res, 403, { error: 'À faire depuis la fenêtre de Harn' });
      if (parts[2] === 'hub' && parts[3] === 'check') { background(checkImageHub()); return json(res, 202, { ok: true }); }
      if (parts[2] === 'hub' && parts[3] === 'dismiss') { dismissImageSuggestion(String(body.repo ?? '')); return json(res, 200, { ok: true }); }
      if (parts[2] && parts[3] === 'install') { background(installImageModel(parts[2], { storage: body.storage ?? null })); return json(res, 202, { ok: true }); }
      if (parts[2] && parts[3] === 'delete') { await deleteImageModel(parts[2]); return json(res, 200, imagesReport()); }
    } catch (error) {
      return json(res, error.status ?? 500, { error: error.message });
    }
    return json(res, 404, { error: 'inconnu' });
  }

  // Les combos (combo.mjs) : plan, start, stop, ici ou sur une machine reliée.
  if (parts[1] === 'combo' && ['plan', 'start', 'stop'].includes(parts[2])) {
    if (!fromOurPage(req)) return json(res, 403, { error: 'À faire depuis la fenêtre de Harn' });
    const body = await new Response(req).json().catch(() => ({}));
    try { return json(res, 200, await comboRequest(parts[2], body)); } catch (error) { return json(res, error.status ?? 500, { error: error.message, ...(error.plan ? { plan: error.plan } : {}) }); }
  }

  // Les emplacements des modèles : ajouter un disque, choisir celui par défaut, déplacer un modèle.
  if (parts[1] === 'storage') {
    if (!fromOurPage(req)) return json(res, 403, { error: 'À faire depuis la fenêtre de Harn' });
    const body = await new Response(req).json().catch(() => ({}));
    try {
      if (parts[2] === 'roots' && parts[3] === 'add') { await addRoot(body.dir); return json(res, 200, await storageReport()); }
      if (parts[2] === 'roots' && parts[3] === 'remove') { await removeRoot(body.dir); return json(res, 200, await storageReport()); }
      if (parts[2] === 'default') { setDefaultRoot(body.dir ?? null); return json(res, 200, await storageReport()); }
      if (parts[2] === 'move') {
        const job = moveUnit(String(body.rel ?? ''), body.root ?? null, { busy: storageBusy });
        job.then((r) => bus.emit('toast', `${storageLabels()[r.rel] ?? r.rel} : déplacé`), (error) => bus.emit('toast', `Déplacement de ${body.rel} : ${error.message}`));
        return json(res, 202, { ok: true });
      }
    } catch (error) {
      return json(res, error.status ?? 500, { error: error.message });
    }
    return json(res, 404, { error: 'inconnu' });
  }

  // La musique : ses modèles, depuis la fenêtre seulement (les morceaux, eux, vont aux applications).
  if (parts[1] === 'music') {
    if (!fromOurPage(req)) return json(res, 403, { error: 'À faire depuis la fenêtre de Harn' });
    const body = await new Response(req).json().catch(() => ({}));
    try {
      if (parts[2] === 'models' && parts[3]) {
        if (parts[4] === 'install') {
          if (!musicReport().canInstall) return json(res, 409, { error: 'La musique demande Linux et une carte Nvidia ou une Radeon' });
          background(installMusicModel(parts[3], { storage: body.storage ?? null })); return json(res, 202, { ok: true });
        }
        if (parts[4] === 'delete') { await deleteMusicModel(parts[3]); return json(res, 200, musicReport()); }
        if (parts[4] === 'select') { selectMusicModel(parts[3]); return json(res, 200, musicReport()); }
        if (parts[4] === 'start') { await startMusic({ model: parts[3] }); return json(res, 200, musicReport()); }
      }
      if (parts[2] === 'stop') { await stopMusic(); return json(res, 200, musicReport()); }
      if (parts[2] === 'inspect') return json(res, 200, await inspectMusicModel(body.url));
      if (parts[2] === 'add') {
        const model = await addMusicModel(body.url);
        if (musicReport().canInstall) background(installMusicModel(model.id, { storage: typeof body.storage === 'string' ? body.storage : null }));
        return json(res, 202, { id: model.id, name: model.name });
      }
    } catch (error) {
      return json(res, error.status ?? 500, { error: error.message });
    }
    return json(res, 404, { error: 'inconnu' });
  }

  // La voix : modèles, voix clonées et choix des agents, depuis la fenêtre seulement.
  if (parts[1] === 'voice') {
    if (!fromOurPage(req)) return json(res, 403, { error: 'À faire depuis la fenêtre de Harn' });
    const body = await new Response(req).json().catch(() => ({}));
    try {
      if (parts[2] === 'inspect') return json(res, 200, await inspectVoiceModel(body.url));
      if (parts[2] === 'add') {
        const model = await addVoiceModel(body.url);
        if (voiceReport().canInstall) background(installVoiceModel(model.id));
        return json(res, 202, { id: model.id, name: model.name });
      }
      if (parts[2] === 'models' && parts[3]) {
        if (parts[4] === 'install') {
          if (!voiceReport().canInstall) return json(res, 409, { error: 'vLLM-Omni ne tourne ici que sur une carte Nvidia ou une Radeon RDNA4 avec Podman : installez ce modèle sur une autre machine Harn reliée à celle-ci, elle le prêtera' });
          background(installVoiceModel(parts[3], { storage: body.storage ?? null })); return json(res, 202, { ok: true });
        }
        if (parts[4] === 'delete') { await deleteVoiceModel(parts[3]); return json(res, 200, voiceReport()); }
        if (parts[4] === 'start') { await startVoice({ model: parts[3] }); return json(res, 200, voiceReport()); }
      }
      if (parts[2] === 'samples' && !parts[3]) return json(res, 200, await addVoiceSample(body));
      if (parts[2] === 'samples' && parts[4] === 'delete') { await deleteVoiceSample(parts[3]); return json(res, 200, voiceReport()); }
      if (parts[2] === 'select') { selectVoice(body); return json(res, 200, voiceReport()); }
      // Arrêter la voix du combo, c'est défaire le combo (le texte reste chargé).
      if (parts[2] === 'stop') { if (comboVoice()) await stopCombo({ unload: false }); await stopVoice(); return json(res, 200, voiceReport()); }
      // Écouter la voix choisie (ou celle donnée) avant de la confier aux agents.
      if (parts[2] === 'preview') {
        const audio = await speak(body.text ?? 'Bonjour, voici ma voix. Je lirai ainsi les réponses de vos agents.', { ...(body.model ? { model: body.model } : {}), ...(body.voice ? { voice: body.voice } : {}), ...(body.language ? { language: body.language } : {}) });
        res.writeHead(200, { 'content-type': 'audio/ogg', 'content-length': audio.length });
        return res.end(audio);
      }
    } catch (error) {
      return json(res, error.status ?? 500, { error: error.message });
    }
    return json(res, 404, { error: 'inconnu' });
  }

  // Agents : créés, réglés et lancés depuis la fenêtre de Harn seulement (un agent ne s'accorde
  // pas lui-même le shell).
  if (parts[1] === 'agents') {
    // La seule demande qu'un agent fait lui-même : la carte, avant d'injecter un message reçu.
    if (parts[2] && parts[3] === 'claim') {
      try { return json(res, 200, await claimCard(parts[2])); } catch (error) { return json(res, error.status ?? 500, { error: error.message }); }
    }
    // La voix, pour un agent dont la case est cochée : /parler la démarre, chaque réponse parlée
    // revient en Ogg/Opus (message vocal Telegram).
    if (parts[2] && parts[3] === 'voice' && req.method === 'POST') {
      try {
        await agentForVoice(parts[2]);
        if (parts[4] === 'start') { await startVoice(); return json(res, 200, voiceReport()); }
        if (parts[4] === 'speak') {
          const body = await new Response(req).json().catch(() => ({}));
          const audio = await speak(body.text, body.voice ? { voice: body.voice } : {});
          res.writeHead(200, { 'content-type': 'audio/ogg', 'content-length': audio.length });
          return res.end(audio);
        }
      } catch (error) {
        return json(res, error.status ?? 500, { error: error.message });
      }
      return json(res, 404, { error: 'inconnu' });
    }
    if (!fromOurPage(req)) return json(res, 403, { error: 'À faire depuis la fenêtre de Harn' });
    const body = await new Response(req).json().catch(() => ({}));
    try {
      if (!parts[2]) return json(res, 200, await createAgent(body));
      // « _overview » : jamais l'identifiant d'un agent (lettres, chiffres et tirets seulement).
      if (parts[2] === '_overview') return json(res, 200, await openOverview());
      if (!parts[3]) return json(res, 200, await updateAgent(parts[2], body));
      if (parts[3] === 'launch') return json(res, 200, await launchAgent(parts[2]));
      if (parts[3] === 'stop') return json(res, 200, await stopAgent(parts[2]));
      if (parts[3] === 'delete') return json(res, 200, await deleteAgent(parts[2]));
      if (parts[3] === 'loras' && parts[4] && parts[5] === 'delete') return json(res, 200, await deleteAgentLora(parts[2], decodeURIComponent(parts[4])));
    } catch (error) {
      return json(res, error.status ?? 500, { error: error.message });
    }
    return json(res, 404, { error: 'inconnu' });
  }

  // Mise à jour de Harn : seulement depuis sa fenêtre (elle remplace le code puis relance).
  if (parts[1] === 'update') {
    if (!fromOurPage(req)) return json(res, 403, { error: 'À faire depuis la fenêtre de Harn' });
    if (parts[2] === 'check') return json(res, 200, await checkForUpdate());
    if (parts[2] === 'apply') {
      try { await applyUpdate(activity()); return json(res, 200, { ok: true }); } catch (error) { return json(res, 409, { error: error.message }); }
    }
  }
  // Veille des moteurs : relancer la vérification, passer un moteur à la version relevée (code tiers :
  // seulement depuis la fenêtre, sur un clic de l'utilisateur).
  if (parts[1] === 'engines' && parts[2] === 'watch') {
    if (!fromOurPage(req)) return json(res, 403, { error: 'À faire depuis la fenêtre de Harn' });
    if (parts[3] === 'check') { background(checkEngines()); background(checkSupport()); return json(res, 202, { ok: true }); }
    if (parts[3] === 'apply') {
      const body = await new Response(req).json().catch(() => ({}));
      if (getState().engineWatch?.applying) return json(res, 409, { error: 'Une mise à jour de moteur est déjà en cours' });
      background(applyEngineUpdate(String(body.id ?? '')));
      return json(res, 202, { ok: true });
    }
  }
  // Veille Hugging Face : relancer la recherche, écarter une proposition.
  if (parts[1] === 'watch') {
    if (!fromOurPage(req)) return json(res, 403, { error: 'À faire depuis la fenêtre de Harn' });
    if (parts[2] === 'check') { background(checkHub()); return json(res, 202, { ok: true }); }
    if (parts[2] === 'dismiss') {
      const body = await new Response(req).json().catch(() => ({}));
      dismissHub(String(body.repo ?? ''));
      return json(res, 200, { ok: true });
    }
  }
  // Chercher un moteur pour une architecture inconnue : la compilation d'une PR passe par une
  // demande d'accord, affichée dans la fenêtre.
  if (url.pathname === '/api/engines/find') {
    if (!fromOurPage(req)) return json(res, 403, { error: 'À faire depuis la fenêtre de Harn' });
    const body = await new Response(req).json().catch(() => ({}));
    return json(res, 200, await proposeEngine({ modelId: body.modelId ?? null, arch: body.arch ?? null, name: body.name ?? null, repo: typeof body.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(body.repo) ? body.repo : null }));
  }
  // Ce que l'utilisateur fait surtout (code, texte) : pèse la moyenne des prochains bancs.
  if (url.pathname === '/api/prefs') {
    const body = await new Response(req).json().catch(() => ({}));
    if (body.usage && !['code', 'balanced', 'prose'].includes(body.usage)) return json(res, 400, { error: 'usage : code, balanced ou prose' });
    update((s) => { s.prefs = { ...s.prefs, ...(body.usage ? { usage: body.usage } : {}) }; });
    return json(res, 200, { prefs: getState().prefs });
  }
  // Niveau de réflexion d'un modèle, imposé à tous les clients (effort.mjs) ; null : retour au niveau préconisé.
  if (url.pathname === '/api/effort') {
    const body = await new Response(req).json().catch(() => ({}));
    const model = modelById(body.modelId);
    if (!model) return json(res, 404, { error: 'Modèle inconnu' });
    if (body.level != null && !effortChoices(model).includes(body.level)) return json(res, 400, { error: `Niveaux de ce modèle : ${effortChoices(model).join(', ') || 'aucun, il ne réfléchit pas'}` });
    update((s) => {
      const effort = { ...s.prefs?.effort };
      if (body.level == null || body.level === defaultEffort(model)) delete effort[model.id]; else effort[model.id] = body.level;
      s.prefs = { ...s.prefs, effort };
    });
    return json(res, 200, { prefs: getState().prefs, value: effortOf(model) });
  }
  if (url.pathname === '/api/setup/start') { background(runFirstSetup()); return json(res, 202, { ok: true }); }
  if (url.pathname === '/api/hardware/refresh') return json(res, 200, await refreshHardware());
  // Nouvelle carte : les bancs des modèles installés, l'un après l'autre (la carte n'en prend qu'un).
  if (url.pathname === '/api/bench/all') {
    const { toMeasure } = benchTodo(getState());
    background((async () => {
      for (const id of toMeasure) await benchWithProgress(id).catch(() => {});
      if (toMeasure.length) await runAnalysis().catch(() => {});
    })());
    return json(res, 202, { count: toMeasure.length });
  }
  if (parts[1] === 'checks' && parts[2] && parts[3] === 'apply') {
    try {
      const message = await applyCheck(parts[2]);
      await refreshHardware();
      return json(res, 200, { message });
    } catch (error) {
      return json(res, 500, { error: error.message });
    }
  }
  // La fiche d'un modèle en texte, avec celle de son modèle de base et les dépôts GitHub cités :
  // pi y lit ce que le GGUF ne dit pas (moteur requis, limite de contexte, réglages, mises en garde).
  if (url.pathname === '/api/hf/card') {
    const body = await new Response(req).json().catch(() => ({}));
    try { return json(res, 200, await readModelCard(parseRepo(body.url ?? ''))); } catch (error) { return json(res, 400, { error: error.message }); }
  }
  if (url.pathname === '/api/hf/inspect') {
    const body = await new Response(req).json().catch(() => ({}));
    try { return json(res, 200, await inspectForMachine(body.url)); } catch (error) { return json(res, 400, { error: error.message }); }
  }
  // Un LoRA de texte sur un modèle installé. Depuis notre page : lancement immédiat ; d'ailleurs
  // (pi, un script local) : une demande que l'utilisateur accepte ou refuse dans la fenêtre.
  if (url.pathname === '/api/custom/lora/inspect') {
    const body = await new Response(req).json().catch(() => ({}));
    try { const { base, ...report } = await inspectLoraFor(body.base, body.url ?? ''); return json(res, 200, { base: base.id, ...report }); } catch (error) { return json(res, error.status ?? 400, { error: error.message }); }
  }
  if (url.pathname === '/api/custom/lora') {
    const body = await new Response(req).json().catch(() => ({}));
    const options = { base: body.base, url: body.url, sampling: body.sampling ?? null, reasoning: typeof body.reasoning === 'boolean' ? body.reasoning : null,
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : null,
      card: body.card && typeof body.card === 'object' ? body.card : null,
      // Le disque choisi dans la fenêtre ; une demande de pi va sur celui par défaut.
      storage: fromOurPage(req) && typeof body.storage === 'string' ? body.storage : null };
    if (fromOurPage(req)) {
      try { installLora(options); return json(res, 202, customJobState()); } catch (error) { return json(res, 409, { error: error.message }); }
    }
    let report;
    try { report = await inspectLoraFor(options.base, options.url ?? ''); } catch (error) { return json(res, error.status ?? 400, { error: error.message }); }
    const approval = requestApproval({
      kind: 'install',
      title: `Ajouter le LoRA ${report.repo} sur ${displayName(report.base)}`,
      detail: `Un profil à part : les fichiers de ${displayName(report.base)} repris sans copie, ${report.lora.name} (${(report.lora.bytes / 1e6).toFixed(0)} Mo) à télécharger depuis huggingface.co, puis réglage, banc et test d’intelligence.${options.reasoning === false ? ' Réflexion coupée (adaptateur entraîné sans).' : ''}`,
      run: () => installLora(options),
    });
    return json(res, 202, { approval, status: 'pending' });
  }
  if (url.pathname === '/api/custom/install') {
    // Depuis notre page : lancement immédiat. Depuis pi (outil MCP) : une demande que
    // l'utilisateur accepte ou refuse dans la fenêtre. L'avancement se lit sur /api/custom/job.
    const body = await new Response(req).json().catch(() => ({}));
    const options = { url: body.url, quant: body.quant, mmproj: body.mmproj ?? null, sampling: body.sampling ?? null,
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : null,
      card: body.card && typeof body.card === 'object' ? body.card : null };
    if (fromOurPage(req)) {
      try { installCustom(options); return json(res, 202, customJobState()); } catch (error) { return json(res, 409, { error: error.message }); }
    }
    // La taille annoncée vient du dépôt, pas de ce que pi en dit.
    let report;
    try { report = await inspectRepo(options.url); } catch (error) { return json(res, 400, { error: error.message }); }
    const chosen = report.quants.find((q) => q.quant.toUpperCase() === String(options.quant).toUpperCase());
    if (!chosen) return json(res, 400, { error: `Quantification « ${options.quant} » absente. Disponibles : ${report.quants.map((q) => q.quant).join(', ')}` });
    const projector = options.mmproj ? report.mmproj.find((m) => m.name === options.mmproj) : null;
    // Un fichier déjà installé sous un autre nom (table n-gram de Qwen4) est repris, pas téléchargé.
    const shas = installedShas();
    const bytes = chosen.files.filter((file) => !shas.has(file.sha256)).reduce((sum, file) => sum + file.bytes, 0) + (projector?.bytes ?? 0);
    const onDisk = chosen.files.every((file) => report.local[file.name]);
    const source = onDisk ? `Fichier déjà sur cette machine (${report.local[chosen.files[0].name]}) : rien à télécharger` : `${(bytes / 1e9).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go à télécharger depuis huggingface.co${projector ? ' (vision comprise)' : ''}`;
    const approval = requestApproval({
      kind: 'install',
      title: `Installer ${report.repo} · ${chosen.quant}`,
      detail: `${source}, puis réglage, banc et test d’intelligence. Licence : ${report.license ?? 'non précisée'}.`,
      run: () => installCustom(options),
    });
    return json(res, 202, { approval, status: 'pending' });
  }
  if (url.pathname === '/api/pi/system/open') {
    await ensureAppendSystem();
    return json(res, 200, { editor: await openInEditor(APPEND_SYSTEM) });
  }
  if (url.pathname === '/api/ketch/test') {
    try { return json(res, 200, await ketchSearch('modèles de langage locaux llama.cpp')); } catch (error) { return json(res, 500, { error: error.message.split('\n')[0] }); }
  }
  if (url.pathname === '/api/machine-doc/analyse') { background(runAnalysis()); return json(res, 202, { ok: true }); }
  if (url.pathname === '/api/machine-doc/open') {
    // Le carnet s'ouvre dans l'éditeur Markdown par défaut de l'utilisateur.
    const file = (await writeMachineFacts()) ?? machineDocPath(getState().hardware);
    spawn('cmd.exe', ['/c', 'start', '""', file], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return json(res, 200, { file });
  }
  // Décharger un seul modèle : les autres restent chargés.
  if (parts[1] === 'models' && parts[2] && parts[3] === 'unload') {
    // Un modèle du combo qu'on décharge défait le combo : l'autre reste, sans réserve.
    if (comboMember(parts[2])) await stopCombo({ unload: false });
    await stopEngine(parts[2]);
    return json(res, 200, { ok: true });
  }
  if (url.pathname === '/api/engine/stop') {
    // Libérer la carte : le moteur s'arrête et Harn s'en souvient (pas de rechargement au
    // prochain démarrage). Une requête d'une application le rechargera quand même. Le combo
    // part avec.
    await stopCombo();
    await stopEngine();
    update((s) => { if (s.active) s.active.unloadedByUser = true; });
    return json(res, 200, { ok: true });
  }
  if (url.pathname === '/api/pi/launch') {
    const body = await new Response(req).json().catch(() => ({}));
    try { return json(res, 200, await launchPi(body.model ?? null, body.prompt ?? null)); } catch (error) { return json(res, 500, { error: error.message }); }
  }
  if (parts[1] === 'models' && parts[2] && modelById(parts[2])) {
    const id = parts[2];
    if (parts[3] === 'install') {
      const body = await new Response(req).json().catch(() => ({}));
      background(installAndTune(id, () => {}, { storage: typeof body.storage === 'string' ? body.storage : null }));
      return json(res, 202, { ok: true });
    }
    if (parts[3] === 'activate') {
      // Refus immédiat (banc d'un autre modèle en cours) : l'interface l'affiche au lieu de rien.
      const blocked = activationBlocker(id);
      if (blocked) return json(res, 409, { error: blocked });
      background(activate(id));
      return json(res, 202, { ok: true });
    }
    if (parts[3] === 'favorite' && req.method === 'POST') {
      // Le cœur : modèle par défaut (chargé au démarrage, proposé à pi). Un second clic le retire.
      if (!getState().models[id]?.installedAt) return json(res, 409, { error: 'Seul un modèle installé peut être le modèle par défaut' });
      update((s) => { s.favorite = s.favorite === id ? null : id; });
      if (getState().pi.installed) background(configurePi());
      return json(res, 200, { favorite: getState().favorite });
    }
    if (parts[3] === 'delete' && req.method === 'POST') {
      try { return json(res, 200, await deleteModel(id)); } catch (error) { return json(res, 409, { error: error.message }); }
    }
    // Une nouvelle mesure appelle une nouvelle analyse de l'IA locale.
    if (parts[3] === 'log' && req.method === 'POST') { return json(res, 200, { editor: await openInEditor(installLogPath(id)) }); }
    if (parts[3] === 'retry') {
      const body = await new Response(req).json().catch(() => ({}));
      const run = () => background(installAndTune(id, () => {}, { ggufDir: body.gguf_dir ?? null }));
      if (fromOurPage(req)) { run(); return json(res, 202, { ok: true }); }
      const model = modelById(id);
      const approval = requestApproval({
        kind: 'retry',
        title: `Relancer l’installation de ${displayName(model)}`,
        detail: body.gguf_dir ? `Avec les fichiers déjà présents dans ${body.gguf_dir}.` : `Jusqu’à ${(totalBytes(model) / 1e9).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go à télécharger, puis réglage et banc.`,
        run,
      });
      return json(res, 202, { approval, status: 'pending' });
    }
    if (parts[3] === 'ask-pi') {
      // pi dépanne avec le meilleur modèle installé qui sait manier des outils ; jamais avec le modèle en cause.
      const helper = pickHelper(id);
      if (!helper) return json(res, 409, { error: 'Aucun modèle installé n’a prouvé qu’il sait manier des outils : pi ne peut pas dépanner de façon fiable ici.' });
      await activate(helper);
      const failed = modelById(id);
      const launched = await launchPi(helper, `L’installation de « ${displayName(failed)} » (identifiant ${id}) a échoué. Utilise le skill depanner-une-installation pour comprendre pourquoi et la relancer si c’est possible.`);
      return json(res, 200, { ...launched, helper });
    }
    if (parts[3] === 'iq') { background(runIq(id, { final: parts[4] === 'finale' }).then(() => runAnalysis())); return json(res, 202, { ok: true }); }
    if (parts[3] === 'bench') { background(benchWithProgress(id).then(() => runAnalysis())); return json(res, 202, { ok: true }); }
  }
  // Un identifiant que le catalogue ne connaît pas : le dire, pi lit cette réponse.
  if (parts[1] === 'models' && parts[2]) return json(res, 404, { error: `Modèle « ${parts[2]} » absent du catalogue de Harn : un nouveau modèle s’ajoute avec install_model et l’adresse de son dépôt Hugging Face, même si son fichier est déjà sur cette machine. harn_status liste les identifiants connus.` });
  return json(res, 404, { error: 'inconnu' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, ORIGIN);
  if (!localHost(req)) return json(res, 403, { error: 'Harn ne répond qu’aux adresses de cette machine (127.0.0.1, localhost)' });
  try {
    if (url.pathname.startsWith('/v1/') || url.pathname.startsWith('/k/')) return await handleV1(req, res, url);
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    return await serveStatic(res, url.pathname);
  } catch (error) {
    if (!res.headersSent) json(res, 500, { error: error.message });
    else res.end();
  }
});

function openWindow() {
  if (process.argv.includes('--no-open')) return;
  // Une fenêtre d'application (sans barre d'adresse) quand Edge ou Chrome est là.
  if (process.platform === 'win32') {
    spawn('cmd.exe', ['/c', 'start', '""', 'msedge', `--app=${ORIGIN}`, '--window-size=1360,900'], { detached: true, stdio: 'ignore', windowsHide: true })
      .on('exit', (code) => { if (code) spawn('cmd.exe', ['/c', 'start', '""', ORIGIN], { detached: true, stdio: 'ignore' }); })
      .unref();
  } else {
    spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [ORIGIN], { detached: true, stdio: 'ignore' }).unref();
  }
}

// ── Les emplacements des modèles (storage.mjs) ──
// Le nom lisible de chaque unité, et ce qui empêche de la déplacer (elle sert ou s'installe).
function storageLabels() {
  const labels = {};
  for (const id of Object.keys(getState().models ?? {})) { const m = modelById(id); if (m) labels[id] = displayName(m); }
  for (const id of Object.keys(getState().images?.models ?? {})) labels[`image/${id}`] = `Images · ${imageModelById(id)?.name ?? id}`;
  for (const id of Object.keys(getState().voice?.models ?? {})) labels[`voice/${id}`] = `Voix · ${voiceModelById(id)?.name ?? id}`;
  return labels;
}
function storageBusy(rel) {
  const state = getState();
  const [kind, id] = rel.includes('/') ? rel.split('/') : ['text', rel];
  if (kind === 'image') return state.images?.models?.[id]?.installing || state.images?.job?.model === id ? 'Ce modèle d’images s’installe ou travaille : attendez la fin' : null;
  if (kind === 'voice') return voiceActivity().running === id || state.voice?.models?.[id]?.installing ? 'Cette voix tourne ou s’installe : arrêtez-la d’abord' : null;
  if (rel === 'music') return state.music?.running || Object.values(state.music?.models ?? {}).some((m) => m.installing) ? 'La musique tourne ou s’installe : arrêtez-la d’abord' : null;
  const loaded = (engineId) => ['ready', 'loading'].includes(state.engines?.[engineId]?.status);
  if (rel === 'strata-data') return Object.keys(state.engines ?? {}).some((engineId) => modelById(engineId)?.engine === 'strata' && loaded(engineId)) ? 'Un modèle Strata est chargé : déchargez-le d’abord' : null;
  const entry = state.models?.[rel] ?? {};
  if (entry.installing || entry.tuning || entry.phase || busyWith() === rel) return 'Ce modèle s’installe ou passe son banc : attendez la fin';
  if (loaded(rel) || state.active?.modelId === rel && ['ready', 'loading'].includes(state.active?.status)) return 'Ce modèle est chargé : déchargez-le d’abord';
  return null;
}
async function storageReport() {
  return { roots: await storageRoots(), units: await listUnits(storageLabels()) };
}

async function main() {
  await loadState();
  await loadCustomModels();
  await loadImageModels();
  // Moteurs ajoutés dont plus aucun modèle n'a besoin (modèle supprimé avant ce nettoyage).
  await dropUnusedEngines().catch(() => {});
  // La bulle des moteurs non relus : vérifiée une fois, lue ensuite sans attendre.
  await sandboxAvailable();
  await loadRecent();
  await loadKeys();
  await internalKey();
  setActivator(activate, busyWith, gpuFree);
  setVoice({ speak, start: startVoice, offer: voiceOffer, stream: openStream });
  setMusic({ generate: generateMusic });
  setCombos(comboRequest, { list: comboPresets, resolve: resolveCombo });
  // Les images des clients OpenAI (/v1/images/generations) : faites dans un dossier à part, renvoyées
  // en base64, puis effacées (le client les garde, Harn ne les accumule pas).
  setImages({
    generate: async (options) => {
      const made = await generateImage({ ...options, workspace: path.join(DIRS.workspace, '.api-images'), who: 'api' });
      try {
        return { ...made, b64: (await readFile(made.file)).toString('base64') };
      } finally {
        await rm(made.file, { force: true });
      }
    },
  });

  // La parole en flux (WebSocket /v1/audio/speech/stream), pour un client de cette machine.
  server.on('upgrade', (req, socket, head) => { handleV1Upgrade(req, socket, head).catch(() => socket.destroy()); });
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      // Déjà lancé : on ouvre simplement la fenêtre de l'instance existante.
      console.log(`Harn tourne déjà sur ${ORIGIN}`);
      openWindow();
      process.exit(0);
    }
    throw error;
  });
  server.listen(PORTS.app, '127.0.0.1', async () => {
    console.log(`Harn · interface ${ORIGIN} · API OpenAI ${ORIGIN}/v1`);
    openWindow();
    await reapOrphans();
    await reapVoiceContainer();
    resetVoiceState();
    resetMusicState();
    resetComboState();
    watchForUpdates();
    watchHub();
    watchEngines();
    watchSupport();
    watchImageHub();
    watchIdle();
    const state = getState();
    // Le réseau local se rouvre au démarrage s'il l'était, et seulement si une clé le garde.
    startPeers().catch((error) => console.error(`[harn] autres machines : ${error.message}`));
    // Plusieurs modèles ou plusieurs demandes sur la carte : la fenêtre le dit (placement.mjs).
    live.on('live', updateSharing);
    if (state.lan) {
      setLan(true).then(() => console.log(`Harn · API réseau local sur le port ${PORTS.lan}`))
        .catch((error) => { console.error(`[harn] réseau local non rouvert : ${error.message}`); update((s) => { s.lan = false; }); });
    }
    if (process.argv.includes('--no-setup')) {
      background(refreshHardware());
    } else if (!state.hardware || state.setup.phase !== 'done') {
      background(runFirstSetup());
    } else {
      background(refreshHardware());
      if (state.pi.installed && !state.ketch) background(installKetch().then(() => configurePi()));
      else if (state.pi.installed) background(configurePi());
      // L'inférence est servie dès l'ouverture : le dernier modèle actif est rechargé.
      // Le modèle par défaut (cœur) s'il y en a un, sinon le dernier chargé.
      const last = (state.models[state.favorite]?.installedAt ? state.favorite : null) ?? state.active?.modelId ?? Object.keys(state.models).find((id) => state.models[id].installedAt);
      if (last && state.models[last]?.installedAt && !state.active?.unloadedByUser) background(activate(last));
      background(startAgents());
      // Fichiers de models/ qu'aucun modèle ne réclame : proposés à la suppression, jamais supprimés sans clic.
      background(proposeCleanup());
    }
  });
}

// Un arrêt qui se bloquerait (moteur, relais, disque) laisserait un Harn à moitié éteint : réseau
// local fermé, plus de moteur, et une relance qui attend pour rien. Au bout d'une minute, on sort.
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  setTimeout(() => { console.error('[harn] arrêt bloqué depuis 60 s : sortie forcée'); process.exit(1); }, 60_000).unref();
  await stopLan().catch(() => {});
  await flushKeys().catch(() => {});
  await stopEngine().catch(() => {});
  // La voix est détachée : sans cela, son conteneur (Radeon) survivrait à Harn.
  await stopVoice().catch(() => {});
  await stopMusic({ restore: false }).catch(() => {});
  await save().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main();
