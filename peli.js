// Biisilista – verkkopeli. Tila on Firebase Realtime Databasessa polussa games/<KOODI>.
//
// games/<KOODI>
//   meta:    { host, max, created, phase, order[], cur, rev }   phase: lobby → play → review → score → end
//   joined:  liittyneiden määrä (säännöt estävät liittymisen, kun max täynnä)
//   players: { <uid>: { name, joined, ready?, locked? } }
//   songs:   { <uid>_1 / <uid>_2: { a, t, good, owner } }
//   guesses: { <uid>: { <songId>: { p?, g } } }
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
const say = t => { $('msg').textContent = t || ''; };
const clean = t => t.trim().replace(/\s+/g, ' ');
const thumb = g => g ? '👍' : '👎';
function rnd(n) { const a = new Uint32Array(1), lim = Math.floor(2 ** 32 / n) * n; do crypto.getRandomValues(a); while (a[0] >= lim); return a[0] % n; }
const newCode = () => Array.from({ length: 6 }, () => ALPHA[rnd(ALPHA.length)]).join('');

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
  return {
    uid,
    get: async p => at(load(), p) ?? null,
    set: async (p, v) => { const d = load(); put(d, p, v); save(d); },
    update: async (p, o) => { const d = load(); for (const [k, v] of Object.entries(o)) put(d, `${p}/${k}`, v); save(d); },
    on: (p, cb) => { subs.push([p, cb]); setTimeout(() => cb(at(load(), p) ?? null)); return () => {}; },
  };
}
function fail(e) {
  console.error(e);
  if (e.message === 'NOCONFIG') say('Verkkopeliä ei ole vielä kytketty Firebaseen (firebase-config.js puuttuu).');
  else if (/permission/i.test(e.code || e.message)) say('Palvelin ei sallinut toimintoa.');
  else say('Yhteysvirhe. Tarkista verkko ja yritä uudelleen.');
}

// ---------- näkymät ----------
const VIEWS = ['vHome', 'vGuide', 'vCreate', 'vJoin', 'vGame'];
function show(v) { VIEWS.forEach(x => { $(x).hidden = x !== v; }); say(''); scrollTo(0, 0); }
document.querySelectorAll('[data-home]').forEach(b => b.onclick = () => show('vHome'));
$('goCreate').onclick = () => { show('vCreate'); $('createForm').elements.name.focus(); };
$('goJoin').onclick = () => { show('vJoin'); $('joinForm').elements.code.focus(); };

// ---------- ohjeet ----------
const GUIDE = [
  ['home', 'Aloitus', 'Yksi pelaaja luo pelin. Muut liittyvät omilla puhelimillaan.'],
  ['create', 'Luo peli', 'Anna nimesi ja valitse pelaajien määrä. Pelin luojasta tulee pelin johtaja.'],
  ['lobby', 'Jaa pelikoodi', 'Näytä koodi muille. Kun kaikki ovat liittyneet, peliin ei pääse enää.'],
  ['join', 'Liity peliin', 'Muut kirjoittavat pelikoodin ja nimensä.'],
  ['songs', 'Kaksi biisiä', 'Kirjoita kaksi biisiä ja merkitse kumpikin hyväksi 👍 tai huonoksi 👎. Muut eivät näe niitä, eikä niitä voi muuttaa jälkeenpäin.'],
  ['start', 'Peli alkaa', 'Kun kaikki ovat valmiina, johtaja käynnistää pelin. Biisit sekoitetaan.'],
  ['play', 'Kenen biisi?', 'Biisi soi. Valitse kenen biisi se on ja napauta peukkua vaihtaaksesi hyvän ja huonon. Johtaja siirtyy seuraavaan, kun kaikki ovat arvanneet.'],
  ['list', 'Muuta mieltäsi', 'Omista arvauksista voit muuttaa aiempia arvauksia pelin aikana.'],
  ['review', 'Lukitse', 'Kun kaikki biisit on soitettu, tarkista arvaukset ja lukitse ne.'],
  ['score', 'Pisteet', 'Johtaja paljastaa biisit samassa järjestyksessä kuin ne soitettiin.', true],
  ['end', 'Voittaja', 'Eniten pisteitä kerännyt voittaa. Oman biisin arvauksesta ei saa pisteitä.'],
];
let gi = 0;
function drawGuide() {
  const [img, title, text, pts] = GUIDE[gi];
  $('gdImg').src = `ohjeet/${img}.jpg`;
  $('gdImg').alt = `Kuva pelistä: ${title}`;
  $('gdTitle').textContent = title;
  $('gdText').replaceChildren(h('p', {}, text), ...(pts ? [h('div', { class: 'gdPts' },
    h('b', {}, '5 p'), 'henkilö ja peukku oikein', h('b', {}, '3 p'), 'vain henkilö oikein', h('b', {}, '1 p'), 'vain peukku oikein')] : []));
  $('gdStep').textContent = `${gi + 1} / ${GUIDE.length}`;
  $('gdDots').replaceChildren(...GUIDE.map((_, i) => h('i', { class: i === gi ? 'on' : '' })));
  $('gdPrev').disabled = gi === 0;
  $('gdNext').textContent = gi === GUIDE.length - 1 ? 'Pelaamaan' : 'Seuraava';
  if (GUIDE[gi + 1]) new Image().src = `ohjeet/${GUIDE[gi + 1][0]}.jpg`; // esilataa seuraava kuva
}
const guideGo = d => {
  if (gi + d >= GUIDE.length) { show('vHome'); return; }
  gi = Math.max(0, gi + d); drawGuide();
};
$('goGuide').onclick = () => { gi = 0; drawGuide(); show('vGuide'); };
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
  if (Math.abs(dx) > 50) { if (dx < 0 && gi < GUIDE.length - 1) guideGo(1); if (dx > 0 && gi > 0) guideGo(-1); }
});

let maxP = 4;
const drawMax = () => { $('players').textContent = maxP; $('minus').disabled = maxP <= MIN; $('plus').disabled = maxP >= MAX; };
$('minus').onclick = () => { maxP = Math.max(MIN, maxP - 1); drawMax(); };
$('plus').onclick = () => { maxP = Math.min(MAX, maxP + 1); drawMax(); };
drawMax();

let busy = false;
async function guard(btn, fn) {
  if (busy) return; busy = true; btn && (btn.disabled = true);
  try { await fn(); } catch (e) { fail(e); } finally { busy = false; btn && (btn.disabled = false); }
}

$('createForm').onsubmit = e => {
  e.preventDefault();
  const name = clean(e.target.elements.name.value);
  if (!name) { say('Kirjoita nimesi.'); return; }
  guard(e.submitter, async () => {
    const a = await connect();
    let code;
    for (let i = 0; i < 10; i++) { code = newCode(); if (!(await a.get(`games/${code}/meta`))) break; }
    const now = Date.now();
    await a.set(`games/${code}`, {
      meta: { host: a.uid, max: maxP, created: now, phase: 'lobby' },
      joined: 1,
      players: { [a.uid]: { name, joined: now } },
    });
    enter(code);
  });
};

$('joinForm').elements.code.oninput = e => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); };
$('joinForm').onsubmit = e => {
  e.preventDefault();
  const f = e.target.elements, code = f.code.value.toUpperCase(), name = clean(f.name.value);
  if (code.length !== 6) { say('Pelikoodissa on 6 merkkiä.'); return; }
  if (!name) { say('Kirjoita nimesi.'); return; }
  guard(e.submitter, async () => {
    const a = await connect();
    for (let attempt = 0; attempt < 3; attempt++) {
      const meta = await a.get(`games/${code}/meta`);
      if (!meta) { say('Peliä ei löydy. Tarkista koodi.'); return; }
      const players = (await a.get(`games/${code}/players`)) || {};
      if (players[a.uid]) { enter(code); return; } // tämä laite on jo pelissä
      if (meta.phase !== 'lobby') { say('Peli on jo alkanut.'); return; }
      const joined = (await a.get(`games/${code}/joined`)) || 0;
      if (joined >= meta.max) { say('Peli on täynnä.'); return; }
      if (Object.values(players).some(p => p.name.toLowerCase() === name.toLowerCase())) { say('Nimi on jo käytössä tässä pelissä.'); return; }
      try {
        await a.update(`games/${code}`, { joined: joined + 1, [`players/${a.uid}`]: { name, joined: Date.now() } });
        enter(code); return;
      } catch (err) { if (attempt === 2) throw err; } // joku liittyi samaan aikaan: yritä uudelleen
    }
  });
};

$('leave').onclick = () => {
  if (!confirm('Poistutaanko pelistä? Pääset takaisin samalla koodilla tällä laitteella.')) return;
  stop(); store.removeItem(CODE_KEY); show('vHome');
};

// ---------- peli ----------
let code = null, g = null, unsub = null, listOpen = false;
const thumbs = {};   // arvauksen peukku ennen kuin pelaaja on valittu
const built = {};    // osiokohtainen avain: osio rakennetaan uudelleen vain kun sen sisältö muuttuu
function stop() { if (typeof unsub === 'function') unsub(); unsub = null; code = null; g = null; }
function enter(c) {
  stop(); code = c; store.setItem(CODE_KEY, c); listOpen = false;
  for (const k in built) delete built[k];
  $('gCode').textContent = c; show('vGame');
  unsub = api.on(`games/${c}`, v => { g = v; draw(); }, e => { fail(e); });
}
function section(id, key, build) {
  if (built[id] === key) return;
  built[id] = key; $(id).replaceChildren(...[build()].flat(9).filter(Boolean));
}

// Johdetut tiedot
function info() {
  const me = api.uid, m = g.meta, P = g.players || {}, S = g.songs || {}, G = g.guesses || {};
  const ids = Object.keys(P).sort((a, b) => P[a].joined - P[b].joined);
  const name = u => P[u]?.name ?? '?';
  const order = m.order || [];
  const guess = (u, sid) => (G[u] || {})[sid];
  return { me, m, P, S, G, ids, name, order, guess, host: m.host === me, N: m.max };
}
function points(gs, song) {
  if (!gs) return 0;
  const p = gs.p === song.owner, t = gs.g === song.good;
  return p && t ? 5 : p ? 3 : t ? 1 : 0;
}
function totals(d, upto) {
  const t = Object.fromEntries(d.ids.map(u => [u, 0]));
  for (let i = 0; i <= upto; i++) {
    const sid = d.order[i], song = d.S[sid];
    for (const u of d.ids) if (u !== song.owner) t[u] += points(d.guess(u, sid), song);
  }
  return d.ids.map(u => ({ u, p: t[u] })).sort((a, b) => b.p - a.p);
}

// Arvauksen valinta: muut pelaajat + peukku, tallentuu heti
function guessCtl(d, sid, locked) {
  const cur = d.guess(d.me, sid) || {};
  let up = cur.g ?? thumbs[sid] ?? true;
  const sel = h('select', { 'aria-label': 'Kenen biisi', disabled: locked },
    h('option', { value: '' }, 'Kenen biisi?'),
    d.ids.filter(u => u !== d.me).map(u => h('option', { value: u }, d.name(u))));
  sel.value = cur.p || '';
  const btn = h('button', { type: 'button', class: 'thumb', disabled: locked });
  const paint = () => { btn.textContent = thumb(up); btn.setAttribute('aria-pressed', String(up)); btn.setAttribute('aria-label', up ? 'Hyvä biisi, vaihda huonoksi' : 'Huono biisi, vaihda hyväksi'); };
  const save = () => {
    thumbs[sid] = up;
    const v = sel.value ? { p: sel.value, g: up } : { g: up };
    api.set(`games/${code}/guesses/${d.me}/${sid}`, v).catch(fail);
  };
  sel.onchange = save;
  btn.onclick = () => { up = !up; paint(); save(); };
  paint();
  return h('div', { class: 'guess' }, sel, btn);
}
const songCard = s => h('div', { class: 'song' }, h('div', { class: 'a' }, s.a), h('div', { class: 't' }, s.t));
const playerList = (d, mark) => h('ul', { class: 'list' }, d.ids.map(u =>
  h('li', {}, h('span', { class: 'n' }, d.name(u), u === d.me ? ' (sinä)' : ''), h('span', { class: 'r' }, mark(u)))));

function draw() {
  if (!g || !g.meta) { section('gInfo', 'gone', () => h('p', {}, 'Peliä ei löydy.')); section('gMain', 'gone', () => []); section('gHost', 'gone', () => []); return; }
  const d = info();
  if (!d.P[d.me]) { section('gInfo', 'out', () => h('p', {}, 'Et ole tämän pelin pelaaja.')); section('gMain', 'out', () => []); section('gHost', 'out', () => []); return; }
  ({ lobby, play, review, score, end })[d.m.phase](d);
}

// 1. Aula: liittyminen ja biisien tallennus
function lobby(d) {
  const joined = d.ids.length, full = joined >= d.N;
  const ready = d.ids.filter(u => d.P[u].ready).length;
  const mine = !!d.P[d.me].ready;
  section('gInfo', JSON.stringify(['lobby', d.ids.map(u => [d.P[u].name, !!d.P[u].ready]), d.N]), () => [
    h('div', { class: 'paper' },
      h('div', { class: 'tag center', style: 'display:block' }, 'Pelikoodi'),
      h('div', { class: 'bigCode' }, code),
      h('p', { class: 'center', style: 'margin:4px 0 0' }, full ? 'Peli on täynnä.' : 'Anna koodi muille pelaajille.')),
    h('h2', {}, full ? `Valmiina ${ready} / ${d.N}` : `Liittyneet ${joined} / ${d.N}`),
    playerList(d, u => d.P[u].ready ? h('span', { class: 'ok' }, '✓ valmis') : full ? 'kirjoittaa…' : ''),
  ]);
  section('gMain', JSON.stringify(['lobby', full, mine]), () => {
    if (!full) return h('p', { class: 'wait' }, `Odotetaan pelaajia… (${d.N - joined} puuttuu)`);
    if (mine) return h('p', { class: 'wait' }, 'Biisisi on tallennettu. Odotetaan muita.');
    return songForm();
  });
  section('gHost', JSON.stringify(['lobby', d.host, full && ready === d.N]), () => !d.host ? [] : [
    h('span', { class: 'tag' }, 'Pelin johtaja'),
    h('button', { class: 'main', disabled: !(full && ready === d.N), onclick: e => startGame(d, e.target) },
      full && ready === d.N ? 'Käynnistä peli' : 'Käynnistä peli (odotetaan kaikkia)'),
  ]);
}
function songForm() {
  const ups = [true, true];
  const entry = i => {
    const b = h('button', { type: 'button', class: 'thumb' });
    const paint = () => { b.textContent = thumb(ups[i]) + (ups[i] ? ' Hyvä' : ' Huono'); b.setAttribute('aria-pressed', String(ups[i])); };
    b.onclick = () => { ups[i] = !ups[i]; paint(); }; paint();
    return h('fieldset', { class: 'entry' }, h('legend', {}, `${i + 1}. biisi`),
      h('label', {}, 'Esittäjä', h('input', { name: 'a' + i, autocapitalize: 'words', autocomplete: 'off', maxlength: 150 })),
      h('label', {}, 'Kappale', h('input', { name: 't' + i, autocomplete: 'off', maxlength: 150 })),
      h('div', { class: 'lbl' }, 'Onko biisi hyvä vai huono? (napauta vaihtaaksesi)'), b);
  };
  const f = h('form', { class: 'paper', autocomplete: 'off' },
    h('h2', {}, 'Kirjoita kaksi biisiä'),
    h('p', {}, 'Muut eivät näe biisejäsi. Tallennuksen jälkeen niitä ei voi muokata.'),
    entry(0), entry(1), h('button', { class: 'main' }, 'Tallenna biisit'));
  f.onsubmit = e => {
    e.preventDefault();
    const el = f.elements, songs = [];
    for (const i of [0, 1]) {
      const a = clean(el['a' + i].value), t = clean(el['t' + i].value);
      if (!a || !t) { say(`${i + 1}. biisistä puuttuu ${a ? 'kappale' : 'esittäjä'}.`); el[(a ? 't' : 'a') + i].focus(); return; }
      songs.push({ a, t, good: ups[i], owner: api.uid });
    }
    const txt = songs.map(s => `${thumb(s.good)} ${s.a} – ${s.t}`).join('\n');
    if (!confirm(`Tallennetaanko nämä? Niitä ei voi muokata jälkeenpäin.\n\n${txt}`)) return;
    guard(e.submitter, async () => {
      await api.update(`games/${code}`, {
        [`songs/${api.uid}_1`]: songs[0], [`songs/${api.uid}_2`]: songs[1], [`players/${api.uid}/ready`]: true,
      });
      say('');
    });
  };
  return f;
}
function shuffle(sids, S) {
  let a;
  for (let k = 0; k < 2000; k++) {
    a = sids.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
    if (a.every((x, i) => !i || S[x].owner !== S[a[i - 1]].owner)) break; // saman pelaajan biisit eivät peräkkäin
  }
  return a;
}
function startGame(d, btn) {
  guard(btn, () => api.update(`games/${code}/meta`, { phase: 'play', order: shuffle(Object.keys(d.S), d.S), cur: 0 }));
}

// 2. Soitto: yksi biisi kerrallaan, kaikki arvaavat
function play(d) {
  const cur = d.m.cur, sid = d.order[cur], total = d.order.length;
  const guessed = d.ids.filter(u => d.guess(u, sid)?.p).length, all = guessed === d.N;
  section('gInfo', JSON.stringify(['play', cur, guessed]), () => [
    h('div', { class: 'bar' }, h('span', { class: 'tag' }, `Biisi ${cur + 1} / ${total}`), h('span', { class: all ? 'ok' : '' }, `Arvannut ${guessed} / ${d.N}`)),
  ]);
  if (listOpen) section('gMain', JSON.stringify(['list', cur]), () => guessList(d, d.order.slice(0, cur + 1), false, 'Paljastetut biisit'));
  else section('gMain', JSON.stringify(['play', cur]), () => [
    h('div', { class: 'paper' }, songCard(d.S[sid]),
      h('div', { class: 'lbl', style: 'margin:14px 0 0' }, 'Kenen biisi ja hyvä vai huono?'), guessCtl(d, sid, false)),
    cur > 0 ? h('button', { onclick: () => { listOpen = true; built.gMain = null; draw(); }, style: 'width:100%' }, 'Omat arvaukset') : null,
  ]);
  const last = cur + 1 >= total;
  section('gHost', JSON.stringify(['play', d.host, cur, all]), () => !d.host ? [] : [
    h('span', { class: 'tag' }, 'Pelin johtaja'),
    h('button', { class: 'main', disabled: !all, onclick: e => {
      listOpen = false;
      guard(e.target, () => api.update(`games/${code}/meta`, last ? { phase: 'review' } : { cur: cur + 1 }));
    } }, !all ? 'Odotetaan arvauksia…' : last ? 'Kaikki soitettu: tarkistus' : 'Seuraava biisi'),
  ]);
}
function guessList(d, sids, locked, title) {
  return h('div', { class: 'paper' },
    h('h2', {}, title),
    sids.map((sid, i) => h('div', { class: 'item' },
      h('div', { class: 's' }, h('small', {}, `${d.order.indexOf(sid) + 1}. ${d.S[sid].a}`), d.S[sid].t),
      guessCtl(d, sid, locked))),
    listOpen ? h('button', { class: 'main', style: 'margin-top:16px', onclick: () => { listOpen = false; built.gMain = null; draw(); } }, 'Takaisin nykyiseen biisiin') : null);
}

// 3. Tarkistus ja lukitus
function review(d) {
  listOpen = false;
  const locked = d.ids.filter(u => d.P[u].locked).length, mine = !!d.P[d.me].locked;
  section('gInfo', JSON.stringify(['review', locked]), () => [
    h('h1', {}, 'Tarkista arvauksesi'),
    h('p', {}, `Voit vielä muuttaa arvauksia. Lukinneet ${locked} / ${d.N}.`),
  ]);
  section('gMain', JSON.stringify(['review', mine]), () => [
    guessList(d, d.order, mine, mine ? 'Lukitut arvauksesi' : 'Kaikki biisit'),
    mine ? h('p', { class: 'wait' }, 'Arvaukset lukittu. Odotetaan pisteenlaskua.')
      : h('button', { class: 'main', onclick: e => {
          const miss = d.order.filter(sid => !d.guess(d.me, sid)?.p).length;
          if (!confirm((miss ? `${miss} biisiltä puuttuu arvaus.\n` : '') + 'Lukitaanko arvaukset? Niitä ei voi enää muuttaa.')) return;
          guard(e.target, () => api.update(`games/${code}/players/${d.me}`, { locked: true }));
        } }, 'Lukitse arvaukset'),
  ]);
  const all = locked === d.N;
  section('gHost', JSON.stringify(['review', d.host, all]), () => !d.host ? [] : [
    h('span', { class: 'tag' }, 'Pelin johtaja'),
    h('button', { class: 'main', disabled: !all, onclick: e => guard(e.target, () => api.update(`games/${code}/meta`, { phase: 'score', rev: 0 })) },
      all ? 'Aloita pisteiden paljastus' : 'Odotetaan lukitsemista…'),
  ]);
}

// 4. Pisteiden paljastus biisi kerrallaan
const totalsBox = (d, rows, title) => h('div', { class: 'totals' }, h('div', { class: 'tag', style: 'color:#c9d5dc' }, title),
  h('ul', { class: 'list' }, rows.map(r => h('li', {}, h('span', { class: 'n' }, d.name(r.u)), h('span', { class: 'pts' }, r.p)))));
function score(d) {
  const rev = d.m.rev, sid = d.order[rev], s = d.S[sid], total = d.order.length;
  section('gInfo', JSON.stringify(['score', rev]), () => totalsBox(d, totals(d, rev), 'Yhteispisteet'));
  section('gMain', JSON.stringify(['score', rev]), () => h('div', { class: 'paper' },
    h('span', { class: 'tag' }, `Paljastus ${rev + 1} / ${total}`),
    songCard(s),
    h('div', { class: 'center who' }, `${d.name(s.owner)} ${thumb(s.good)}`),
    h('ul', { class: 'list', style: 'margin-top:14px' }, d.ids.filter(u => u !== s.owner).map(u => {
      const gs = d.guess(u, sid), p = points(gs, s);
      return h('li', {}, h('span', { class: 'n' }, d.name(u)),
        h('span', { class: 'r' }, gs?.p ? d.name(gs.p) : '–', ' ', gs ? thumb(gs.g) : ''),
        h('span', { class: 'pts' + (p ? ' ok' : '') }, `${p} p`));
    }))));
  const last = rev + 1 >= total;
  section('gHost', JSON.stringify(['score', d.host, rev]), () => !d.host ? [] : [
    h('span', { class: 'tag' }, 'Pelin johtaja'),
    h('button', { class: 'main', onclick: e => guard(e.target, () => api.update(`games/${code}/meta`, last ? { phase: 'end' } : { rev: rev + 1 })) },
      last ? 'Näytä lopputulos' : 'Paljasta seuraava'),
  ]);
}

// 5. Lopputulos
function end(d) {
  const t = totals(d, d.order.length - 1), top = t[0].p, winners = t.filter(r => r.p === top);
  section('gInfo', 'end', () => [
    h('div', { class: 'paper center' },
      h('span', { class: 'tag' }, winners.length > 1 ? 'Voittajat' : 'Voittaja'),
      h('div', { class: 'win' }, '🏆 ', winners.map(r => d.name(r.u)).join(' & ')),
      h('p', { style: 'margin:0' }, `${top} pistettä`)),
    totalsBox(d, t, 'Lopputulos'),
  ]);
  section('gMain', 'end', () => h('button', { class: 'main', style: 'margin-top:16px', onclick: () => { stop(); store.removeItem(CODE_KEY); show('vHome'); } }, 'Etusivulle'));
  section('gHost', 'end', () => []);
}

// Palaa keskeneräiseen peliin, jos laite oli sellaisessa
const saved = store.getItem(CODE_KEY);
if (saved) connect().then(() => enter(saved)).catch(e => { fail(e); show('vHome'); });
