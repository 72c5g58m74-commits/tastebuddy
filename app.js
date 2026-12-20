// TasteBuddy trial app: Firebase Auth (email link) + Firestore.
// Data model (kept deliberately small so the iOS app can use it as is):
//   users/{uid}                      name, home {name,country,lat,lon}, invite (code), createdAt
//   users/{uid}/places/{placeId}     name, city, country, addr, osm, lat, lon, note, createdAt, updatedAt
//   users/{uid}/buddies/{buddyUid}   invite (code used to connect), since
//   invites/{code}                   from (uid), name, createdAt
import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, sendSignInLinkToEmail, isSignInWithEmailLink, signInWithEmailLink, signOut } from 'firebase/auth';
import { getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, onSnapshot, writeBatch, serverTimestamp, connectFirestoreEmulator } from 'firebase/firestore';
import { connectAuthEmulator } from 'firebase/auth';
import CONFIG from './config.js';

const app = initializeApp(CONFIG);
const auth = getAuth(app);
const db = getFirestore(app);
if (location.hostname === 'localhost' && (() => { try { return localStorage.getItem('tb-emu') } catch (e) {} })()) {
  connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, 'localhost', 8080);
}

// ---------- helpers ----------
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2019']/g, '').toLowerCase().trim();
const store = { get: k => { try { return localStorage.getItem(k) } catch (e) { return null } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v) } catch (e) {} } };
const rid = (n = 10) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
const firstName = n => String(n || '').split(' ')[0] || 'Someone';
const PIN = `<svg viewBox="0 0 24 24" width="22" height="22"><path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7z" fill="#ea4335"/><circle cx="12" cy="9" r="2.6" fill="#fff"/></svg>`;
const LOCK = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const ppl = n => `<svg class="ppl" viewBox="0 0 ${n * 12 + 4} 22" width="${n * 12 + 4}" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">${Array.from({ length: n }, (_, i) => { const x = 8 + i * 12; return `<circle cx="${x}" cy="4" r="2.6"/><path d="M${x} 7v7M${x - 4} 10l4-2 4 2M${x} 14l-3 6M${x} 14l3 6"/>` }).join('')}</svg>`;
const I = {
  search: `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="6.5"/><path d="M15 15l6 6" stroke-linecap="round"/></svg>`,
  list: `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/></svg>`,
  cog: `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg>`,
  back: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="#2f6fe0" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>`
};

// ---------- OpenStreetMap search (Photon, made for search-as-you-type) ----------
const PH = 'https://photon.komoot.io/api/';
let phCtl;
async function photon(params) {
  phCtl?.abort(); phCtl = new AbortController();
  const u = new URL(PH); for (const [k, v] of Object.entries(params)) if (v != null) [].concat(v).forEach(x => u.searchParams.append(k, x));
  const r = await fetch(u, { signal: phCtl.signal }); if (!r.ok) throw new Error('search failed');
  return (await r.json()).features || [];
}
const CITY_TYPES = ['city', 'town', 'village', 'suburb', 'borough', 'municipality'];
async function searchCities(q) {
  const f = await photon({ q, limit: 12, lang: 'en', osm_tag: 'place' });
  const seen = new Set();
  return f.filter(x => CITY_TYPES.includes(x.properties.osm_value)).map(x => ({ name: x.properties.name, country: x.properties.country || '', region: x.properties.state || '', lat: x.geometry.coordinates[1], lon: x.geometry.coordinates[0] }))
    .filter(c => { const k = norm(c.name + c.country + c.region); if (seen.has(k)) return false; seen.add(k); return true }).slice(0, 6);
}
const FOOD = ['restaurant', 'cafe', 'pub', 'bar', 'fast_food', 'biergarten', 'food_court', 'ice_cream', 'bakery', 'deli', 'wine', 'confectionery', 'coffee'];
const pretty = v => ({ fast_food: 'Fast food', cafe: 'Café', ice_cream: 'Ice cream', food_court: 'Food court' }[v] || (v || '').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()));
async function searchPlaces(q, city) {
  const f = await photon({ q, limit: 15, lang: 'en', lat: city?.lat, lon: city?.lon, location_bias_scale: 0.6, zoom: 12 });
  const near = (a, b) => !b || Math.hypot((a.lat - b.lat) * 111, (a.lon - b.lon) * 111 * Math.cos(b.lat * Math.PI / 180)) < 40;
  return f.map(x => { const p = x.properties, [lon, lat] = x.geometry.coordinates; return { name: p.name, osm: p.osm_type && p.osm_id ? p.osm_type + p.osm_id : null, cat: pretty(p.osm_value), food: FOOD.includes(p.osm_value), addr: [p.housenumber && p.street ? (/United Kingdom|United States|Ireland|Canada|Australia|New Zealand/.test(p.country || '') ? p.housenumber + ' ' + p.street : p.street + ' ' + p.housenumber) : p.street, p.postcode].filter(Boolean).join(', '), city: p.city || p.town || p.village || p.district || p.county || '', country: p.country || '', lat, lon } })
    .filter(p => p.name && near(p, city) && p.cat !== 'City').sort((a, b) => b.food - a.food).slice(0, 7);
}

// only your best: a list holds at most this many places
const LIMIT = 50;
// ---------- state ----------
let uid = null, me = null;
const mine = new Map();          // placeId -> place
const buddies = new Map();       // uid -> {name, home, since}
const bplaces = new Map();       // uid -> Map(placeId -> place)
const unsubs = new Map();        // key -> unsubscribe
let stack = [{ v: 'home' }], tab = 'search', sheet = null, toastT, swallow = false;
let pendingInvite = new URLSearchParams(location.search).get('invite') || store.get('tb-invite');
if (pendingInvite) store.set('tb-invite', pendingInvite);

const keyOf = p => p.osm ? 'osm:' + p.osm : 'n:' + norm(p.name) + '|' + norm(p.city);
// every place known to me (mine + buddies'), grouped by real-world place
function allPlaces() {
  const m = new Map();
  const add = (owner, id, p) => { const k = keyOf(p); if (!m.has(k)) m.set(k, { key: k, name: p.name, city: p.city, country: p.country, addr: p.addr, lat: p.lat, lon: p.lon, recs: [] }); m.get(k).recs.push({ uid: owner, id, note: p.note, at: p.updatedAt }) };
  for (const [id, p] of mine) add(uid, id, p);
  for (const [b, ps] of bplaces) if (buddies.has(b)) for (const [id, p] of ps) add(b, id, p);
  return m;
}
const nameOf = u => u === uid ? 'You' : buddies.get(u)?.name || 'A buddy';
const myKeyed = () => { const m = new Map(); for (const [id, p] of mine) m.set(keyOf(p), id); return m };
const inCommon = b => { const mk = myKeyed(); let n = 0; for (const p of (bplaces.get(b) || new Map()).values()) if (mk.has(keyOf(p))) n++; return n };

// ---------- data listeners ----------
// a listener that retries: a new buddy link can take a moment to reach the server, so the first read may be refused
function listen(key, ref, fn, tries = 0) {
  if (unsubs.has(key)) return;
  unsubs.set(key, onSnapshot(ref, fn, e => { unsubs.delete(key); if (tries < 6 && uid) setTimeout(() => listen(key, ref, fn, tries + 1), 800 * (tries + 1)); else console.warn(key, e.message) }));
}
function stopAll() { for (const u of unsubs.values()) u(); unsubs.clear(); mine.clear(); buddies.clear(); bplaces.clear() }
function startData() {
  listen('me', doc(db, 'users', uid), s => { if (s.exists()) { me = s.data(); rerender() } });
  listen('mine', collection(db, 'users', uid, 'places'), s => { mine.clear(); s.forEach(d => mine.set(d.id, d.data())); rerender() });
  listen('buddies', collection(db, 'users', uid, 'buddies'), s => {
    const now = new Set(); s.forEach(d => now.add(d.id));
    for (const b of [...buddies.keys()]) if (!now.has(b)) { buddies.delete(b); bplaces.delete(b); for (const k of ['u:' + b, 'p:' + b]) { unsubs.get(k)?.(); unsubs.delete(k) } }
    s.forEach(d => {
      const b = d.id; if (!buddies.has(b)) buddies.set(b, { name: '', since: d.data().since });
      listen('u:' + b, doc(db, 'users', b), us => { if (us.exists()) { Object.assign(buddies.get(b) || {}, { name: us.data().name, home: us.data().home }); rerender() } });
      listen('p:' + b, collection(db, 'users', b, 'places'), ps => { const m = new Map(); ps.forEach(x => m.set(x.id, x.data())); bplaces.set(b, m); rerender() });
    });
    rerender();
  });
}
let rr; function rerender() { clearTimeout(rr); rr = setTimeout(() => { const v = stack[stack.length - 1]?.v; if (['add', 'welcome', 'settings', 'invite', 'signin', 'sent', 'confirmEmail'].includes(v)) return; if (stack[stack.length - 1]?.edit) return; if (!document.querySelector('.body input:focus,.body textarea:focus,.sheet')) render(true) }, 60) }

// ---------- auth ----------
async function finishLinkSignIn() {
  if (!isSignInWithEmailLink(auth, location.href)) return;
  let email = store.get('tb-email');
  if (!email) { view({ v: 'confirmEmail' }); return 'wait' }
  try { await signInWithEmailLink(auth, email, location.href); store.set('tb-email', null) }
  catch (e) { toast('That sign-in link has expired or was already used. Please ask for a new one.') }
  history.replaceState(null, '', location.pathname);
}
onAuthStateChanged(auth, async user => {
  stopAll();
  if (!user) { uid = me = null; stack = [{ v: 'signin' }]; render(); return }
  uid = user.uid;
  let s; try { s = await getDoc(doc(db, 'users', uid)) } catch (e) { $('body').innerHTML = `<div class="empty">Could not reach the database. Check your connection and reload.</div>`; return }
  if (!s.exists()) { me = null; stack = [{ v: 'welcome' }]; render(); return }
  me = s.data(); startData();
  stack = pendingInvite ? [{ v: 'home' }, { v: 'invite', code: pendingInvite }] : [{ v: 'home' }]; tab = 'search'; render();
});

// ---------- views ----------
const V = {
  signin() {
    return `<form class="auth" id="si"><h2>Find good places through friends</h2><p>Sign in with your email. We send you a link, no password needed.</p>
    <input id="si-email" type="email" autocomplete="email" placeholder="you@example.com" aria-label="Email" required>
    <button class="btn p">Send me a sign-in link</button><div class="err" id="si-err"></div>
    ${pendingInvite ? '<p class="small">You were invited by a friend. Sign in and you will be connected.</p>' : ''}
    <p class="small">Open the link on this same device and browser.</p></form>`;
  },
  sent({ email }) { return `<div class="auth"><h2>Check your email</h2><p>We sent a sign-in link to <b>${esc(email)}</b>. Open it on this device to continue.</p><p class="small">Nothing there? Check spam, or <button class="lnk" data-a="go-signin" style="border:0;background:none;color:#2f6fe0;padding:0">try again</button>.</p></div>` },
  confirmEmail() { return `<form class="auth" id="ce"><h2>Confirm your email</h2><p>You opened the link in a different browser. Type your email once more to finish signing in.</p><input id="ce-email" type="email" required placeholder="you@example.com"><button class="btn p">Sign in</button></form>` },
  welcome() {
    return `<form class="auth" id="wf"><h2>Welcome!</h2><p>Two things so your buddies know who you are.</p>
    <label class="small">Your name<input id="w-name" required autocomplete="name" placeholder="First and last name"></label>
    <label class="small">Home city<input id="w-city" required autocomplete="off" placeholder="Start typing your city"></label>
    <div class="res" id="w-res"></div><div class="err" id="w-err"></div>
    <button class="btn p">Start</button></form>`;
  },
  invite({ code }) { return `<div class="auth" id="inv-box"><h2>Checking your invite\u2026</h2><p><span class="spin"></span></p></div>` },
  home() {
    return `<div class="hero" style="padding-top:60px"><h2>Where are you eating?</h2><p style="margin:0;color:var(--mute)">Search a city or a place</p>
    <form class="search" id="sf"><input id="q" placeholder="where?" autocomplete="off" aria-label="City or place"><button class="ib" aria-label="Search">${I.search}</button></form>
    <div class="sugg" id="sugg">${suggestions('')}</div>
    ${!buddies.size ? `<div class="priv" style="text-align:left">${ppl(2)}<span>You have no buddies yet. Invite a few friends from the Buddies tab to see their places here.</span></div>` : ''}</div>`;
  },
  city({ city }) {
    const ps = [...allPlaces().values()].filter(p => norm(p.city) === norm(city));
    const srt = (a, b) => b.recs.length - a.recs.length || a.name.localeCompare(b.name);
    const row = p => { const r = p.recs.find(x => x.uid !== uid) || p.recs[0]; const n = p.recs.length;
      return `<button class="row" data-a="place" data-k="${esc(p.key)}"><span class="t"><b>${esc(p.name)}</b><p>${esc(r.note)}</p><p style="font-size:12px">${esc(r.uid === uid ? 'You' : firstName(nameOf(r.uid)))}${n > 1 ? ` and ${n - 1} other${n > 2 ? 's' : ''}` : ''}</p></span><span class="chev">\u203A</span></button>` };
    return `<div class="city" style="padding-top:18px"><h2>${esc(city.toLowerCase())}</h2><div>${ps.length} place${ps.length === 1 ? '' : 's'}</div></div>
    ${ps.length ? `<div class="lh" style="padding:6px 16px">From your buddies \u00B7 ${ps.length}</div><div class="list">${ps.sort(srt).map(row).join('')}</div>` : `<div class="empty">None of your buddies has a place in ${esc(city)} yet.</div>`}`;
  },
  place({ key, edit }) {
    const p = allPlaces().get(key); if (!p) return '<div class="empty">This place is no longer on anyone\u2019s list.</div>';
    const mineId = myKeyed().get(key); const m = mineId && mine.get(mineId);
    const q = encodeURIComponent([p.name, p.addr, p.city].filter(Boolean).join(' '));
    const others = p.recs.filter(r => r.uid !== uid);
    const own = !m ? '' : edit
      ? `<form class="f rev" id="ef" style="padding:14px 16px"><b>Edit your entry</b>
         <label>Name<input id="e-name" value="${esc(m.name)}" maxlength="200" required></label>
         <label>Why do you love it<textarea id="e-note" maxlength="500" required style="min-height:160px">${esc(m.note)}</textarea></label>
         <div class="err" id="e-err"></div>
         <div class="two"><button type="button" class="btn" data-a="canceledit">Cancel</button><button class="btn p">Save changes</button></div>
         <button type="button" class="btn danger" data-a="delhere" data-k="${esc(mineId)}" style="justify-content:center">Remove from my list</button></form>`
      : `<div class="rev"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><b>You</b><button class="btn" data-a="startedit" style="min-height:36px;padding:4px 14px">Edit</button></div><p>${esc(m.note)}</p></div>`;
    return `<div class="place" style="padding-top:18px"><div class="big">${PIN.replace(/22/g, '54')}</div><h2>${esc(p.name)}</h2><div style="color:var(--mute)">${esc([p.addr, p.city].filter(Boolean).join(', '))}</div>
    <div class="acts"><a class="btn" href="https://www.google.com/maps/search/?api=1&query=${q}" target="_blank" rel="noopener">Google Maps</a>
    ${mineId ? `<button class="btn ok" data-a="startedit">\u2713 In your list</button>` : `<button class="btn p" data-a="addmine" data-k="${esc(key)}">+ Add to my list</button>`}</div></div>
    <div class="list">${own}${others.map(r => `<div class="rev"><b>${esc(nameOf(r.uid))}</b><p>${esc(r.note)}</p><button class="lnk" data-a="buddy" data-k="${esc(r.uid)}">${esc(firstName(nameOf(r.uid)))}\u2019s list (${bplaces.get(r.uid)?.size || 0})</button></div>`).join('')}</div>`;
  },
  buddies() {
    const bs = [...buddies.entries()].sort((a, b) => (a[1].name || '').localeCompare(b[1].name || ''));
    return `<div class="bar"><span class="sec" style="padding:0;font-size:16px;color:var(--ink)">My buddies \u00B7 ${bs.length}</span><button class="plus" data-a="invite" aria-label="Invite a friend">+</button></div>
    <div class="list">${bs.map(([b, x]) => `<button class="row" data-a="buddy" data-k="${esc(b)}"><span class="t"><b>${esc(x.name || '\u2026')} <span style="font-weight:400;color:var(--mute)">(${bplaces.get(b)?.size || 0})</span></b><p>${esc(x.home?.name || '')}${x.home?.country ? ', ' + esc(x.home.country) : ''}</p></span><span class="common">${inCommon(b)}<small>in common</small></span></button>`).join('') || `<div class="empty">No buddies yet. Tap + to invite a friend.</div>`}</div>`;
  },
  buddy({ k }) {
    const x = buddies.get(k); if (!x) return '<div class="empty">Not connected</div>';
    const mk = myKeyed(); const ps = [...(bplaces.get(k) || new Map()).entries()];
    const both = ps.filter(([, p]) => mk.has(keyOf(p)));
    const home = me?.home?.name;
    ps.sort((a, b) => (norm(b[1].city) === norm(home)) - (norm(a[1].city) === norm(home)) || a[1].city.localeCompare(b[1].city) || a[1].name.localeCompare(b[1].name));
    return `<div class="who"><h2>${esc(x.name)}</h2><div class="sub">${esc(x.home?.name || '')} \u00B7 ${ps.length} places</div><div class="small" style="color:var(--mute);margin-top:6px">Your buddy</div></div>
    <div class="both"><b>You both love these places</b><span>${both.length ? both.map(([, p]) => esc(p.name + ', ' + p.city)).join('<br>') : 'Nothing in common yet'}</span></div>
    <div class="sec">${esc(firstName(x.name))}\u2019s list</div>
    <div class="list">${ps.map(([, p]) => `<button class="row" data-a="place" data-k="${esc(keyOf(p))}"><span class="t"><b>${esc(p.name)}, ${esc(p.city)}</b><p>${esc(p.note)}</p></span><span class="chev">\u203A</span></button>`).join('') || '<div class="empty">No places yet.</div>'}</div>
    <p style="text-align:center;padding:16px"><button class="btn danger" data-a="unbuddy" data-k="${esc(k)}">Remove buddy</button></p>`;
  },
  list() {
    const lv = store.get('tb-lview') === 'city' ? 'city' : 'abc', home = me?.home?.name || '';
    const ps = [...mine.entries()];
    const head = `<div class="bar"><div class="seg" role="group" aria-label="View">${[['abc', 'A\u2013Z'], ['city', 'City']].map(([k, l]) => `<button class="${lv === k ? 'on' : ''}" data-a="lview" data-k="${k}" style="min-width:76px;justify-content:center">${l}</button>`).join('')}</div><button class="plus" data-a="go" data-k="add" aria-label="Add a place">+</button></div>`;
    const meter = `<div class="meter"><span>${ps.length} of ${LIMIT} places</span><i><b style="width:${Math.min(100, ps.length / LIMIT * 100)}%"></b></i></div>`;
    if (!ps.length) return head + meter + '<div class="empty">Your list is empty. Tap + to add your first place. Only your best: there is room for ' + LIMIT + '.</div>';
    if (lv === 'city') {
      const cs = {}; for (const [, p] of ps) cs[p.city] = (cs[p.city] || 0) + 1;
      const names = Object.keys(cs).sort((a, b) => (norm(b) === norm(home)) - (norm(a) === norm(home)) || a.localeCompare(b));
      return head + meter + `<div class="sec">${names.length} cities</div><div class="list">${names.map(c => `<button class="row" data-a="mycity" data-k="${esc(c)}"><span class="t"><b>${esc(c)}${norm(c) === norm(home) ? ' <span class="home">Home</span>' : ''}</b></span><span class="cnt">${cs[c]}</span><span class="chev">\u203A</span></button>`).join('')}</div>`;
    }
    ps.sort((a, b) => norm(a[1].name).localeCompare(norm(b[1].name), undefined, { numeric: true }));
    const L = p => { const c = norm(p.name)[0]?.toUpperCase() || '#'; return /[A-Z]/.test(c) ? c : '#' };
    const groups = {}; for (const e of ps) (groups[L(e[1])] ??= []).push(e);
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'.split('');
    return head + meter + `<div class="abcwrap"><div class="list">${Object.keys(groups).map(l => `<div class="lh" id="lh-${l === '#' ? 'num' : l}">${l}</div>` + groups[l].map(([id, p]) => `<div class="swr"><button class="bin" data-a="del" data-k="${esc(id)}" aria-label="Delete ${esc(p.name)}"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg><span>Delete</span></button><button class="row" data-a="place" data-k="${esc(keyOf(p))}"><span class="t"><b>${esc(p.name)}</b><p>${esc(p.city)} \u00B7 ${esc(p.note)}</p></span><span class="chev">\u203A</span></button></div>`).join('')).join('')}</div>
    <div class="idx" id="idx" aria-label="Jump to letter">${letters.map(l => `<span data-l="${l}" class="${groups[l] ? '' : 'off'}">${l}</span>`).join('')}</div></div>
    <p class="small" style="color:var(--mute);text-align:center;padding:10px">Swipe a place left to delete it</p>`;
  },
  mycity({ city }) {
    const ps = [...mine.entries()].filter(([, p]) => p.city === city).sort((a, b) => norm(a[1].name).localeCompare(norm(b[1].name), undefined, { numeric: true }));
    return `<div class="city"><h2>${esc(city.toLowerCase())}</h2><div>${ps.length} place${ps.length === 1 ? '' : 's'} in my list</div></div>
    <div class="list">${ps.map(([id, p]) => `<div class="swr"><button class="bin" data-a="del" data-k="${esc(id)}" aria-label="Delete ${esc(p.name)}"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg><span>Delete</span></button><button class="row" data-a="place" data-k="${esc(keyOf(p))}"><span class="t"><b>${esc(p.name)}</b><p>${esc(p.note)}</p></span><span class="chev">\u203A</span></button></div>`).join('') || '<div class="empty">No places left here.</div>'}</div><p class="small" style="color:var(--mute);text-align:center;padding:10px">Swipe a place left to delete it</p>`;
  },
  add() {
    return `<div class="addv"><div class="sec" style="font-size:20px;color:var(--ink)">Add a place</div>
    <form class="f" id="af" novalidate>
    <label>City<input id="a-city" required autocomplete="off" placeholder="Start typing a city" value="${esc(me?.home?.name || '')}"></label>
    <div class="res" id="a-cres"></div>
    <label>Name<span class="search" style="padding-left:12px">${I.search}<input id="a-name" required autocomplete="off" placeholder="Start typing the name" style="padding-left:8px"></span></label>
    <div class="res" id="a-res" role="listbox"></div>
    <div id="a-card"></div>
    <label class="why">Why do you love it<textarea id="a-desc" maxlength="500" required placeholder="\u2022 What to eat?&#10;\u2022 When to go?"></textarea></label>
    <div class="count" id="a-count"></div>
    <div class="err" id="a-err"></div>
    <button id="a-go" class="btn p" style="justify-content:center">Add</button>
    </form></div>`;
  },
  settings() {
    return `<div class="pad set">
    <h3 style="margin-top:4px">Account</h3>
    <form class="f" style="padding:0" id="sf2">
    <label>Name<input id="s-name" value="${esc(me?.name)}"></label>
    <label>Home city<input id="s-home" autocomplete="off" value="${esc(me?.home?.name || '')}"></label>
    <div class="res" id="s-res"></div>
    <label>Email<input value="${esc(auth.currentUser?.email || '')}" disabled></label>
    <button class="btn p" style="justify-content:center">Save</button>
    </form>
    <h3>Who can see me?</h3>
    <p class="small" style="color:var(--mute);margin:0">Only your buddies see your name and your list. In this trial there is no +1 or World yet.</p>
    <h3>Your data</h3>
    <div class="acts" style="justify-content:flex-start"><button class="btn" data-a="export">Download my data</button><button class="btn" data-a="signout">Sign out</button></div>
    </div>`;
  },
  info() {
    const pts = ['Treat it as <em>your</em> list of places you\u2019ve eaten you don\u2019t want to forget', 'No rankings or stars or thumbs or leaderboards or messages or notifications', 'No access to your contacts, the bare minimum of information stored to make the app work', 'No plans to make money, or subscriptions. Just help you get away from the masses and enjoy some good food', 'All you get is 50 places. Keeps you honest', 'Nobody can find you, or search you or view your list unless you have invited them to be part of your buddy list'];
    return `<div class="pad info"><h2 style="margin:0 0 12px;font-size:26px">The basics of TasteBuddy</h2>
    <ol style="padding-left:22px;margin:0 0 18px;display:grid;gap:8px">${pts.map(p => `<li>${p}</li>`).join('')}</ol>
    <p>Do the current top three of the music charts match your favorite three songs? What about the movies? Or books? Do you enjoy showing up at a place in a city you\u2019re visiting only to find lots of random people who read the same review or saw the same list?</p>
    <p>What you like and enjoy is not about what most people like, it\u2019s all about <em>context</em>. When you go to a city a friend of yours lived in, do you ask the friend where to eat or do you start searching and then try to tell the difference between 4.3, 4.6 and 4.8 stars while counting the number of reviews?</p>
    <p>All you want is a recommendation you trust, one that is likely to match your taste. Where better to start than your friends, or maybe their friends? And if that doesn\u2019t work, what about someone you don\u2019t know, but happens to have chosen one of your places as one of their top 50 in the world? Surely, that\u2019s much better than 4.4 stars.</p>
    <p><b>Enjoy!</b></p></div>`;
  }
};

function suggestions(q) {
  q = norm(q); const home = me?.home?.name || '';
  const cities = {}; for (const p of allPlaces().values()) cities[p.city] = (cities[p.city] || 0) + 1;
  let cs = Object.keys(cities).filter(c => !q || norm(c).includes(q)).sort((a, b) => (norm(b) === norm(home)) - (norm(a) === norm(home)) || cities[b] - cities[a]);
  const ps = q ? [...allPlaces().values()].filter(p => norm(p.name).includes(q)).slice(0, 4) : [];
  const out = cs.slice(0, 6).map(c => `<button data-a="city" data-k="${esc(c)}"><b>${esc(c)}</b> <small>${cities[c]} place${cities[c] > 1 ? 's' : ''}</small></button>`).concat(ps.map(p => `<button data-a="place" data-k="${esc(p.key)}"><b>${esc(p.name)}</b> <small>${esc(p.city)} \u00B7 place</small></button>`));
  return out.join('') || `<div class="empty" style="padding:14px">${q ? 'None of your buddies has a place matching that yet.' : 'Cities will appear here once you and your buddies add places.'}</div>`;
}

// ---------- render ----------
const ROOT = { search: 'home', list: 'list', buddies: 'buddies' };
const NOTABS = ['signin', 'sent', 'confirmEmail', 'welcome'];
function view(s) { stack = [s]; render() }
function render(keep) {
  $('idx')?.remove();
  const cur = stack[stack.length - 1]; const b = $('body'); const st = b.scrollTop;
  b.innerHTML = V[cur.v](cur);
  b.scrollTop = keep ? st : 0;
  const bare = NOTABS.includes(cur.v);
  $('left').innerHTML = bare ? '' : stack.length > 1 ? `<button class="ib" data-a="back" aria-label="Back">${I.back}</button>` : `<button class="ib" data-a="go" data-k="settings" aria-label="Settings">${I.cog}</button>`;
  $('tabs').innerHTML = bare ? '' : [['search', I.search, 'Search'], ['list', I.list, 'My list'], ['buddies', ppl(3), 'Buddies']].map(([k, ic, l]) => `<button data-a="tab" data-k="${k}" class="${tab === k ? 'on' : ''}">${ic}<span>${l}</span></button>`).join('');
  $('info').style.visibility = bare ? 'hidden' : '';
  bindView(cur);
}
const go = s => { stack.push(s); render() };
function toast(t, undo) {
  document.querySelector('.toast')?.remove();
  $('phone').insertAdjacentHTML('beforeend', `<div class="toast">${esc(t)}${undo ? ' <button class="undo">Undo</button>' : ''}</div>`);
  if (undo) document.querySelector('.toast .undo').onclick = () => { document.querySelector('.toast')?.remove(); undo() };
  clearTimeout(toastT); toastT = setTimeout(() => document.querySelector('.toast')?.remove(), undo ? 5000 : 2600);
}
function openSheet(html) { closeSheet(); sheet = true; $('phone').insertAdjacentHTML('beforeend', `<div class="sheet" id="sheet"><div>${html}</div></div>`) }
function closeSheet() { sheet = null; $('sheet')?.remove() }

// a city field with OpenStreetMap suggestions; calls onPick({name,country,lat,lon})
function cityField(inputId, resId, onPick, onType) {
  const inp = $(inputId), box = $(resId); let t, list = [];
  inp.addEventListener('input', () => { onType?.(); clearTimeout(t); const q = inp.value.trim(); if (q.length < 2) { box.innerHTML = ''; return }
    t = setTimeout(async () => { try { list = await searchCities(q) } catch (e) { if (e.name !== 'AbortError') box.innerHTML = '<div class="else">Search is unavailable right now</div>'; return }
      box.innerHTML = list.map((c, i) => `<button type="button" class="hit" data-i="${i}"><span class="pin">${PIN}</span><span class="t"><b>${esc(c.name)}</b><small>${esc([c.region, c.country].filter(Boolean).join(', '))}</small></span></button>`).join('') + (list.length ? '<div class="osm">Search by <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a></div>' : '') }, 300) });
  box.addEventListener('click', e => { const h = e.target.closest('.hit'); if (!h) return; const c = list[+h.dataset.i]; inp.value = c.name; box.innerHTML = ''; onPick(c) });
}

function bindView(cur) {
  if (cur.v === 'signin') $('si').addEventListener('submit', async e => {
    e.preventDefault(); const email = $('si-email').value.trim(); if (!/^\S+@\S+\.\S+$/.test(email)) { $('si-err').textContent = 'Please enter your email address.'; return }
    const btn = e.target.querySelector('button'); btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
    try { await sendSignInLinkToEmail(auth, email, { url: location.origin + location.pathname, handleCodeInApp: true }); store.set('tb-email', email); view({ v: 'sent', email }) }
    catch (err) { btn.disabled = false; btn.textContent = 'Send me a sign-in link'; $('si-err').textContent = 'Could not send the link: ' + (err.code || err.message) }
  });
  if (cur.v === 'confirmEmail') $('ce').addEventListener('submit', async e => { e.preventDefault(); store.set('tb-email', $('ce-email').value.trim()); await finishLinkSignIn() });
  if (cur.v === 'welcome') {
    let home = null; cityField('w-city', 'w-res', c => home = c, () => home = null);
    $('wf').addEventListener('submit', async e => {
      e.preventDefault(); const name = $('w-name').value.trim();
      if (!name) { $('w-err').textContent = 'Please add your name.'; return }
      if (!home) { $('w-err').textContent = 'Please pick your home city from the suggestions.'; return }
      const code = rid(); const b = writeBatch(db);
      b.set(doc(db, 'users', uid), { name, home, invite: code, createdAt: serverTimestamp() });
      b.set(doc(db, 'invites', code), { from: uid, name, createdAt: serverTimestamp() });
      try { await b.commit(); me = { name, home, invite: code }; startData(); stack = pendingInvite ? [{ v: 'home' }, { v: 'invite', code: pendingInvite }] : [{ v: 'home' }]; render() }
      catch (err) { $('w-err').textContent = 'Could not save: ' + err.message }
    });
  }
  if (cur.v === 'invite') checkInvite(cur.code);
  if (cur.v === 'home') {
    const q = $('q'); q.addEventListener('input', () => { $('sugg').innerHTML = suggestions(q.value) });
    $('sf').addEventListener('submit', e => { e.preventDefault(); const v = norm(q.value); if (!v) return;
      const all = [...allPlaces().values()]; const c = all.find(p => norm(p.city).startsWith(v)); const p = all.find(p => norm(p.name).includes(v));
      if (c) go({ v: 'city', city: c.city }); else if (p) go({ v: 'place', key: p.key }); else go({ v: 'city', city: q.value.trim() }) });
  }
  if (cur.v === 'place' && cur.edit && $('ef')) $('ef').addEventListener('submit', async e => {
    e.preventDefault(); const id = myKeyed().get(cur.key); const name = $('e-name').value.trim(), note = $('e-note').value.trim();
    if (!name || !note) { $('e-err').textContent = 'Name and description can’t be empty.'; return }
    const old = mine.get(id); const upd = { note, updatedAt: serverTimestamp() }; if (name !== old.name) upd.name = name;
    try { await updateDoc(doc(db, 'users', uid, 'places', id), upd); const nk = keyOf({ ...old, name }); stack[stack.length - 1] = { v: 'place', key: nk }; render(true); toast('Changes saved') }
    catch (err) { $('e-err').textContent = 'Could not save: ' + err.message }
  });
  if (cur.v === 'add') bindAdd();
  if ((cur.v === 'list' && $('idx')) || cur.v === 'mycity') bindList();
  if (cur.v === 'settings') {
    let home = me?.home; cityField('s-home', 's-res', c => home = c, () => home = null);
    $('sf2').addEventListener('submit', async e => { e.preventDefault(); const name = $('s-name').value.trim(); if (!name) return;
      if (!home) { toast('Pick your home city from the suggestions'); return }
      await updateDoc(doc(db, 'users', uid), { name, home }); if (me.invite) await setDoc(doc(db, 'invites', me.invite), { from: uid, name, createdAt: serverTimestamp() }); toast('Saved') });
  }
}

async function checkInvite(code) {
  const box = $('inv-box'); const done = () => { pendingInvite = null; store.set('tb-invite', null); history.replaceState(null, '', location.pathname) };
  let s; try { s = await getDoc(doc(db, 'invites', code)) } catch (e) { s = null }
  if (!s?.exists()) { done(); box.innerHTML = `<h2>Invite not found</h2><p>This invite link doesn\u2019t work any more. Ask your friend for a new one.</p><button class="btn" data-a="back">OK</button>`; return }
  const inv = s.data();
  if (inv.from === uid) { done(); box.innerHTML = `<h2>That\u2019s your own invite</h2><p>Send this link to a friend instead.</p><button class="btn" data-a="back">OK</button>`; return }
  if (buddies.has(inv.from)) { done(); box.innerHTML = `<h2>Already buddies</h2><p>You and ${esc(inv.name)} are already connected.</p><button class="btn" data-a="back">OK</button>`; return }
  box.innerHTML = `<h2>${esc(inv.name)} invited you</h2><p>Become buddies to see each other\u2019s places. Only buddies see your list.</p>
   <button class="btn p" id="inv-yes">Become buddies</button><button class="btn" id="inv-no">Not now</button>`;
  $('inv-no').onclick = () => { done(); stack.pop(); render() };
  $('inv-yes').onclick = async () => {
    const b = writeBatch(db), since = serverTimestamp();
    b.set(doc(db, 'users', uid, 'buddies', inv.from), { invite: code, since });
    b.set(doc(db, 'users', inv.from, 'buddies', uid), { invite: code, since });
    try { await b.commit(); done(); stack = [{ v: 'buddies' }]; tab = 'buddies'; render(); toast('You and ' + firstName(inv.name) + ' are now buddies') }
    catch (e) { toast('Could not connect: ' + e.message) }
  };
}

function bindAdd() {
  const d = $('a-desc'), c = $('a-count'); const upd = () => { const n = 500 - d.value.length; c.textContent = n < 100 ? n + ' characters left' : ''; c.classList.toggle('low', n < 20) }; d.addEventListener('input', upd); upd();
  let city = me?.home || null, picked = null, confirmed = false, query = '', hits = [], t;
  const clearPick = () => { picked = null; confirmed = false; $('a-card').innerHTML = ''; $('a-err').textContent = '' };
  cityField('a-city', 'a-cres', x => { city = x; clearPick(); $('a-name').focus() }, () => { city = null; clearPick() });
  const showRes = () => {
    const q = $('a-name').value.trim(); const box = $('a-res'); clearTimeout(t);
    if (picked || confirmed || q.length < 2) { box.innerHTML = ''; return }
    t = setTimeout(async () => {
      box.innerHTML = '<div class="else"><span class="spin"></span> Searching\u2026</div>';
      try { hits = await searchPlaces(q, city) } catch (e) { if (e.name === 'AbortError') return; hits = [] }
      const known = allPlaces();
      box.innerHTML = hits.map((p, i) => { const k = known.get(keyOf(p)); return `<button type="button" class="hit" data-i="${i}"><span class="pin">${PIN}</span><span class="t"><b>${esc(p.name)}</b><small>${esc(p.cat)}${p.addr ? ' \u00B7 ' + esc(p.addr) : ''}${p.city ? ', ' + esc(p.city) : ''}</small>${k ? `<em>On TasteBuddy \u00B7 ${k.recs.length} recommendation${k.recs.length > 1 ? 's' : ''}</em>` : ''}</span></button>` }).join('')
        + `<button type="button" class="hit man" data-i="-1"><span class="pin">+</span><span class="t"><b>Add \u201C${esc(q)}\u201D as a new place</b><small>Not in the list? Use the name as you typed it</small></span></button><div class="osm">Search by <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a></div>`;
    }, 350);
  };
  $('a-name').addEventListener('input', () => { if ((picked || confirmed) && $('a-name').value !== picked?.name) clearPick(); showRes() });
  $('a-res').addEventListener('click', e => {
    const h = e.target.closest('.hit'); if (!h) return; const i = +h.dataset.i;
    if (i < 0) { clearPick(); confirmed = true; $('a-res').innerHTML = ''; $('a-card').innerHTML = '<div class="okline">\u2713 New place, added without an address</div>'; d.focus(); return }
    const p = hits[i]; query = $('a-name').value; picked = p; confirmed = false; $('a-res').innerHTML = ''; $('a-name').value = p.name;
    const k = allPlaces().get(keyOf(p)); const myId = myKeyed().get(keyOf(p));
    const mq = encodeURIComponent([p.name, p.addr, p.city].filter(Boolean).join(' '));
    $('a-card').innerHTML = `<div class="pcard big2"><div class="t"><div style="display:flex;gap:10px;align-items:center"><span class="ico">${PIN}</span><span><b style="font-size:19px">${esc(p.name)}</b><br><small>${esc(p.cat)}</small></span></div>
      <dl><dt>Address</dt><dd>${esc(p.addr || 'No street address on the map')}<br>${esc([p.city, p.country].filter(Boolean).join(', '))}</dd>
      <dt>On TasteBuddy</dt><dd>${myId ? 'Already in your list.' : k ? esc(k.recs.map(r => firstName(nameOf(r.uid))).join(', ')) + ' recommend' + (k.recs.length > 1 ? '' : 's') + ' it.' : 'New to TasteBuddy. You\u2019d be the first of your buddies.'}</dd></dl>
      <a href="https://www.google.com/maps/search/?api=1&query=${mq}" target="_blank" rel="noopener" class="maplink">Open in Google Maps \u2197</a>
      <div class="two"><button type="button" class="btn" id="a-no">Not the one</button><button type="button" class="btn p" id="a-yes">That\u2019s it</button></div></div></div>`;
    $('a-no').onclick = () => { clearPick(); $('a-name').value = query; $('a-name').focus(); showRes() };
    $('a-yes').onclick = () => { confirmed = true; $('a-err').textContent = ''; $('a-card').innerHTML = `<div class="okline">\u2713 ${esc([p.addr, p.city].filter(Boolean).join(', '))}</div>`;
      if (myId) { d.value = mine.get(myId).note; upd(); $('a-go').textContent = 'Save my note' } d.focus() };
    $('a-card').scrollIntoView({ block: 'nearest' });
  });
  $('af').addEventListener('submit', async e => {
    e.preventDefault();
    if (picked && !confirmed) { $('a-err').textContent = 'Tap \u201CThat\u2019s it\u201D or \u201CNot the one\u201D first.'; return }
    const name = $('a-name').value.trim(), note = d.value.trim();
    const cityName = picked?.city || city?.name || $('a-city').value.trim();
    const miss = [[cityName, 'city'], [name, 'name'], [note, 'why you love it']].filter(x => !x[0]).map(x => x[1]);
    if (miss.length) { $('a-err').textContent = 'Please add the ' + miss.join(', ') + '.'; return }
    const data = picked && confirmed ? { name: picked.name, city: picked.city || cityName, country: picked.country || city?.country || '', addr: picked.addr || '', osm: picked.osm, lat: picked.lat, lon: picked.lon }
      : { name, city: cityName, country: city?.country || '', addr: '', osm: null, lat: city?.lat ?? null, lon: city?.lon ?? null };
    const myId = myKeyed().get(keyOf(data));
    if (!myId && mine.size >= LIMIT) { listFull(); return }
    const btn = $('a-go'); btn.disabled = true;
    try {
      if (myId) await updateDoc(doc(db, 'users', uid, 'places', myId), { note, updatedAt: serverTimestamp() });
      else await setDoc(doc(db, 'users', uid, 'places', rid(12)), { ...data, note, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      tab = 'list'; stack = [{ v: 'list' }]; render(); toast(myId ? 'Note saved' : 'Added to your list');
    } catch (err) { btn.disabled = false; $('a-err').textContent = 'Could not save: ' + err.message }
  });
}

function bindList() {
  const body = $('body'); let open = null, drag = null;
  const setX = (w, x, anim) => { const r = w.querySelector('.row'); r.style.transition = anim ? 'transform .18s' : 'none'; r.style.transform = x ? `translateX(${x}px)` : '' };
  for (const w of document.querySelectorAll('.swr')) {
    const r = w.querySelector('.row');
    r.addEventListener('pointerdown', e => { if (open && open !== w) { setX(open, 0, 1); open = null } drag = { w, x0: e.clientX, y0: e.clientY, base: open === w ? -88 : 0, on: false, id: e.pointerId } });
    r.addEventListener('pointermove', e => { if (!drag || drag.w !== w) return; const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
      if (!drag.on) { if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) { drag.on = true; r.setPointerCapture(drag.id) } else if (Math.abs(dy) > 8) { drag = null; return } else return }
      setX(w, Math.max(-120, Math.min(0, drag.base + dx))) });
    const end = e => { if (!drag || drag.w !== w) return;
      if (drag.on) { const x = drag.base + e.clientX - drag.x0; if (x < -44) { setX(w, -88, 1); open = w } else { setX(w, 0, 1); if (open === w) open = null } swallow = true; setTimeout(() => swallow = false, 50) }
      else if (open === w) { setX(w, 0, 1); open = null; swallow = true; setTimeout(() => swallow = false, 50) }
      drag = null };
    r.addEventListener('pointerup', end); r.addEventListener('pointercancel', end);
  }
  const idx = $('idx'); if (!idx) return; $('phone').appendChild(idx); idx.style.top = (body.offsetTop + 64) + 'px'; idx.style.bottom = ($('tabs').offsetHeight + 8) + 'px';
  const jump = e => { const el = document.elementFromPoint(e.clientX, e.clientY); const l = el?.dataset?.l; if (!l) return;
    const letters = [...idx.children].map(x => x.dataset.l); let i = letters.indexOf(l), h;
    while (i < letters.length && !(h = $('lh-' + (letters[i] === '#' ? 'num' : letters[i])))) i++;
    if (!h) { const ls = [...document.querySelectorAll('.lh')]; h = ls[ls.length - 1] }
    if (h) body.scrollTop = body.querySelector('.abcwrap').offsetTop + h.nextElementSibling.offsetTop - h.offsetHeight;
    for (const x of idx.children) x.classList.toggle('hit2', x.dataset.l === l) };
  let down = false;
  idx.addEventListener('pointerdown', e => { down = true; idx.setPointerCapture(e.pointerId); jump(e); e.preventDefault() });
  idx.addEventListener('pointermove', e => { if (down) jump(e) });
  const up = () => { down = false; for (const x of idx.children) x.classList.remove('hit2') }; idx.addEventListener('pointerup', up); idx.addEventListener('pointercancel', up);
}

function listFull() {
  openSheet(`<h3>Your list is full</h3><p style="margin:0;color:var(--mute)">TasteBuddy keeps only your ${LIMIT} best places. To add a new one, remove a place you\u2019d no longer send a friend to.</p><div class="acts"><button class="btn" data-a="close">OK</button><button class="btn p" data-a="tab" data-k="list">Go to my list</button></div>`);
}
// ---------- actions ----------
const inviteUrl = () => location.origin + location.pathname + '?invite=' + encodeURIComponent(me?.invite || '');
const inviteText = () => `${firstName(me?.name)} has invited you to tastebuddy, to liberate you and your friends from useless 4.x star reviews by random people. ${inviteUrl()}`;
document.addEventListener('click', async e => {
  if (swallow && e.target.closest('.swr .row')) { e.preventDefault(); return }
  if (e.target.id === 'sheet') { closeSheet(); return }
  const el = e.target.closest('[data-a]'); if (!el) return; const a = el.dataset.a, k = el.dataset.k;
  const A = {
    back() { stack.pop(); if (!stack.length) stack = [{ v: ROOT[tab] }]; render() },
    go() { if (k === 'add' && mine.size >= LIMIT) return listFull(); go({ v: k }) },
    'go-signin'() { view({ v: 'signin' }) },
    tab() { tab = k; stack = [{ v: ROOT[k] }]; closeSheet(); render() },
    city() { go({ v: 'city', city: k }) },
    place() { go({ v: 'place', key: k }) },
    buddy() { go({ v: 'buddy', k }) },
    mycity() { go({ v: 'mycity', city: k }) },
    lview() { store.set('tb-lview', k); render() },
    close() { closeSheet() },
    async del() {
      const p = mine.get(k); if (!p) return; await deleteDoc(doc(db, 'users', uid, 'places', k));
      toast('Deleted ' + p.name, () => setDoc(doc(db, 'users', uid, 'places', k), p));
    },
    addmine() {
      if (mine.size >= LIMIT) return listFull();
      const p = allPlaces().get(k);
      openSheet(`<h3>Add ${esc(p.name)} to your list</h3><textarea id="mine" maxlength="500" placeholder="\u2022 What to eat?&#10;\u2022 When to go?"></textarea><div class="acts"><button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="savemine" data-k="${esc(k)}">Save</button></div>`); $('mine').focus();
    },
    async savemine() {
      const p = allPlaces().get(k); const note = $('mine').value.trim(); if (!note) { $('mine').focus(); return }
      await setDoc(doc(db, 'users', uid, 'places', rid(12)), { name: p.name, city: p.city, country: p.country || '', addr: p.addr || '', osm: k.startsWith('osm:') ? k.slice(4) : null, lat: p.lat ?? null, lon: p.lon ?? null, note, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      closeSheet(); render(true); toast('Saved to your list');
    },
    startedit() { stack[stack.length - 1].edit = true; render(true); $('e-note')?.focus() },
    canceledit() { stack[stack.length - 1].edit = false; render(true) },
    async delhere() { const p = mine.get(k); if (!p) return; await deleteDoc(doc(db, 'users', uid, 'places', k)); stack.pop(); if (!stack.length) stack = [{ v: ROOT[tab] }]; render(); toast('Removed ' + p.name, () => setDoc(doc(db, 'users', uid, 'places', k), p)) },
    editmine() {
      const p = mine.get(k);
      openSheet(`<h3>Your note on ${esc(p.name)}</h3><textarea id="mine" maxlength="500">${esc(p.note)}</textarea><div class="acts"><button class="btn danger" data-a="del" data-k="${esc(k)}">Remove</button><button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="updmine" data-k="${esc(k)}">Save</button></div>`);
    },
    async updmine() { const note = $('mine').value.trim(); if (!note) return; await updateDoc(doc(db, 'users', uid, 'places', k), { note, updatedAt: serverTimestamp() }); closeSheet(); render(true); toast('Note saved') },
    invite() {
      const canShare = !!navigator.share;
      openSheet(`<h3>Invite a buddy</h3><p style="margin:0;color:var(--mute)">Send your personal link. When they open it and sign in, you become buddies.</p>
      ${canShare ? `<button class="opt" data-a="share"><span class="oi">\u2191</span><span><b>Share invite link</b><small>Messages, WhatsApp, Mail\u2026 then choose the person in that app.</small></span></button>` : ''}
      <a class="opt" href="sms:?&body=${encodeURIComponent(inviteText())}" style="text-decoration:none;color:inherit"><span class="oi">\u2709</span><span><b>Send by text</b><small>Opens Messages, where you pick who to send it to.</small></span></a>
      <a class="opt" href="mailto:?subject=${encodeURIComponent('Join me on TasteBuddy')}&body=${encodeURIComponent(inviteText())}" style="text-decoration:none;color:inherit"><span class="oi">@</span><span><b>Send by email</b><small>Opens your mail app.</small></span></a>
      <button class="opt" data-a="copy"><span class="oi">\u29C9</span><span><b>Copy link</b><small>${esc(inviteUrl())}</small></span></button>
      <div class="priv">${LOCK}<span><b>Your contacts stay on your phone.</b> TasteBuddy never asks for your address book. You choose the person in Messages, WhatsApp or Mail, and the app never sees who it was.</span></div>
      <div class="acts"><button class="btn" data-a="close">Close</button></div>`);
    },
    async share() { try { await navigator.share({ title: 'TasteBuddy', text: inviteText() }) } catch (e) {} },
    async copy() { try { await navigator.clipboard.writeText(inviteUrl()); toast('Link copied') } catch (e) { toast('Copy failed. Long-press the link to copy it.') } },
    async unbuddy() {
      if (el.dataset.sure !== '1') { el.dataset.sure = '1'; el.textContent = 'Tap again to remove'; return }
      const b = writeBatch(db); b.delete(doc(db, 'users', uid, 'buddies', k)); b.delete(doc(db, 'users', k, 'buddies', uid)); await b.commit();
      stack = [{ v: 'buddies' }]; render(); toast('Buddy removed');
    },
    async signout() { await signOut(auth) },
    export() {
      const data = { exportedAt: new Date().toISOString(), me: { ...me, email: auth.currentUser?.email }, places: [...mine.entries()].map(([id, p]) => ({ id, ...p, createdAt: p.createdAt?.toDate?.()?.toISOString(), updatedAt: p.updatedAt?.toDate?.()?.toISOString() })) };
      if (data.me.createdAt?.toDate) data.me.createdAt = data.me.createdAt.toDate().toISOString();
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const l = document.createElement('a'); l.href = url; l.download = 'tastebuddy-my-data.json'; l.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
  };
  await A[a]?.();
});
$('info').addEventListener('click', () => { if (stack[stack.length - 1].v !== 'info') go({ v: 'info' }) });

// start: complete an email-link sign-in if this page was opened from one
finishLinkSignIn();
