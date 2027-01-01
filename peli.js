// Elämäni biisit – verkkopeli. Tila on Firebase Realtime Databasessa polussa games/<KOODI>.
//
// games/<KOODI>
//   meta:    { host, max, mode, per, good, created, phase, order[], cur, rev }   phase: lobby → play → review → score → end
//            mode: hh (1 hyvä + 1 huono) | multi (per biisiä, joista good hyviä) | story (per biisiä + vihje, arvataan vain kuka)
//   joined:  liittyneiden määrä (säännöt estävät liittymisen, kun max täynnä)
//   players: { <uid>: { name, joined, ready?, locked? } }
//   songs:   { <uid>_<1..per>: { a, t, good?, hint?, owner } }
//   guesses: { <uid>: { <songId>: { p?, g?, d? } } }   p = arvattu pelaaja, g = peukku, d = "valmis"
import { firebaseConfig } from './firebase-config.js';

const SDK = 'https://www.gstatic.com/firebasejs/13.5.1/';
const $ = id => document.getElementById(id);
const Q = new URLSearchParams(location.search);
const DEMO = Q.has('demo');          // ?demo = selaimen sisäinen testitila ilman Firebasea
const TEST = DEMO || Q.has('testi'); // ?testi = oikea Firebase, mutta jokainen välilehti on eri pelaaja
const store = TEST ? sessionStorage : localStorage;
const CODE_KEY = 'biisilista.game';
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // ei sekoittuvia merkkejä (0/O, 1/I/L)
const MIN = 2, MAX = 20;
const COLORS = ['#d9534f', '#2b7bb9', '#3a9d5d', '#c77c02', '#8e44ad', '#138d8d', '#d35400', '#5b6b7a', '#b03a6f', '#4f7d1f'];

// ---------- apurit ----------
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(9).filter(x => x != null && x !== false));
  return e;
}
const clean = t => t.trim().replace(/\s+/g, ' ');
const thumb = g => g === true ? '👍' : g === false ? '👎' : '?';
const nextThumb = g => g == null ? true : !g; // ? → 👍 → 👎 → 👍 …
function rnd(n) { const a = new Uint32Array(1), lim = Math.floor(2 ** 32 / n) * n; do crypto.getRandomValues(a); while (a[0] >= lim); return a[0] % n; }
const newCode = () => Array.from({ length: 6 }, () => ALPHA[rnd(ALPHA.length)]).join('');
const extractCode = t => { const m = t.match(/koodi[=\s:]*([A-Za-z0-9]{6})/i); return (m ? m[1] : t.replace(/[^A-Za-z0-9]/g, '')).toUpperCase().slice(0, 6); };

let msgT;
function say(t, err) {
  const m = $('msg'); clearTimeout(msgT);
  m.textContent = t || ''; m.className = t ? 'show' + (err ? ' err' : '') : '';
  if (t) msgT = setTimeout(() => { m.className = ''; }, 3000);
}

// ---------- dialogit ja valintalista ----------
function layer(node, sheetMode, onOutside) {
  const b = h('div', { class: 'backdrop' + (sheetMode ? ' sheetMode' : '') }, node);
  b.addEventListener('click', e => { if (e.target === b) onOutside(); });
  $('layer').append(b);
  return b;
}
function ask({ title, text, extra, ok = 'Kyllä', cancel = 'Peruuta', danger }) {
  return new Promise(res => {
    const esc = e => { if (e.key === 'Escape') done(false); };
    const done = v => { b.remove(); removeEventListener('keydown', esc); res(v); };
    const okB = h('button', { class: danger ? 'danger' : 'main', onclick: () => done(true) }, ok);
    const b = layer(h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('h3', {}, title), text ? h('p', {}, text) : null, extra || null,
      h('div', { class: 'row' }, h('button', { onclick: () => done(false) }, cancel), okB)), false, () => done(false));
    addEventListener('keydown', esc);
    okB.focus();
  });
}
function pickPlayer(d, current) {
  return new Promise(res => {
    const done = v => { b.remove(); res(v); };
    const b = layer(h('div', { class: 'sheet', role: 'dialog', 'aria-label': 'Kenen biisi' },
      h('h3', {}, 'Kenen biisi?'),
      h('div', { class: 'chips' }, d.others.map(u => h('button', { class: 'chip' + (u === current ? ' sel' : ''), onclick: () => done(u) }, d.name(u)))),
      h('button', { class: 'ghost', onclick: () => done(undefined) }, 'Peruuta')), true, () => done(undefined));
  });
}

// ---------- tietokantayhteys ----------
let api = null;
async function connect() {
  if (api) return api;
  if (DEMO) return (api = demoApi());
  if (!firebaseConfig.apiKey) throw new Error('NOCONFIG');
  const [{ initializeApp }, A, D] = await Promise.all(
    ['app', 'auth', 'database'].map(m => import(`${SDK}firebase-${m}.js`)));
  const app = initializeApp(firebaseConfig);
  const auth = TEST ? A.initializeAuth(app, { persistence: A.inMemoryPersistence }) : A.getAuth(app);
  await auth.authStateReady();
  if (!auth.currentUser) await A.signInAnonymously(auth); // nimetön kirjautuminen: laite = pelaaja
  const db = D.getDatabase(app), r = p => D.ref(db, p);
  return (api = {
    uid: auth.currentUser.uid,
    get: async p => (await D.get(r(p))).val(),
    set: (p, v) => D.set(r(p), v),
    update: (p, o) => D.update(r(p), o),
    on: (p, cb, err) => D.onValue(r(p), s => cb(s.val()), err),
  });
}
// Testitila: "tietokanta" on selaimen localStoragessa, välilehdet näkevät toistensa muutokset.
function demoApi() {
  const K = 'biisilista.demo.db';
  const load = () => JSON.parse(localStorage.getItem(K) || '{}');
  const at = (o, p) => p.split('/').reduce((x, k) => x == null ? undefined : x[k], o);
  const put = (o, p, v) => { const ks = p.split('/'); let x = o; for (const k of ks.slice(0, -1)) x = x[k] ??= {}; if (v == null) delete x[ks.at(-1)]; else x[ks.at(-1)] = structuredClone(v); };
  const subs = [], fire = () => { const d = load(); subs.forEach(([p, cb]) => cb(at(d, p) ?? null)); };
  addEventListener('storage', e => { if (e.key === K) fire(); });
  const save = d => { localStorage.setItem(K, JSON.stringify(d)); setTimeout(fire); };
  let uid = sessionStorage.getItem('demoUid');
  if (!uid) { uid = 'u' + Math.random().toString(36).slice(2, 10); sessionStorage.setItem('demoUid', uid); }
  const wait = () => new Promise(r => setTimeout(r, 250)); // jäljittelee verkon viivettä
  return {
    uid,
    get: async p => { await wait(); return at(load(), p) ?? null; },
    set: async (p, v) => { const d = load(); put(d, p, v); save(d); },
    update: async (p, o) => { const d = load(); for (const [k, v] of Object.entries(o)) put(d, `${p}/${k}`, v); save(d); },
    on: (p, cb) => { subs.push([p, cb]); setTimeout(() => cb(at(load(), p) ?? null)); return () => { subs.length = 0; }; },
  };
}
function fail(e) {
  console.error(e);
  if (e.message === 'NOCONFIG') say('Verkkopeliä ei ole kytketty Firebaseen.', true);
  else if (/permission/i.test(e.code || e.message)) say('Palvelin ei sallinut toimintoa.', true);
  else say('Yhteysvirhe. Tarkista verkko ja yritä uudelleen.', true);
}
let busy = false;
async function guard(btn, fn, label) {
  if (busy) return; busy = true;
  const old = btn ? [...btn.childNodes] : null;
  if (btn) { btn.classList.add('busy'); if (label) btn.replaceChildren(h('span', { class: 'spin' }), label); }
  try { await fn(); } catch (e) { fail(e); }
  finally { busy = false; if (btn && btn.isConnected) { btn.classList.remove('busy'); if (label) btn.replaceChildren(...old); } }
}

// ---------- kutsu ----------
const inviteLink = c => `${location.origin}${location.pathname}?koodi=${c}`;
async function copyText(t, done) {
  try { await navigator.clipboard.writeText(t); say(done); }
  catch { say('Kopiointi ei onnistunut', true); }
}
const copyCode = c => copyText(c, 'Koodi kopioitu');
const copyLink = c => copyText(inviteLink(c), 'Linkki kopioitu');
const codeTools = c => h('div', { class: 'row' },
  h('button', { class: 'ghost', onclick: () => copyCode(c) }, 'Kopioi koodi'),
  h('button', { class: 'ghost', onclick: () => copyLink(c) }, 'Kopioi linkki'));

// ---------- näkymät ----------
const VIEWS = ['vHome', 'vGuide', 'vModes', 'vCreate', 'vJoin', 'vGame'];
['gesturestart', 'dblclick'].forEach(ev => document.addEventListener(ev, e => e.preventDefault(), { passive: false }));
function show(v) { VIEWS.forEach(x => { $(x).hidden = x !== v; }); document.documentElement.classList.toggle('fit', v === 'vGuide'); scrollTo(0, 0); }
document.querySelectorAll('[data-home]').forEach(b => b.onclick = () => show('vHome'));
$('goCreate').onclick = () => show('vModes');
$('createBack').onclick = () => show('vModes');
$('goJoin').onclick = () => { show('vJoin'); $('joinForm').elements.code.focus(); };

// ---------- pelimuodot ----------
const MODES = {
  hh: { name: 'Hyvät ja huonot', info: 'Jokainen valitsee yhden hyvän ja yhden huonon biisin. Arvaa kenen biisi ja oliko se hyvä vai huono.' },
  multi: { name: 'Monivalinta', info: 'Kuten Hyvät ja huonot, mutta biisejä on enemmän eikä kukaan tiedä, mitkä muiden biiseistä ovat hyviä.' },
  story: { name: 'Tarinapeli', info: 'Jokainen valitsee biisejä ja kirjoittaa niille lyhyen vihjeen. Arvataan vain, kenen biisi on.' },
};
const modeOf = m => m.mode || 'hh';
const nHyva = n => `${n} ${n === 1 ? 'hyvä' : 'hyvää'}`, nHuono = n => `${n} ${n === 1 ? 'huono' : 'huonoa'}`;
const perOf = m => m.per || 2;
const isFree = m => modeOf(m) === 'multi' && !!m.free;
const goodOf = m => modeOf(m) === 'story' ? 0 : m.good ?? 1;
const isStory = m => modeOf(m) === 'story';
const modeLine = m => {
  const md = modeOf(m), per = perOf(m), good = goodOf(m);
  if (md === 'multi') return `${MODES.multi.name} · ${per} ${per === 1 ? 'biisi' : 'biisiä'}, ${m.free ? 'vapaa valinta' : nHyva(good)}`;
  if (md === 'story') return `${MODES.story.name} · ${per} ${per === 1 ? 'biisi' : 'biisiä'}`;
  return MODES.hh.name;
};
const opt = { players: 4, mode: 'hh', per: { multi: 3, story: 2 }, good: 1, free: false };
const LIM = {
  players: () => [MIN, MAX],
  per: () => [1, 5],
  good: () => [0, opt.per.multi],
};
const optVal = k => k === 'per' ? opt.per[opt.mode] : opt[k];
function setOpt(k, v) {
  const [lo, hi] = LIM[k](); v = Math.max(lo, Math.min(hi, v));
  if (k === 'per') opt.per[opt.mode] = v; else opt[k] = v;
  if (opt.good > opt.per.multi) opt.good = opt.per.multi;
  drawOpts();
}
document.querySelectorAll('.step').forEach(el => {
  const k = el.dataset.k;
  el.append(
    h('button', { type: 'button', 'aria-label': 'Vähemmän', onclick: () => setOpt(k, optVal(k) - 1) }, '−'),
    h('output', { 'aria-live': 'polite' }),
    h('button', { type: 'button', 'aria-label': 'Enemmän', onclick: () => setOpt(k, optVal(k) + 1) }, '+'));
});
// Pelimuodon kortti → tiivis ohje popupissa → asetussivu
const MODE_HELP = {
  hh: ['Jokainen valitsee kaksi biisiä: yhden hyvän ja yhden huonon.', 'Biisit soivat sekaisin.', 'Arvaa, kenen biisi on ja onko se hyvä vai huono.'],
  multi: ['Jokainen valitsee 1–5 biisiä.', 'Pelimaestro päättää, montako niistä on hyviä, tai jokainen valitsee vapaasti.', 'Arvaa, kenen biisi on ja onko se hyvä vai huono.'],
  story: ['Jokainen valitsee 1–5 biisiä ja kirjoittaa kullekin lyhyen vihjeen.', 'Vihje näkyy, kun biisi soi.', 'Arvaa vain, kenen biisi on.'],
};
const MODE_PTS = { hh: 'Henkilö + peukku 5 p · henkilö 3 p · peukku 1 p', multi: 'Henkilö + peukku 5 p · henkilö 3 p · peukku 1 p', story: 'Oikea henkilö 1 p' };
document.querySelectorAll('.modeCard').forEach(b => b.onclick = async () => {
  const md = b.dataset.mode;
  const ok = await ask({ title: MODES[md].name, ok: 'Aloita peli', cancel: 'Sulje',
    extra: h('div', { class: 'modeHelp' }, h('div', { class: 'ico', 'aria-hidden': 'true' }, b.querySelector('.ico').textContent),
      MODE_HELP[md].map(l => h('p', {}, l)), h('div', { class: 'pts' }, MODE_PTS[md])) });
  if (!ok) return;
  opt.mode = md; $('createTitle').textContent = MODES[md].name; drawOpts(); show('vCreate');
});
document.querySelectorAll('#freeSeg button').forEach(b => b.onclick = () => { opt.free = b.dataset.free === '1'; drawOpts(); });
function drawOpts() {
  $('rowPer').hidden = opt.mode === 'hh';
  $('rowFree').hidden = opt.mode !== 'multi';
  $('rowGood').hidden = opt.mode !== 'multi' || opt.free;
  document.querySelectorAll('#freeSeg button').forEach(b => b.setAttribute('aria-checked', String((b.dataset.free === '1') === opt.free)));
  document.querySelectorAll('.step').forEach(el => {
    const k = el.dataset.k, v = optVal(k), [lo, hi] = LIM[k]();
    el.querySelector('output').textContent = v;
    const [minus, plus] = el.querySelectorAll('button'); minus.disabled = v <= lo; plus.disabled = v >= hi;
  });
  const n = opt.per[opt.mode], nB = `${n} ${n === 1 ? 'biisi' : 'biisiä'}`;
  let info = opt.mode === 'hh' ? 'Jokaisella 1 hyvä ja 1 huono biisi.'
    : opt.mode === 'story' ? `Jokaisella ${nB}, ja jokaiselle vihje.`
    : opt.free ? `Jokaisella ${nB}. Jokainen päättää itse, mitkä ovat hyviä.` : `Jokaisella ${nB}: ${nHyva(opt.good)} ja ${nHuono(n - opt.good)}.`;
  $('modeInfo').textContent = info;
}
drawOpts();

$('createForm').onsubmit = e => {
  e.preventDefault();
  const name = clean(e.target.elements.name.value);
  if (!name) { say('Kirjoita nimesi.', true); return; }
  guard(e.submitter, async () => {
    const a = await connect();
    let code;
    for (let i = 0; i < 10; i++) { code = newCode(); if (!(await a.get(`games/${code}/meta`))) break; }
    const now = Date.now();
    await a.set(`games/${code}`, {
      meta: { host: a.uid, max: opt.players, created: now, phase: 'lobby', mode: opt.mode,
        per: opt.mode === 'hh' ? 2 : opt.per[opt.mode], ...(opt.mode === 'story' ? {} : opt.mode === 'multi' && opt.free ? { free: true } : { good: opt.mode === 'hh' ? 1 : opt.good }) },
      joined: 1,
      players: { [a.uid]: { name, joined: now } },
    });
    enter(code);
  }, 'Luodaan peliä…');
};

const codeIn = $('joinForm').elements.code;
codeIn.oninput = () => { codeIn.value = extractCode(codeIn.value); };
if (!navigator.clipboard?.readText) $('paste').hidden = true;
$('paste').onclick = async () => {
  try { const c = extractCode(await navigator.clipboard.readText()); if (c.length === 6) { codeIn.value = c; $('joinForm').elements.name.focus(); } else say('Leikepöydällä ei ole pelikoodia.', true); }
  catch { say('Liittäminen ei onnistunut. Liitä koodi kenttään.', true); }
};
$('joinForm').onsubmit = e => {
  e.preventDefault();
  const f = e.target.elements, code = extractCode(f.code.value), name = clean(f.name.value);
  if (code.length !== 6) { say('Pelikoodissa on 6 merkkiä.', true); return; }
  if (!name) { say('Kirjoita nimesi.', true); return; }
  guard(e.submitter, async () => {
    const a = await connect();
    for (let attempt = 0; attempt < 3; attempt++) {
      const meta = await a.get(`games/${code}/meta`);
      if (!meta) { say('Peliä ei löydy. Tarkista koodi.', true); return; }
      const players = (await a.get(`games/${code}/players`)) || {};
      if (players[a.uid]) { enter(code); return; } // tämä laite on jo pelissä
      if (meta.phase !== 'lobby') { say('Peli on jo alkanut.', true); return; }
      const joined = (await a.get(`games/${code}/joined`)) || 0;
      if (joined >= meta.max) { say('Peli on täynnä.', true); return; }
      if (Object.values(players).some(p => p.name.toLowerCase() === name.toLowerCase())) { say('Nimi on jo käytössä tässä pelissä.', true); return; }
      try {
        await a.update(`games/${code}`, { joined: joined + 1, [`players/${a.uid}`]: { name, joined: Date.now() } });
        enter(code); return;
      } catch (err) { if (attempt === 2) throw err; } // joku liittyi samaan aikaan: yritä uudelleen
    }
  }, 'Liitytään…');
};

// ---------- ohjeet ----------
// [kuva, otsikko, teksti, pisteet?, rajaus]  rajaus: 'pre' = vain ennen peliä, [muodot] = vain näissä pelimuodoissa
const GUIDE = [
  ['home', 'Aloitus', 'Yksi pelaaja luo pelin. Muut liittyvät omilla puhelimillaan.', 0, 'pre'],
  ['create', 'Luo peli', 'Valitse pelimuoto. Näet lyhyen ohjeen ja valitset asetukset. Pelin luojasta tulee Pelimaestro.', 0, 'pre'],
  ['invite', 'Kutsu pelaajat', 'Kopioi koodi tai linkki ja lähetä se muille. Kun kaikki ovat liittyneet, Pelimaestro avaa biisien kirjauksen.', 0, 'pre'],
  ['join', 'Liity peliin', 'Avaa linkki tai liitä koodi. Kirjoita nimesi. Odota, että kaikki ovat liittyneet.', 0, 'pre'],
  ['songs', 'Biisit', 'Kirjoita biisisi. Muut eivät näe niitä, eikä niitä voi muuttaa jälkeenpäin.'],
  ['multi', 'Monivalinta', 'Biisejä on 1–5. Pelimaestro päättää, montako niistä on hyviä. Tai jokainen valitsee vapaasti.', 0, ['multi']],
  ['wait', 'Odotetaan muita', 'Kun kaikki ovat valmiina, Pelimaestro käynnistää pelin. Biisit sekoitetaan.'],
  ['cue', 'Ääniraita', 'Pelimaestro näkee biisin ensin ja laittaa sen soimaan. Kun hän painaa Näytä muille, kaikki pääsevät arvaamaan.'],
  ['guess', 'Kenen biisi?', 'Valitse, kenen biisi se on. Napauta peukkua: hyvä 👍 vai huono 👎. Paina Valmis.', 0, ['hh', 'multi']],
  ['story', 'Tarinapeli', 'Jokainen kirjoittaa biisilleen vihjeen. Vihje näkyy arvatessa. Valitse, kenen biisi se on, ja paina Valmis.', 0, ['story']],
  ['gwait', 'Seuraava biisi', 'Kun kaikki ovat arvanneet, Pelimaestro siirtyy seuraavaan biisiin. Arvausta voi vielä muuttaa.'],
  ['own', 'Omat arvaukset', 'Aiempia arvauksia voi muuttaa avaamalla listan Valmis-painikkeen alta.'],
  ['review', 'Lukitse', 'Kun kaikki biisit on soitettu, tarkista arvaukset. Lukitse ne, kun olet valmis.'],
  ['score', 'Pisteet', 'Pelimaestro paljastaa biisit samassa järjestyksessä kuin ne soitettiin.', true],
  ['end', 'Voittaja', 'Eniten pisteitä kerännyt voittaa. Lopuksi näet kaikki biisit. Napauta biisiä, niin näet kuka arvasi mitä.'],
];
let gi = 0, guideFrom = 'vHome', GL = GUIDE, gMode = null;
function drawGuide() {
  const [img, title, text, pts] = GL[gi], last = gi === GL.length - 1;
  $('gdImg').src = `ohjeet/${img}.jpg`;
  $('gdImg').alt = `Kuva pelistä: ${title}`;
  $('gdTitle').textContent = title;
  const lines = text.match(/[^.!?]+[.!?]+/g) || [text]; // jokainen lause omalle rivilleen
  const ptsEl = !pts ? [] : gMode === 'story' ? [h('div', { class: 'gdPts' }, h('b', {}, '1 p'), 'oikea henkilö')]
    : [h('div', { class: 'gdPts' }, h('b', {}, '5 p'), 'henkilö ja peukku oikein', h('b', {}, '3 p'), 'vain henkilö oikein', h('b', {}, '1 p'), 'vain peukku oikein')];
  $('gdText').replaceChildren(...lines.map(l => h('p', {}, l.trim())), ...ptsEl);
  $('gdStep').textContent = `${gi + 1} / ${GL.length}`;
  $('gdDots').replaceChildren(...GL.map((_, i) => h('i', { class: i === gi ? 'on' : '' })));
  $('gdPrev').disabled = gi === 0;
  $('gdNext').textContent = last ? (guideFrom === 'vGame' ? 'Takaisin peliin' : 'Pelaamaan') : 'Seuraava';
  if (GL[gi + 1]) new Image().src = `ohjeet/${GL[gi + 1][0]}.jpg`; // esilataa seuraava kuva
}
function openGuide(from) {
  guideFrom = from; gi = 0;
  gMode = from === 'vGame' && g?.meta ? modeOf(g.meta) : null;
  GL = gMode ? GUIDE.filter(e => e[4] !== 'pre' && (!Array.isArray(e[4]) || e[4].includes(gMode))) : GUIDE;
  drawGuide(); show('vGuide');
}
const guideGo = d => { if (gi + d >= GL.length) { show(guideFrom); return; } gi = Math.max(0, gi + d); drawGuide(); };
$('goGuide').onclick = () => openGuide('vHome');
$('gdBack').onclick = () => show(guideFrom);
$('gdPrev').onclick = () => guideGo(-1);
$('gdNext').onclick = () => guideGo(1);
addEventListener('keydown', e => {
  if ($('vGuide').hidden) return;
  if (e.key === 'ArrowRight') guideGo(1);
  if (e.key === 'ArrowLeft' && gi > 0) guideGo(-1);
});
let touchX = null; // pyyhkäisy vasemmalle/oikealle
$('gd').addEventListener('touchstart', e => { touchX = e.touches[0].clientX; }, { passive: true });
$('gd').addEventListener('touchend', e => {
  if (touchX == null) return;
  const dx = e.changedTouches[0].clientX - touchX; touchX = null;
  if (Math.abs(dx) > 50) { if (dx < 0 && gi < GL.length - 1) guideGo(1); if (dx > 0 && gi > 0) guideGo(-1); }
});

// ---------- peli: tila ja piirto ----------
let code = null, g = null, unsub = null, formOpen = false, ownOpen = false, curScreen = null;
const parts = new Map();
function stop() { if (typeof unsub === 'function') unsub(); unsub = null; code = null; g = null; $('layer').replaceChildren(); }
function enter(c) {
  stop(); code = c; store.setItem(CODE_KEY, c); formOpen = false; ownOpen = false; curScreen = null;
  show('vGame');
  screen('loading', () => h('div', { class: 'stage' }, h('div', { class: 'vinyl' }), h('div', { class: 'bigLbl' }, 'Yhdistetään…')));
  unsub = api.on(`games/${c}`, v => { g = v; draw(); }, e => { fail(e); });
}
function leaveGame() { stop(); store.removeItem(CODE_KEY); show('vHome'); }

// Näkymä rakennetaan kerran; sen osat (slot) päivitetään vain, kun niiden sisältö muuttuu.
function screen(name, skeleton) {
  if (curScreen === name) return;
  curScreen = name; parts.clear();
  $('gMain').replaceChildren(...[skeleton()].flat(9).filter(Boolean));
  scrollTo(0, 0);
}
const slot = id => h('div', { id: 'p_' + id, class: 'slot' });
function part(id, key, build) {
  key = JSON.stringify(key);
  if (parts.get(id) === key) return;
  const first = !parts.has(id); parts.set(id, key);
  $('p_' + id).replaceChildren(...[build(first)].flat(9).filter(x => x != null && x !== false));
}

$('info').onclick = () => {
  const close = () => b.remove();
  const b = layer(h('div', { class: 'sheet', role: 'dialog', 'aria-label': 'Pelin tiedot' },
    h('span', { class: 'tag center' }, 'Pelikoodi'), h('div', { class: 'code' }, code), codeTools(code),
    h('div', { class: 'stack', style: 'margin-top:18px' },
      h('button', { class: 'ghost', onclick: () => { close(); openGuide('vGame'); } }, 'Ohjeet'),
      h('button', { class: 'danger', onclick: () => { close(); confirmLeave(); } }, 'Poistu pelistä'),
      h('button', { class: 'text', onclick: close }, 'Sulje'))), true, close);
};
async function confirmLeave() {
  const ended = g?.meta?.phase === 'end';
  if (await ask({ title: 'Poistutaanko pelistä?', text: ended ? 'Palaat etusivulle.' : 'Pääset takaisin samalla koodilla tällä laitteella.', ok: 'Poistu', danger: true })) leaveGame();
}

function info() {
  const me = api.uid, m = g.meta, P = g.players || {}, S = g.songs || {}, G = g.guesses || {};
  const ids = Object.keys(P).sort((a, b) => P[a].joined - P[b].joined);
  return {
    me, m, P, S, G, ids, order: m.order || [], host: m.host === me, N: m.max, story: isStory(m),
    others: ids.filter(u => u !== me),
    name: u => P[u]?.name ?? '?',
    color: u => COLORS[Math.max(0, ids.indexOf(u)) % COLORS.length],
    guess: (u, sid) => (G[u] || {})[sid],
  };
}
function points(gs, song, story) {
  if (!gs) return 0;
  const p = gs.p === song.owner;
  if (story) return p ? 1 : 0; // tarinapeli: 1 p oikeasta henkilöstä
  const t = gs.g === song.good;
  return p && t ? 5 : p ? 3 : t ? 1 : 0;
}
function totals(d, upto) {
  const t = Object.fromEntries(d.ids.map(u => [u, 0]));
  for (let i = 0; i <= upto; i++) {
    const sid = d.order[i], song = d.S[sid];
    for (const u of d.ids) if (u !== song.owner) t[u] += points(d.guess(u, sid), song, d.story);
  }
  return d.ids.map(u => ({ u, p: t[u] })).sort((a, b) => b.p - a.p);
}
const setGuess = (sid, patch) => api.update(`games/${code}/guesses/${api.uid}/${sid}`, patch).catch(fail);

// Yhteiset palikat
const songEl = (s, withHint) => h('div', { class: 'song' }, h('div', {}, s.a), h('div', {}, s.t),
  withHint && s.hint ? h('div', { class: 'hintTxt' }, `💬 ${s.hint}`) : null);
const modeTag = m => h('div', { class: 'center' }, h('span', { class: 'modeTag' }, modeLine(m)));
const avatars = (d, on, slots = d.ids.length) => h('div', { class: 'avatars' },
  d.ids.map(u => h('div', { class: 'av' + (on(u) ? ' on' : ''), style: `--c:${d.color(u)}` },
    h('i', {}, d.name(u).slice(0, 1).toUpperCase()), h('span', {}, u === d.me ? 'Sinä' : d.name(u)))),
  Array.from({ length: Math.max(0, slots - d.ids.length) }, () => h('div', { class: 'av' }, h('i', {}, '?'), h('span', {}, '…'))));
// Pyörivä levy, nuotit ja taajuuspalkit odotusnäkymiin
const turntable = slow => h('div', { class: 'tt', 'aria-hidden': 'true' }, h('div', { class: 'vinyl' + (slow ? ' slow' : '') }),
  ['♪', '♫', '♪', '♬'].map((n, i) => h('span', { class: 'note n' + i }, n)),
  h('div', { class: 'eq' }, [0, 1, 2, 3, 4, 5, 6].map(i => h('i', { style: `animation-delay:${(-i * 0.37).toFixed(2)}s` }))));
const waitingFor = n => `Odotetaan vielä ${n} ${n === 1 ? 'pelaajaa' : 'pelaajaa'}`;
const bigCount = (n, N, lbl, first) => [h('div', { class: 'big' + (first ? '' : ' pop') }, n, h('small', {}, ` / ${N}`)), h('div', { class: 'bigLbl' }, lbl)];
function thumbBtn(gv, onclick, big, disabled) {
  return h('button', { type: 'button', class: 'thumb' + (gv === true ? ' up' : gv === false ? ' down' : ''), onclick, disabled,
    'aria-label': gv == null ? 'Hyvä vai huono? Napauta valitaksesi' : gv ? 'Hyvä, napauta vaihtaaksesi' : 'Huono, napauta vaihtaaksesi' },
  thumb(gv), big && gv != null ? h('span', { class: 't' }, gv ? 'Hyvä' : 'Huono') : null);
}
function guessRow(d, sid, locked) {
  const s = d.S[sid], gs = d.guess(d.me, sid) || {};
  return h('div', { class: 'gr' + (d.story ? ' story' : '') },
    h('div', { class: 's' }, h('b', {}, `${d.order.indexOf(sid) + 1}.`), `${s.a} – ${s.t}`),
    h('button', { class: 'chip' + (gs.p ? '' : ' empty'), disabled: locked,
      onclick: async () => { const u = await pickPlayer(d, gs.p); if (u) setGuess(sid, { p: u }); } }, gs.p ? d.name(gs.p) : 'Kuka?'),
    d.story ? null : thumbBtn(gs.g, () => setGuess(sid, { g: nextThumb(gs.g) }), false, locked));
}
const rows = (d, sids, locked) => h('div', { class: 'rows' }, sids.map(sid => guessRow(d, sid, locked)));
function ownList(d, sids) {
  if (!sids.length) return null;
  const det = h('details', { class: 'own', open: ownOpen }, h('summary', {}, `Omat arvaukset (${sids.length})`), rows(d, sids, false));
  det.addEventListener('toggle', () => { ownOpen = det.open; });
  return det;
}
const myGuesses = (d, sids) => sids.map(sid => d.guess(d.me, sid) || null);
const hostBtn = (label, fn, busyLabel) => h('button', { class: 'main go', onclick: e => guard(e.currentTarget, fn, busyLabel) }, label);
const setMeta = o => api.update(`games/${code}/meta`, o);

function draw() {
  if (!g || !g.meta) return message('Peliä ei löydy', 'Peli on poistettu tai koodi on väärä.');
  const d = info();
  if (!d.P[d.me]) return message('Et ole tämän pelin pelaaja', 'Liity peliin uudelleen pelikoodilla.');
  ({ lobby, play, review, score, end })[d.m.phase](d);
}
function message(title, text) {
  screen('msg:' + title, () => h('div', { class: 'stage' }, h('h2', {}, title), h('p', {}, text),
    h('button', { class: 'main', onclick: leaveGame }, 'Etusivulle')));
}

// ---------- 1. Aula ----------
// Vaiheet: liittyminen (kaikki odottavat) → Pelimaestro avaa biisien kirjauksen (meta.write) → biisit → käynnistys
function lobby(d) {
  const joined = d.ids.length, full = joined >= d.N;
  const ready = d.ids.filter(u => d.P[u].ready).length, allReady = ready === d.N;
  if (!d.m.write) return d.host ? invite(d, joined, full) : joinWait(d, joined, full);
  if (d.P[d.me].ready) return waitStart(d, ready, allReady);
  songForm(d);
}
function invite(d, joined, full) {
  screen('invite', () => [
    h('div', { class: 'titleRow' }, h('h1', {}, 'Kutsu pelaajat'),
      h('button', { class: 'help', 'aria-label': 'Ohje: näin kutsut pelaajat', onclick: inviteHelp }, '?')),
    modeTag(d.m),
    h('div', { class: 'card center', style: 'margin-top:4px' }, h('span', { class: 'tag' }, 'Pelikoodi'), h('div', { class: 'code' }, code), codeTools(code)),
    h('div', { class: 'stage' }, slot('n'), slot('av'), slot('hint')),
    slot('host')]);
  part('n', joined, first => bigCount(joined, d.N, 'liittynyt', first));
  part('av', d.ids.map(d.name), () => avatars(d, () => true, d.N));
  part('hint', full, () => h('div', { class: 'hint' }, full ? 'Kaikki ovat liittyneet!' : waitingFor(d.N - joined) + ' liittymään…'));
  part('host', full, () => { const b = hostBtn('Aloita biisien kirjaus →', () => setMeta({ write: true }), 'Avataan…'); b.disabled = !full; return b; });
}
function inviteHelp() {
  const close = () => b.remove();
  const sec = (t, ...ls) => h('div', { class: 'helpSec' }, h('h4', {}, t), ls.map(l => h('p', {}, l)));
  const b = layer(h('div', { class: 'sheet', role: 'dialog', 'aria-label': 'Näin kutsut pelaajat' },
    h('h3', {}, 'Näin kutsut pelaajat'),
    sec('📋 Kopioi koodi', 'Lähetä koodi muille esimerkiksi WhatsAppissa.', 'He avaavat sovelluksen, valitsevat Liity peliin ja painavat Liitä.'),
    sec('🔗 Kopioi linkki', 'Linkki avaa pelin ja täyttää koodin valmiiksi.', 'Linkki aukeaa selaimeen. Jos sovellus on jo kotivalikossa, koodi on parempi.'),
    sec('📱 Lisää kotivalikkoon', 'iPhone (Safari): Jaa-painike ⬆︎ → Lisää Koti-valikkoon.', 'Android (Chrome): valikko ⋮ → Lisää aloitusnäytölle tai Asenna sovellus.', 'Sen jälkeen peli aukeaa omana sovelluksenaan koko näytölle.'),
    h('button', { class: 'main', onclick: close }, 'Selvä')), true, close);
}
function joinWait(d, joined, full) {
  screen('joinWait', () => [modeTag(d.m), h('div', { class: 'stage' }, turntable(), slot('n'), slot('av'), slot('hint'))]);
  part('n', joined, first => bigCount(joined, d.N, 'liittynyt', first));
  part('av', d.ids.map(d.name), () => avatars(d, () => true, d.N));
  part('hint', full, () => h('div', { class: 'hint' }, full ? 'Kaikki ovat liittyneet! Pelimaestro avaa kohta biisien kirjauksen.' : waitingFor(d.N - joined) + ' liittymään…'));
}
function songForm(d) {
  screen('form', () => {
    const per = perOf(d.m), goodN = goodOf(d.m), story = d.story, badN = per - goodN, free = isFree(d.m);
    // Paikat: ensin hyvät, sitten huonot (tarinapelissä pelkät biisit)
    const slots = Array.from({ length: per }, (_, i) => story || free ? { label: per > 1 ? `Biisi ${i + 1}` : 'Biisi', good: null, cls: story ? 'story' : 'free' }
      : i < goodN ? { label: `👍 Hyvä biisi${goodN > 1 ? ' ' + (i + 1) : ''}`, good: true, cls: 'good' }
      : { label: `👎 Huono biisi${badN > 1 ? ' ' + (i - goodN + 1) : ''}`, good: false, cls: 'bad' });
    const entry = (sl, i) => h('div', { class: 'entry ' + sl.cls }, h('div', { class: 'h' }, sl.label),
      h('div', { class: 'pair' },
        h('input', { name: 'a' + i, placeholder: 'Esittäjä', 'aria-label': `${sl.label}: esittäjä`, autocapitalize: 'words', autocomplete: 'off', maxlength: 150 }),
        h('input', { name: 't' + i, placeholder: 'Kappale', 'aria-label': `${sl.label}: kappale`, autocomplete: 'off', maxlength: 150 })),
      free ? h('div', { class: 'gb' }, [true, false].map(g => h('button', { type: 'button', 'aria-pressed': 'false', onclick: e => {
        sl.good = g; const box = e.currentTarget.closest('.entry'); box.classList.toggle('good', g); box.classList.toggle('bad', !g);
        box.querySelectorAll('.gb button').forEach((b, k) => b.setAttribute('aria-pressed', String((k === 0) === g))); } }, g ? '👍 Hyvä' : '👎 Huono'))) : null,
      story ? h('input', { name: 'h' + i, class: 'hintIn', placeholder: 'Vihje (enintään 30 merkkiä)', 'aria-label': `${sl.label}: vihje`, autocomplete: 'off', maxlength: 30 }) : null);
    const f = h('form', { class: 'screen', autocomplete: 'off' },
      h('h1', {}, 'Sinun biisisi'), modeTag(d.m),
      h('p', {}, 'Muut eivät näe näitä. Tallennuksen jälkeen niitä ei voi muuttaa.'),
      slots.map(entry),
      h('button', { class: 'main go push' }, 'Tallenna biisit'));
    f.onsubmit = async e => {
      e.preventDefault();
      const el = f.elements, songs = [];
      for (let i = 0; i < per; i++) {
        const sl = slots[i], a = clean(el['a' + i].value), t = clean(el['t' + i].value), hint = story ? clean(el['h' + i].value) : '';
        const miss = !a ? 'esittäjä' : !t ? 'kappale' : story && !hint ? 'vihje' : null;
        if (miss) { say(`${sl.label.replace(/^(👍|👎) /u, '')}: puuttuu ${miss}.`, true); el[(!a ? 'a' : !t ? 't' : 'h') + i].focus(); return; }
        if (free && sl.good == null) { say(`${sl.label}: valitse hyvä vai huono.`, true); return; }
        songs.push(story ? { a, t, hint, owner: api.uid } : { a, t, good: sl.good, owner: api.uid });
      }
      const btn = e.submitter; document.activeElement.blur();
      const ok = await ask({ title: 'Tallennetaanko biisit?', text: 'Niitä ei voi muuttaa jälkeenpäin.', ok: 'Tallenna',
        extra: h('div', { class: 'preview' }, songs.map(s => h('div', {}, `${story ? '🎵' : thumb(s.good)} ${s.a} – ${s.t}`, story ? h('small', { style: 'display:block;color:var(--soft)' }, `💬 ${s.hint}`) : null))) });
      if (!ok) return;
      const upd = { [`players/${api.uid}/ready`]: true };
      songs.forEach((s, i) => { upd[`songs/${api.uid}_${i + 1}`] = s; });
      guard(btn, async () => { await api.update(`games/${code}`, upd); formOpen = false; }, 'Tallennetaan…');
    };
    return f;
  });
}
function waitStart(d, ready, allReady) {
  screen('waitStart', () => [modeTag(d.m), h('div', { class: 'stage' }, turntable(), slot('n'), slot('av'), slot('hint')), slot('host')]);
  part('n', ready, first => bigCount(ready, d.N, 'valmiina', first));
  part('av', d.ids.map(u => [d.name(u), !!d.P[u].ready]), () => avatars(d, u => d.P[u].ready, d.N));
  part('hint', allReady, () => h('div', { class: 'hint' }, allReady ? (d.host ? 'Kaikki ovat valmiina!' : 'Kaikki ovat valmiina! Pelimaestro käynnistää pelin.') : 'Muut kirjoittavat biisejään…'));
  part('host', [d.host && allReady], () => d.host && allReady
    ? hostBtn('Käynnistä peli ▶', () => setMeta({ phase: 'play', order: shuffle(Object.keys(d.S), d.S), cur: 0, show: -1 }), 'Sekoitetaan…') : null);
}
function mix(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
// Satunnainen järjestys, jossa saman pelaajan biisit eivät tule peräkkäin (jos mahdollista)
function shuffle(sids, S) {
  for (let k = 0; k < 500; k++) {
    const left = {};
    for (const sid of mix(sids)) (left[S[sid].owner] ??= []).push(sid);
    const out = []; let last = null, ok = true;
    while (out.length < sids.length) {
      const rest = sids.length - out.length;
      let cand = Object.keys(left).filter(o => left[o].length && o !== last);
      if (!cand.length) { ok = false; break; }
      const must = cand.filter(o => left[o].length * 2 > rest); // pakko valita, muuten loppu ei onnistu
      if (must.length) cand = must;
      const w = cand.flatMap(o => Array(left[o].length).fill(o)), o = w[rnd(w.length)];
      out.push(left[o].pop()); last = o;
    }
    if (ok) return out;
  }
  return mix(sids);
}

// ---------- 2. Arvaaminen ----------
// Seuraava biisi näkyy ensin vain Pelimaestrolle (meta.cur > meta.show). "Näytä muille" asettaa show = cur.
function play(d) {
  const cur = d.m.cur, sid = d.order[cur], total = d.order.length, s = d.S[sid];
  const shown = d.m.show == null || d.m.show >= cur;
  const mg = d.guess(d.me, sid) || {};
  const done = d.ids.filter(u => d.guess(u, sid)?.d).length, all = done === d.N;
  const prev = d.order.slice(0, cur);
  const counter = () => h('span', { class: 'tag right' }, `Biisi ${cur + 1} / ${total}`);
  const ownPart = () => part('own', [prev.length, myGuesses(d, prev)], () => ownList(d, prev));
  if (!shown && d.host) {
    screen('cue:' + cur, () => [counter(),
      h('div', { class: 'mid' }, h('div', { class: 'card' }, h('span', { class: 'tag center' }, '🤫 Vain sinä näet tämän'), songEl(s, true)),
        h('p', { class: 'hint center' }, 'Etsi biisi ja laita se soimaan.', h('br'), 'Paina sitten Näytä muille.')),
      hostBtn('Näytä muille ▶', () => setMeta({ show: cur }), 'Näytetään…'), slot('own')]);
    ownPart(); return;
  }
  if (!shown) {
    screen('tune:' + cur, () => [counter(),
      h('div', { class: 'stage' }, turntable(), h('div', { class: 'bigLbl tuning' }, 'Maestro asettaa ääniraitaa',
        h('span', { class: 'dots3', 'aria-hidden': 'true' }, h('i', {}, '.'), h('i', {}, '.'), h('i', {}, '.')))),
      slot('own')]);
    ownPart(); return;
  }
  if (!mg.d) {
    screen('guess:' + cur, () => [counter(),
      h('div', { class: 'mid' }, h('div', { class: 'card' }, songEl(s, true), h('div', { class: 'q' }, 'Kenen biisi?'), slot('chips'),
        d.story ? null : [h('div', { class: 'q' }, 'Hyvä vai huono?'), slot('thumb')])),
      slot('go'), slot('own')]);
    part('chips', mg.p || '', () => h('div', { class: 'chips' }, d.others.map(u =>
      h('button', { class: 'chip' + (mg.p === u ? ' sel' : ''), 'aria-pressed': String(mg.p === u), onclick: () => setGuess(sid, { p: u }) }, d.name(u)))));
    if (!d.story) part('thumb', mg.g ?? null, () => thumbBtn(mg.g, () => setGuess(sid, { g: nextThumb(mg.g) }), true));
    const can = mg.p && (d.story || mg.g != null);
    part('go', [!!can], () => h('button', { class: 'main go', disabled: !can, onclick: () => setGuess(sid, { d: true }) }, 'Valmis →'));
    ownPart();
    return;
  }
  screen('gwait:' + cur, () => [counter(),
    h('div', { class: 'stage' }, turntable(true), slot('n'), slot('mine'), slot('hint')),
    slot('host'),
    h('button', { class: 'ghost', style: 'margin-top:10px', onclick: () => setGuess(sid, { d: null }) }, '← Muuta arvausta'),
    slot('own')]);
  part('n', done, first => bigCount(done, d.N, 'arvannut', first));
  part('mine', [mg.p, mg.g], () => h('div', { class: 'myGuess' }, h('small', {}, 'Arvauksesi'), h('b', {}, d.name(mg.p)), d.story ? null : h('span', {}, thumb(mg.g))));
  part('hint', [all, d.host], () => h('div', { class: 'hint' }, !all ? 'Odotetaan muiden arvauksia…' : d.host ? 'Kaikki ovat arvanneet!' : 'Kaikki ovat arvanneet! Odotetaan Pelimaestroa.'));
  const last = cur + 1 >= total;
  part('host', [d.host && all, cur], () => d.host && all
    ? hostBtn(last ? 'Tarkistamaan →' : 'Seuraava biisi →', () => setMeta(last ? { phase: 'review' } : { cur: cur + 1 }), 'Siirrytään…') : null);
  ownPart();
}

// ---------- 3. Tarkistus ja lukitus ----------
function review(d) {
  const locked = d.ids.filter(u => d.P[u].locked).length, all = locked === d.N;
  if (!d.P[d.me].locked) {
    screen('review', () => [
      h('h1', {}, 'Tarkista arvauksesi'),
      h('p', {}, 'Voit vielä muuttaa arvauksia. Lukitse, kun olet valmis.'),
      slot('rows'),
      h('button', { class: 'main go', onclick: async e => {
        const btn = e.currentTarget, dd = info();
        const miss = dd.order.filter(sid => { const x = dd.guess(dd.me, sid); return !x?.p || (!dd.story && x.g == null); }).length;
        const ok = await ask({ title: 'Lukitaanko arvaukset?', ok: 'Lukitse',
          text: (miss ? `${miss} biisiltä puuttuu arvaus. ` : '') + 'Lukitsemisen jälkeen niitä ei voi muuttaa.' });
        if (ok) guard(btn, () => api.update(`games/${code}/players/${api.uid}`, { locked: true }), 'Lukitaan…');
      } }, 'Lukitse arvaukset 🔒')]);
    part('rows', myGuesses(d, d.order), () => rows(d, d.order, false));
    return;
  }
  screen('rwait', () => [h('div', { class: 'stage' }, turntable(true), slot('n'), slot('hint')), slot('host')]);
  part('n', locked, first => bigCount(locked, d.N, 'lukinnut arvauksensa', first));
  part('hint', [all, d.host], () => h('div', { class: 'hint' }, !all ? 'Odotetaan muita…' : d.host ? 'Kaikki valmiina! Paljasta tulokset.' : 'Kaikki valmiina! Pelimaestro paljastaa tulokset.'));
  part('host', [d.host && all], () => d.host && all ? hostBtn('Aloita paljastus ▶', () => setMeta({ phase: 'score', rev: 0 }), 'Siirrytään…') : null);
}

// ---------- 4. Paljastus ----------
const totalsBox = (d, rowsT, title) => h('div', { class: 'totals' }, h('span', { class: 'tag' }, title),
  rowsT.map(r => h('div', { class: 'tr' + (r.p === rowsT[0].p && r.p > 0 ? ' lead' : '') }, h('span', {}, `${1 + rowsT.filter(x => x.p > r.p).length}. ${d.name(r.u)}`), h('b', {}, r.p))));
function score(d) {
  const rev = d.m.rev, sid = d.order[rev], s = d.S[sid], total = d.order.length, last = rev + 1 >= total;
  // Paljastus etenee vaiheittain: biisi → rumpujen pärinä → kenen biisi → hyvä/huono → arvaukset yksi kerrallaan → pisteet
  const others = d.ids.filter(u => u !== s.owner);
  const T_WHO = 5.2, T_VERDICT = T_WHO + 1.4, T_GUESS = (d.story ? T_WHO : T_VERDICT) + .8, STEP = .5;
  const T_END = T_GUESS + others.length * STEP + .4;
  const at = t => `animation-delay:${t}s`;
  screen('score:' + rev, () => {
    const tot = h('div', {}, totalsBox(d, totals(d, rev - 1), 'Yhteispisteet'));
    // Pisteet päivittyvät vasta, kun viimeinen vaihe oikeasti alkaa (jos animaatiot ovat pois päältä, heti)
    let done = false;
    const finish = () => { if (done) return; done = true; tot.replaceChildren(totalsBox(d, totals(d, rev), 'Yhteispisteet')); tot.firstChild.classList.add('flash'); };
    const tail = h('div', { class: 'push rv', style: at(T_END) }, slot('host'));
    tail.addEventListener('animationstart', finish, { once: true });
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) setTimeout(finish, 0);
    setTimeout(() => navigator.vibrate?.(40), T_WHO * 1000);
    return [
      tot,
      h('div', { class: 'card rv' }, h('span', { class: 'tag center' }, `Paljastus ${rev + 1} / ${total}`), songEl(s),
        h('div', { class: 'owner suspense', style: `--t:${T_WHO}s` }, h('small', {}, 'Biisin valitsi'),
          h('div', { class: 'rstage' },
            h('div', { class: 'mystery', 'aria-hidden': 'true' }, h('span', {}, '?'), h('span', {}, '?'), h('span', {}, '?')),
            h('div', { class: 'who rv pop2', style: at(T_WHO) }, d.name(s.owner),
              d.story ? null : h('span', { class: 'verdict rv pop2', style: at(T_VERDICT) }, s.good ? '👍 Hyvä' : '👎 Huono'))),
          d.story && s.hint ? h('div', { class: 'hintTxt' }, `💬 ${s.hint}`) : null)),
      h('div', { class: 'card guesses rv', style: at(T_GUESS - .3) }, h('span', { class: 'tag' }, 'Muiden arvaukset'),
        others.map((u, i) => {
          const gs = d.guess(u, sid), p = points(gs, s, d.story), t = T_GUESS + i * STEP;
          return h('div', { class: 'gg rv', style: at(t) }, h('span', { class: 'n' }, d.name(u)),
            h('span', { class: 'r' }, gs?.p ? d.name(gs.p) : '–', d.story ? '' : ' ' + thumb(gs?.g)),
            h('span', { class: 'pt rv pop2 p' + p, style: at(t + .25) }, `${p} p`));
        })),
      tail];
  });
  part('host', [d.host], () => d.host ? hostBtn(last ? 'Näytä lopputulos 🏆' : 'Paljasta seuraava →', () => setMeta(last ? { phase: 'end' } : { rev: rev + 1 }), 'Siirrytään…') : null);
}

// ---------- 5. Lopputulos ----------
function end(d) {
  screen('end', () => {
    const t = totals(d, d.order.length - 1), top = t[0].p, winners = t.filter(r => r.p === top);
    return [
      h('div', { class: 'paper center', style: 'margin-top:14px' },
        h('span', { class: 'tag' }, winners.length > 1 ? 'Voittajat' : 'Voittaja'),
        h('div', { class: 'win' }, '🏆 ', winners.map(r => d.name(r.u)).join(' & ')),
        h('p', { style: 'margin:0' }, `${top} pistettä`)),
      totalsBox(d, t, 'Lopputulos'), modeTag(d.m),
      h('div', { class: 'card allSongs' }, h('span', { class: 'tag' }, 'Kaikki biisit'),
        d.order.map((sid, i) => { const s = d.S[sid]; return h('details', { class: 'as' },
          h('summary', {}, h('span', { class: 's' }, `${i + 1}. ${s.a} – ${s.t}`), h('span', { class: 'o' }, `${d.name(s.owner)}${d.story ? '' : ' ' + thumb(s.good)}`)),
          h('div', { class: 'asG' }, d.ids.filter(u => u !== s.owner).map(u => {
            const gs = d.guess(u, sid), p = points(gs, s, d.story);
            return h('div', {}, h('span', { class: 'n' }, d.name(u)), h('span', { class: 'r' }, (gs?.p ? d.name(gs.p) : '–') + (d.story ? '' : ' ' + thumb(gs?.g))),
              h('span', { class: 'pt p' + p }, `${p} p`));
          }))); })),
      h('button', { class: 'ghost push', onclick: confirmLeave }, 'Poistu pelistä'),
    ];
  });
}

// ---------- käynnistys ----------
// Kutsulinkki ?koodi=XXXXXX täyttää liittymislomakkeen. Keskeneräiseen peliin palataan automaattisesti.
const linkCode = Q.get('koodi') ? extractCode(Q.get('koodi')) : null;
if (linkCode) history.replaceState(null, '', location.pathname + (DEMO ? '?demo' : TEST ? '?testi' : ''));
const saved = store.getItem(CODE_KEY);
if (saved && (!linkCode || linkCode === saved)) connect().then(() => enter(saved)).catch(e => { fail(e); show('vHome'); });
else if (linkCode) { show('vJoin'); codeIn.value = linkCode; $('joinForm').elements.name.focus(); }
