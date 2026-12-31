'use strict';
/* ========================= Society Games client ========================= */
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const S = {
  ws: null, name: localStorage.getItem('sg_name') || '',
  lobby: [], room: null, view: 'lobby', rulesOpen: false,
  preRoom: (new URLSearchParams(location.search).get('room') || '').toUpperCase().slice(0, 4),
  connected: false,
  outbox: [], roomId: null,
  gsnap: null,      // previous game snapshot for animation diffs
  fxSeq: null,      // last dramatic FX event played
  seatIds: null,    // previous waiting-room seat ids
  modalKey: null,   // current modal identity
  feedKey: null,    // last rendered log id
};

/* ------------------------------- session stg ------------------------------- */
function getSession() { try { return JSON.parse(sessionStorage.getItem('sg_session') || 'null'); } catch { return null; } }
function setSession(o) { try { if (!o) sessionStorage.removeItem('sg_session'); else sessionStorage.setItem('sg_session', JSON.stringify(o)); } catch {} }

/* --------------------------------- socket ---------------------------------- */
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  let ws;
  try { ws = new WebSocket(`${proto}://${location.host}`); } catch (e) { setTimeout(connect, 1500); return; }
  S.ws = ws;
  ws.onopen = () => {
    S.connected = true;
    const ses = getSession();
    if (ses && ses.roomId && ses.pid) send({ t: 'resume', roomId: ses.roomId, pid: ses.pid, name: S.name || ses.name || 'Player' });
    else send({ t: 'lobby' });
    // flush anything clicked while the socket was still connecting
    if (S.outbox && S.outbox.length) { const q = S.outbox.splice(0); for (const o of q) send(o); }
  };
  ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; } handle(m); };
  ws.onclose = () => {
    if (S.connected) toast('Connection lost — reconnecting…');
    S.connected = false;
    setTimeout(connect, 1400);
  };
  ws.onerror = () => {};
}
function send(o) {
  if (S.ws && S.ws.readyState === 1) { try { S.ws.send(JSON.stringify(o)); } catch (e) {} return; }
  S.outbox = S.outbox || []; if (S.outbox.length < 20) S.outbox.push(o);
}

function handle(m) {
  if (!m || typeof m.t !== 'string') return;
  if (m.t === 'lobby') { S.lobby = m.rooms || []; if (S.view === 'lobby') renderRooms(); return; }
  if (m.t === 'joined') { setSession({ roomId: m.roomId, pid: m.pid, name: S.name }); return; }
  if (m.t === 'kicked') { toast('You were removed from the room'); setSession(null); S.rulesOpen = false; showLobby(); return; }
  if (m.t === 'error') {
    SFX.play('err');
    toast(m.message || 'Something went wrong');
    if (m.message === 'Room not found.') { setSession(null); showLobby(); return; }
    return;
  }
  if (m.t === 'roomstate') {
    const R = m.room;
    const changed = S.roomId !== R.id;
    S.roomId = R.id;
    if (changed) { S.gsnap = null; S.seatIds = null; S.modalKey = null; S.feedKey = null; S.fxSeq = null; S.wasMyTurn = false; }
    const entering = S.view !== 'room';
    S.room = R;
    setSession({ roomId: R.id, pid: R.you, name: (R.players.find(p => p.id === R.you) || {}).name || S.name });
    if (entering) { S.view = 'room'; history.replaceState(null, '', '?room=' + R.id); }
    $('#view-lobby').hidden = true;
    $('#view-room').hidden = false;
    $('#view-room').style.display = '';
    $('#view-lobby').style.display = 'none';
    renderRoom();
    if (entering) animateView($('#view-room'));
    return;
  }
}

/* ---------------------------------- toast ---------------------------------- */
function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transform = 'translateY(6px)'; }, 2400);
  setTimeout(() => t.remove(), 2800);
}

/* ------------------------------ sound effects ------------------------------ */
const SFX = (() => {
  let ctx = null, master = null, noiseBuf = null;
  let muted = false;
  try { muted = localStorage.getItem('sg_mute') === '1'; } catch (e) {}
  const VOL = 0.5;
  function ensure() {
    if (ctx) { if (ctx.state === 'suspended') { ctx.resume().catch(() => {}); } return true; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : VOL;
      master.connect(ctx.destination);
    } catch (e) { ctx = null; return false; }
    return true;
  }
  function unlock() { if (ensure() && ctx && ctx.state === 'suspended') ctx.resume().catch(() => {}); }
  function noiseBuffer() {
    if (noiseBuf) return noiseBuf;
    const len = Math.floor(ctx.sampleRate * 1.3);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    noiseBuf = buf; return buf;
  }
  function tone(freq, dur, opt = {}) {
    if (!ctx) return;
    const t0 = ctx.currentTime + (opt.delay || 0);
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = opt.type || 'sine';
    o.frequency.setValueAtTime(freq, t0);
    if (opt.slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, opt.slideTo), t0 + dur);
    const v = opt.vol == null ? 0.16 : opt.vol;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(v, t0 + Math.min(0.02, dur * 0.3));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(master);
    o.start(t0); o.stop(t0 + dur + 0.06);
  }
  function noise(dur, opt = {}) {
    if (!ctx) return;
    const t0 = ctx.currentTime + (opt.delay || 0);
    const src = ctx.createBufferSource(); src.buffer = noiseBuffer();
    const f = ctx.createBiquadFilter(); f.type = opt.filter || 'lowpass';
    f.frequency.setValueAtTime(opt.freq || 1200, t0);
    if (opt.to) f.frequency.exponentialRampToValueAtTime(Math.max(30, opt.to), t0 + dur);
    f.Q.value = opt.q || 0.8;
    const g = ctx.createGain(); const v = opt.vol == null ? 0.22 : opt.vol;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(v, t0 + (opt.attack || 0.012));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f).connect(g).connect(master);
    src.start(t0); src.stop(t0 + dur + 0.06);
  }
  const lib = {
    click() { tone(520, .05, { type: 'triangle', vol: .07 }); },
    ui() { tone(440, .06, { type: 'triangle', vol: .08, slideTo: 660 }); },
    draw() { noise(.09, { filter: 'bandpass', freq: 2400, q: 1.5, vol: .15 }); tone(640, .05, { type: 'triangle', vol: .05, delay: .01 }); },
    turn() { tone(880, .1, { vol: .09 }); tone(1320, .16, { vol: .08, delay: .09 }); },
    stay() { tone(660, .09, { type: 'triangle', vol: .12 }); tone(990, .14, { type: 'triangle', vol: .12, delay: .08 }); },
    join() { tone(520, .07, { type: 'triangle', vol: .09 }); tone(780, .1, { type: 'triangle', vol: .09, delay: .07 }); },
    action() { noise(.18, { filter: 'bandpass', freq: 900, to: 2600, vol: .12 }); tone(420, .12, { type: 'triangle', vol: .08, slideTo: 880 }); },
    bust() {
      noise(.65, { filter: 'lowpass', freq: 1600, to: 70, vol: .55, attack: .005 });
      tone(140, .5, { type: 'sawtooth', vol: .2, slideTo: 38 });
      tone(70, .55, { type: 'sine', vol: .28, delay: .02, slideTo: 30 });
      noise(.12, { filter: 'highpass', freq: 1800, vol: .18 });
    },
    freeze() { [1568, 2093, 2637].forEach((f, i) => tone(f, .22, { type: 'triangle', vol: .07, delay: i * .055 })); noise(.35, { filter: 'highpass', freq: 2600, vol: .09 }); },
    flip3() { tone(220, .16, { type: 'sawtooth', vol: .16, slideTo: 980 }); noise(.12, { filter: 'highpass', freq: 1400, vol: .18 }); tone(160, .14, { type: 'sawtooth', vol: .13, delay: .12, slideTo: 720 }); },
    second() { [523, 659, 784].forEach((f, i) => tone(f, .16, { type: 'triangle', vol: .09, delay: i * .07 })); },
    flip7() { [523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, .14, { type: 'triangle', vol: .11, delay: i * .075 })); tone(1568, .5, { type: 'sine', vol: .09, delay: .4 }); },
    win() { [392, 523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, .16, { type: 'triangle', vol: .12, delay: i * .09 })); [523, 659, 784].forEach(f => tone(f, .7, { type: 'sine', vol: .06, delay: .58 })); noise(.4, { filter: 'highpass', freq: 3200, vol: .05, delay: .5 }); },
    round() { tone(392, .12, { type: 'triangle', vol: .07 }); tone(523, .16, { type: 'triangle', vol: .07, delay: .09 }); },
    err() { tone(200, .14, { type: 'square', vol: .06, slideTo: 140 }); }
  };
  function play(name) {
    if (muted) return;
    if (!ensure()) return;
    const fn = lib[name];
    if (fn) { try { fn(); } catch (e) {} }
  }
  function toggle() {
    muted = !muted;
    try { localStorage.setItem('sg_mute', muted ? '1' : '0'); } catch (e) {}
    if (master) master.gain.value = muted ? 0 : VOL;
    if (!muted) unlock();
    return muted;
  }
  return { play, unlock, toggle, isMuted: () => muted };
})();
function updateMuteBtn() {
  const btns = document.querySelectorAll('.sound-btn');
  if (!btns.length) return;
  const muted = SFX.isMuted();
  const icon = muted
    ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor" stroke="none"/><path d="M17 9l5 6M22 9l-5 6"/></svg>'
    : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor" stroke="none"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>';
  btns.forEach((b) => {
    b.classList.toggle('muted', muted);
    b.innerHTML = `<span class="snd-ic" aria-hidden="true">${icon}</span><span class="snd-txt">${muted ? 'Muted' : 'Sound'}</span>`;
  });
}

/* --------------------------------- helpers --------------------------------- */
function hueFor(v) { return (v * 27 + 215) % 360; }
function hueForName(name) {
  let h = 0; for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (h + 170) % 360;
}
const CONF_COLORS = ['#ffc857', '#7cf29c', '#9385ff', '#5ad1ff', '#ff6b6b', '#ffffff', '#ff8ad8'];
const GOLD_COLORS = ['#ffc857', '#ffe08a', '#fff3c4', '#ffb347', '#ff8ad8', '#ffffff'];
function confettiHTML(n = 64, colors = CONF_COLORS) {
  let out = '';
  for (let i = 0; i < n; i++) {
    const x = 2 + ((i * 37) % 96), dx = ((i * 53) % 110) - 55, d = 3.1 + ((i * 29) % 16) / 10;
    const dl = ((i * 13) % 80) / 100, r = 240 + ((i * 71) % 700);
    const w = 6 + (i % 5), h = 10 + ((i * 7) % 9);
    out += `<i style="--x:${x}%;--dx:${dx}px;--d:${d}s;--dl:${dl}s;--r:${r}deg;--w:${w}px;--h:${h}px;--c:${colors[i % colors.length]}"></i>`;
  }
  return `<div class="confetti" aria-hidden="true">${out}</div>`;
}
function lastCardKey(g) {
  return g.lastCard ? `${g.round}|${g.lastCard.pid}|${JSON.stringify(g.lastCard.card)}|${g.deckCount}` : '';
}
function iconSVG(kind) {
  if (kind === 'freeze') return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M12 2.5v19M3.4 7.2l17.2 9.6M20.6 7.2L3.4 16.8"/><path d="M12 5.4L9.9 3.6M12 5.4l2.1-1.8M12 18.6l-2.1 1.8M12 18.6l2.1 1.8M5.2 8.6L2.8 7.9M5.2 8.6l.1-2.4M18.8 15.4l2.4.7M18.8 15.4l-.1 2.4M18.8 8.6l2.4-.7M18.8 8.6l-.1-2.4M5.2 15.4l-2.4.7M5.2 15.4l.1 2.4"/></svg>`;
  if (kind === 'flip3') return `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13.2 1.8L4.2 13.6h5.9L8.9 22l9.4-12.6h-6.2z"/></svg>`;
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.4l7 2.8v6c0 4.6-2.8 8.2-7 10.4-4.2-2.2-7-5.8-7-10.4v-6z"/><path d="M8.9 12l2.2 2.2 4-4.4"/></svg>`;
}
function numCard(v, cls = '') {
  return `<span class="card num ${cls}" data-v="${v}" style="--h:${hueFor(v)}" role="img" aria-label="${v}">
    <i class="idx tl">${v}</i><span class="cv">${v}</span><i class="idx br">${v}</i></span>`;
}
function modCard(m, cls = '') {
  const txt = m === 'x2' ? '×2' : esc(m);
  const label = m === 'x2' ? 'DOUBLE' : 'BONUS';
  return `<span class="card mod ${cls}" role="img" aria-label="${esc(m)}">
    <i class="idx tl">${txt}</i><span class="cv">${txt}</span><i class="idx br">${txt}</i><em class="clabel">${label}</em></span>`;
}
function cardHTML(c, cls = '') {
  if (c.kind === 'num') return numCard(c.v, cls);
  if (c.kind === 'mod') return modCard(c.m, cls);
  const label = c.a === 'freeze' ? 'FREEZE' : c.a === 'flip3' ? 'FLIP 3' : '2ND CHANCE';
  const aria = c.a === 'freeze' ? 'Freeze' : c.a === 'flip3' ? 'Flip Three' : 'Second Chance';
  return `<span class="card act ${c.a} ${cls}" role="img" aria-label="${aria}">
    <span class="act-ic">${iconSVG(c.a)}</span><em class="clabel">${label}</em></span>`;
}
function statusBadge(p) {
  if (p.status === 'stayed') return '<span class="st banked">banked ✓</span>';
  if (p.status === 'busted') return '<span class="st bust">bust 💥</span>';
  if (p.status === 'frozen') return '<span class="st frozen">frozen ❄️</span>';
  return '';
}

/* --------------------------------- views ----------------------------------- */
function showLobby() {
  document.body.classList.remove('in-game');
  S.view = 'lobby'; S.room = null; S.roomId = null;
  S.gsnap = null; S.seatIds = null; S.modalKey = null; S.feedKey = null; S.fxSeq = null; S.wasMyTurn = false;
  $('#view-room').hidden = true; $('#view-room').style.display = 'none';
  $('#view-lobby').hidden = false; $('#view-lobby').style.display = '';
  history.replaceState(null, '', location.pathname);
  renderLobby();
  renderModal();
  send({ t: 'lobby' });
  animateView($('#view-lobby'));
}

function animateView(el) {
  if (!el) return;
  el.classList.remove('view-enter'); void el.offsetWidth; el.classList.add('view-enter');
}

function renderLobby() {
  const v = $('#view-lobby');
  const pre = S.preRoom;
  v.innerHTML = `
  <section class="hero">
    <div class="hero-copy">
    <p class="eyebrow">Party games · no sign-up</p>
    <h1>Pull up a chair.<br/><em>Bring your people.</em></h1>
    <p class="lead">Social party games in your browser. No accounts, no downloads — type a name, create a room or jump into Quick Play, then share the invite link with the crew.</p>
    <div class="actions-row play-box">
      <input class="input name-input" id="name-input" maxlength="16" autocomplete="off" placeholder="Your name (optional)" value="${esc(S.name)}" aria-label="Your name"/>
      <button class="btn gold big" data-act="quick">⚡ Quick Play</button>
      ${pre && !getSession() ? `<span class="wait-hint" style="padding:6px 12px">Invited to room <span class="code-chip">${esc(pre)}</span></span>` : ''}
    </div>
    <div class="actions-row" style="margin-top:10px">
      <input class="input room-name-input" id="room-name-input" maxlength="28" autocomplete="off" placeholder="Room name (optional)" aria-label="Room name"/>
      <button class="btn ghost big" data-act="create">Create a room</button>
    </div>
    <div class="actions-row" style="margin-top:10px">
      <span class="divider-text">Have a code?</span>
      <input class="input code" id="join-code" maxlength="4" autocomplete="off" placeholder="CODE" value="${esc(pre)}" aria-label="Room code"/>
      <button class="btn ghost" data-act="join">Join room</button>
    </div>
    </div>
    <div class="hero-art" aria-hidden="true">
      <span class="art-spark s1">✦</span><span class="art-spark s2">✦</span><span class="art-spark s3">✦</span>
      <div class="art-card a1" data-v="3" style="--h:${hueFor(3)}">3</div>
      <div class="art-card a2" data-v="7" style="--h:${hueFor(7)}">7</div>
      <div class="art-card a3 mod">×2</div>
      <div class="art-card a4 act">❄</div>
      <div class="art-chip">Flip 7 <b>+15</b></div>
    </div>
  </section>

  <div class="section-head"><h2>Games</h2><span class="rule"></span><span class="count">1 live · more on the way</span></div>
  <div class="catalog">
    <div class="game-card live">
      <span class="g-tag">● Live now</span>
      <h3>Flip 7</h3>
      <p>Press your luck. Flip cards, dodge duplicate numbers, chase the +15 Flip 7 bonus. Stay or push it — first to 200 wins.</p>
      <div class="g-bottom">
        <div class="stack-cards"><span class="mini-card">7</span><span class="mini-card">×2</span><span class="mini-card">❄</span></div>
        <button class="btn gold small" data-act="quick">Play now</button>
      </div>
    </div>
    <div class="game-card soon">
      <span class="g-tag">◌ Coming soon</span>
      <h3>Next game slot</h3>
      <p>The lobby, rooms and invites are built to plug in new games. More party games are landing here soon.</p>
      <div class="g-bottom"><div class="stack-cards"><span class="mini-card">?</span><span class="mini-card">?</span><span class="mini-card">?</span></div></div>
    </div>
    <div class="game-card soon">
      <span class="g-tag">◌ Coming soon</span>
      <h3>Your call</h3>
      <p>Something for the whole room: bluffing, guessing, laughing at each other. Got a suggestion? Tell the host.</p>
      <div class="g-bottom"><div class="stack-cards"><span class="mini-card">★</span><span class="mini-card">★</span><span class="mini-card">★</span></div></div>
    </div>
  </div>

  <div class="section-head"><h2>Live rooms</h2><span class="rule"></span><span class="count" id="rooms-count"></span></div>
  <div class="rooms" id="room-list"></div>

  <div class="section-head"><h2>How it works</h2><span class="rule"></span></div>
  <div class="how-grid">
    <div class="how-step"><span class="n">01</span><b>Pick a name</b><span>No sign-up, no email. Just what people call you at the table.</span></div>
    <div class="how-step"><span class="n">02</span><b>Room or Quick Play</b><span>Create a room and share the 4-letter code / link — or let Quick Play match you.</span></div>
    <div class="how-step"><span class="n">03</span><b>Play live</b><span>Everyone sees the same table in real time. Refresh and you're back in your seat.</span></div>
  </div>
  <div class="tiny-foot">Society Games · no accounts · share the link, that's it</div>`;
  renderRooms();
}

function renderRooms() {
  const wrap = $('#room-list'); if (!wrap) return;
  const count = $('#rooms-count');
  const rooms = S.lobby || [];
  if (count) count.textContent = rooms.length ? `${rooms.length} open` : '';
  if (!rooms.length) {
    wrap.innerHTML = '<div class="empty-note">No live rooms yet — hit <b>Quick Play</b> or create a room and share the code.</div>';
    return;
  }
  wrap.innerHTML = rooms.map((r) => `
    <div class="room-row">
      <div class="r-icon">${r.quick ? '⚡' : '🎲'}</div>
      <div class="r-main">
        <div class="r-name">${esc(r.name)} ${r.quick ? '<span class="pill">quick play</span>' : ''}</div>
        <div class="r-meta"><span>${r.players}/${r.max} players</span><span>host ${esc(r.host)}</span>${r.round ? `<span>round ${r.round}</span>` : ''}<span class="pill ${esc(r.status)}">${esc(r.status)}</span></div>
      </div>
      <button class="btn ${r.status === 'waiting' && r.players < r.max ? 'gold' : 'ghost'} small" data-act="join" data-room="${esc(r.id)}" ${r.status !== 'waiting' || r.players >= r.max ? 'disabled' : ''}>${r.status === 'waiting' ? 'Join' : 'In progress'}</button>
    </div>`).join('');
}

/* --------------------------------- room UI --------------------------------- */
function topHTML(R) {
  const link = location.origin + '/?room=' + R.id;
  return `
  <div class="room-top">
    <div>
      <h2>${esc(R.name)}</h2>
      <div class="room-meta">
        <span class="code-chip">${esc(R.id)}</span>
        <button class="link-btn" data-act="copy-link" data-link="${esc(link)}">copy invite link</button>
        <span>${R.players.length}/${R.maxPlayers} players</span>
        ${R.quick ? '<span>⚡ quick play</span>' : ''}
      </div>
    </div>
    <button class="btn ghost small" data-act="leave">Leave room</button>
  </div>`;
}

function waitingHTML(R) {
  const me = R.players.find(p => p.id === R.you) || { ready: false, isHost: false };
  const host = R.players.find(p => p.isHost);
  const wasSeated = S.seatIds;
  const seats = R.players.map((p, idx) => `
    <div class="seat ${p.id === R.you ? 'you' : ''} ${(!wasSeated || !wasSeated.includes(p.id)) ? 'seat-in' : ''}" style="--i:${idx}">
      <span class="avatar ${p.isBot ? 'botav' : ''}"${p.isBot ? '' : ` style="--ah:${hueForName(p.name)}"`}>${p.isBot ? '🤖' : esc((p.name || '?').slice(0, 1).toUpperCase())}</span>
      <div style="min-width:0">
        <div class="sname">${esc(p.name)}</div>
        <div class="stags">
          ${p.isHost ? '<span class="tag host">host</span>' : ''}
          ${p.id === R.you ? '<span class="tag you">you</span>' : ''}
          ${p.isBot ? '<span class="tag bot">bot</span>' : ''}
          ${!p.connected ? '<span class="tag off">away…</span>' : p.ready ? '<span class="tag ready">ready</span>' : '<span class="tag off">not ready</span>'}
        </div>
      </div>
      ${me.isHost && p.id !== R.you ? `<button class="seat-x" data-act="kick" data-pid="${esc(p.id)}" title="Remove ${esc(p.name)}" aria-label="Remove ${esc(p.name)}">✕</button>` : ''}
    </div>`).join('');
  S.seatIds = R.players.map(p => p.id);
  return `
  <div class="waiting-wrap">
    <div class="wait-hint">
      <div>${me.isHost ? '<b>You host this room.</b> Start when the crew is here.' : `Waiting for <b>${esc(host ? host.name : 'the host')}</b> to start the game.`}
      ${R.players.length < 2 ? ' Need at least 2 players.' : ''}
      ${R.autoStartAt ? ` Auto-starting in <b id="cd-auto">…</b>` : ''}</div>
    </div>
    <div class="seats">${seats}${R.players.length < R.maxPlayers ? `<div class="seat seat-invite"><span class="avatar">+</span><span style="font-size:.82rem">invite a friend…</span></div>` : ''}</div>
    <div class="ready-row">
      <div class="room-fine">Share the room code <code>${esc(R.id)}</code> or the invite link — friends join with just a name.</div>
      <div class="actions-row">
        <button class="btn ${me.ready ? 'lime' : 'ghost'}" data-act="ready">${me.ready ? '✓ Ready' : 'I\'m ready'}</button>
        ${me.isHost && R.players.length < R.maxPlayers ? `<button class="btn ghost" data-act="add-bot">Add bot</button>` : ''}
        ${me.isHost ? `<button class="btn gold" data-act="start" ${R.players.length < 2 ? 'disabled' : ''}>Start game</button>` : ''}
      </div>
    </div>
  </div>`;
}

function gameTopHTML(R, g, pop) {
  const names = Object.fromEntries(R.players.map(p => [p.id, p.name]));
  return `
  <div class="game-top felt-head">
    <span class="round-chip${pop ? ' round-pop' : ''}">Round ${g.round}</span>
    <span class="goal-chip">First to <b>${R.targetScore}</b> points wins</span>
    <span class="goal-chip">Dealer: <b>${esc(names[g.dealerPid] || '—')}</b></span>
  </div>`;
}

function playerColHTML(R, p, g, prev) {
  const isTurn = g.turnPid === p.id && (g.phase === 'turn');
  const pv = prev && prev.players ? prev.players[p.id] : null;
  const sameRound = !!(pv && prev.round === g.round);
  const freshBase = sameRound ? { nc: pv.nc || 0, nm: pv.nm || 0 } : (pv && prev.round !== g.round - 1 ? null : { nc: 0, nm: 0 });
  const nums = p.cards || [], mods = p.mods || [];
  let freshN = 0, freshM = 0;
  if (freshBase) {
    freshN = Math.min(nums.length, Math.max(0, nums.length - freshBase.nc));
    freshM = Math.min(mods.length, Math.max(0, mods.length - freshBase.nm));
  }
  const cards = nums.map((v, i) => numCard(v, i >= nums.length - freshN ? 'fresh' : '')).join('')
    + mods.map((m, i) => modCard(m, i >= mods.length - freshM ? 'fresh' : '')).join('');
  const justBust = sameRound && pv.status && pv.status !== 'busted' && p.status === 'busted';
  const justStay = sameRound && pv.status && pv.status !== 'stayed' && p.status === 'stayed';
  const justChill = sameRound && pv.status && pv.status !== 'frozen' && p.status === 'frozen';
  const justFlip7 = sameRound && p.flip7 && !pv.flip7;
  const bump = !!(pv && pv.score !== p.score);
  let pot = 0;
  if (p.status !== 'busted') {
    const sumN = nums.reduce((a, b) => a + b, 0);
    const x2 = mods.includes('x2') ? 2 : 1;
    let flat = 0; for (const m of mods) if (m !== 'x2') flat += parseInt(String(m).replace('+', ''), 10) || 0;
    pot = sumN * x2 + flat;
  }
  const classes = ['pcol', isTurn ? 'is-turn' : '', p.id === R.you ? 'is-you' : '', p.status || '', p.connected ? '' : 'off',
    justBust ? 'just-busted' : '', justStay ? 'just-stayed' : '', justChill ? 'just-chill' : '', justFlip7 ? 'just-flip7' : '']
    .filter(Boolean).join(' ');
  return `
  <div class="${classes}">
    ${g.dealerPid === p.id ? '<span class="dealer-chip" title="Dealer button">D</span>' : ''}
    <div class="p-head">
      <span class="p-dot"></span>
      <span class="p-name">${esc(p.name)}</span>
      <span class="p-tags">${p.isBot ? '<span class="p-tag bot">bot</span>' : ''}${p.isHost ? '<span class="p-tag host">host</span>' : ''}${p.id === R.you ? '<span class="p-tag you">you</span>' : ''}</span>
    </div>
    <div class="p-score"><b class="${bump ? 'bump' : ''}">${p.score}</b><small>pts</small>${p.roundScore != null ? `<span class="p-delta">+${p.roundScore}</span>` : (pot > 0 ? `<span class="p-pot" title="Points you'd bank if you stay right now">+${pot}</span>` : '')}</div>
    <div class="cards">${cards}</div>
    <div class="p-status">
      ${p.flip7 ? '<span class="st flip7">Flip 7 · +15</span>' : ''}
      ${p.second > 0 ? `<span class="st shield">🛡 second chance${p.second > 1 ? ' ×' + p.second : ''}</span>` : ''}
      ${statusBadge(p)}
    </div>
  </div>`;
}

function consoleMainHTML(R, g, prev) {
  const me = R.players.find(p => p.id === R.you);
  const nameOf = (pid) => (R.players.find(p => p.id === pid) || {}).name || 'Player';
  const lcFresh = !prev || prev.lc !== lastCardKey(g);
  const myTurn = !!(g.phase === 'turn' && g.awaiting && g.awaiting.pid === R.you);
  let last = '';
  if (g.lastCard) {
    const lcName = nameOf(g.lastCard.pid);
    last = `<div class="last-draw"><span class="ld-cap">${esc(lcName)} drew</span><div class="ld-card${lcFresh ? ' ld-fresh' : ''}">${cardHTML(g.lastCard.card, 'lg')}</div></div>`;
  }
  let action = '';
  const a = g.awaiting;
  if (g.phase === 'roundEnd' || g.phase === 'ended') {
    action = '<div class="prompt">Round over — <b>scores are in.</b></div>';
  } else if (a && a.type === 'hitstay') {
    if (a.pid === R.you) {
      const canStay = (me.cards.length + me.mods.length) > 0;
      action = `
        <div class="prompt"><b>Your turn.</b> Hit for another card or stay to bank ${me.score ? 'your points' : 'this round'}.</div>
        <div class="action-buttons">
          <button class="btn lime big" data-act="hit">Hit <small>draw</small></button>
          <button class="btn gold big" data-act="stay" ${canStay ? '' : 'disabled title="You need a card in front of you to stay"'}>Stay <small>bank</small></button>
        </div>`;
    } else {
      action = `<div class="waiting-turn"><span class="dots"><i></i><i></i><i></i></span> <span><b style="color:var(--ink)">${esc(nameOf(a.pid))}</b> is thinking — hit or stay…</span></div>`;
    }
  } else if (a && a.type === 'choose') {
    if (a.pid === R.you) {
      const label = a.action === 'freeze' ? '❄️ Freeze — pick who banks and leaves the round' : '⚡ Flip Three — pick who draws 3 cards';
      action = `<div class="prompt"><b>${label}</b></div><div class="choose-zone">${a.eligible.map(pid => `<button class="btn violet small" data-act="choose" data-target="${esc(pid)}">${esc(nameOf(pid))}</button>`).join('')}</div>`;
    } else {
      action = `<div class="waiting-turn"><span class="dots"><i></i><i></i><i></i></span> <span><b style="color:var(--ink)">${esc(nameOf(a.pid))}</b> is choosing a target${a.action === 'freeze' ? ' to Freeze ❄️' : ' to Flip Three ⚡'}…</span></div>`;
    }
  } else if (g.pausing) {
    const line = { bust: '💥 BUST — ouch…', freeze: '❄️ FROZEN!', flip3: '⚡ Flipping three…', second: '🛡️ Second Chance!', flip7: '🎉 FLIP 7!', action: '🎴 Action card!' }[g.fx && g.fx.type] || 'Hold on…';
    action = `<div class="waiting-turn"><span class="dots"><i></i><i></i><i></i></span> <span><b style="color:var(--ink)">${line}</b></span></div>`;
  } else {
    action = '<div class="prompt">Dealing…</div>';
  }
  return `
  <div class="console-main${myTurn ? ' is-my-turn' : ''}">
    <div class="deck-wrap">
      <div class="deck-pile ${g.deckCount ? '' : 'empty'}" title="deck"><i class="cb"></i><i class="cb"></i><i class="cb top"></i></div>
      <div class="deck-meta"><b>${g.deckCount}</b>cards in deck</div>
    </div>
    ${last}
    <div class="console-action">${action}</div>
  </div>`;
}

function feedHTML(R) {
  const log = (R.log || []).slice(-7);
  const lastLogId = R.log && R.log.length ? R.log[R.log.length - 1].id : null;
  const feedIsNew = S.feedKey !== lastLogId;
  S.feedKey = lastLogId;
  const items = log.map((l, i) => `<li class="${feedIsNew && i === log.length - 1 ? 'fnew' : ''}">${esc(l.text)}</li>`).join('');
  return `
  <aside class="feed" aria-label="Table talk">
    <div class="feed-head"><span>Table talk</span><em>dealer’s log</em></div>
    <ul>${items}</ul>
  </aside>`;
}

/* ============================ full-screen table view ======================= */
function seatDiff(R, p, g, prev) {
  const isTurn = g.turnPid === p.id && g.phase === 'turn';
  const pv = prev && prev.players ? prev.players[p.id] : null;
  const sameRound = !!(pv && prev.round === g.round);
  const freshBase = sameRound ? { nc: pv.nc || 0, nm: pv.nm || 0 } : (pv && prev.round !== g.round - 1 ? null : { nc: 0, nm: 0 });
  const nums = p.cards || [], mods = p.mods || [];
  let freshN = 0, freshM = 0;
  if (freshBase) {
    freshN = Math.min(nums.length, Math.max(0, nums.length - freshBase.nc));
    freshM = Math.min(mods.length, Math.max(0, mods.length - freshBase.nm));
  }
  const justBust = !!(sameRound && pv.status && pv.status !== 'busted' && p.status === 'busted');
  const justStay = !!(sameRound && pv.status && pv.status !== 'stayed' && p.status === 'stayed');
  const justChill = !!(sameRound && pv.status && pv.status !== 'frozen' && p.status === 'frozen');
  const justFlip7 = !!(sameRound && p.flip7 && !pv.flip7);
  const bump = !!(pv && pv.score !== p.score);
  let pot = 0;
  if (p.status !== 'busted') {
    const sumN = nums.reduce((a, b) => a + b, 0);
    const x2 = mods.includes('x2') ? 2 : 1;
    let flat = 0; for (const m of mods) if (m !== 'x2') flat += parseInt(String(m).replace('+', ''), 10) || 0;
    pot = sumN * x2 + flat;
  }
  return { isTurn, freshN, freshM, justBust, justStay, justChill, justFlip7, bump, pot, nums, mods };
}
function fanItemsHTML(d) {
  const cards = [];
  d.nums.forEach((v, i) => cards.push(numCard(v, i >= d.nums.length - d.freshN ? 'fresh' : '')));
  d.mods.forEach((m, i) => cards.push(modCard(m, i >= d.mods.length - d.freshM ? 'fresh' : '')));
  const n = cards.length, mid = (n - 1) / 2;
  return cards.map((html, i) => {
    const off = i - mid;
    const rot = Math.round(Math.max(-16, Math.min(16, off * 5)) * 10) / 10;
    const lift = Math.round(Math.abs(off) * (n > 4 ? 2 : 3));
    return `<span class="fan-item" style="--rot:${rot}deg;--lift:${lift}px;z-index:${i + 1}">${html}</span>`;
  }).join('');
}
function seatHTML(R, p, g, prev, isMe) {
  const d = seatDiff(R, p, g, prev);
  const cls = ['seatx', isMe ? 'me' : 'opp', d.isTurn ? 'is-turn' : '', p.id === R.you ? 'is-you' : '', p.status || '', p.connected ? '' : 'off',
    d.justBust ? 'just-busted' : '', d.justStay ? 'just-stayed' : '', d.justChill ? 'just-chill' : '', d.justFlip7 ? 'just-flip7' : '']
    .filter(Boolean).join(' ');
  const tags = (p.isBot ? '<span class="p-tag bot">bot</span>' : '') + (p.isHost ? '<span class="p-tag host">host</span>' : '') + (isMe ? '<span class="p-tag you">you</span>' : '');
  const score = `<div class="s-scoreline"><b class="sc ${d.bump ? 'bump' : ''}">${p.score}</b><small>pts</small>${p.roundScore != null ? `<span class="p-delta">+${p.roundScore}</span>` : (d.pot > 0 ? `<span class="p-pot" title="Points you'd bank if you stay now">+${d.pot}</span>` : '')}</div>`;
  const chips = `<div class="s-status">${p.flip7 ? '<span class="st flip7">Flip 7 · +15</span>' : ''}${p.second > 0 ? `<span class="st shield">🛡 second chance${p.second > 1 ? ' ×' + p.second : ''}</span>` : ''}${statusBadge(p)}</div>`;
  const av = `<span class="s-av${p.isBot ? ' botav' : ''}"${p.isBot ? '' : ` style="--ah:${hueForName(p.name)}"`}>${p.isBot ? '🤖' : esc((p.name || '?').slice(0, 1).toUpperCase())}</span>`;
  const dealer = g.dealerPid === p.id ? '<span class="dealer-chip" title="Dealer button">D</span>' : '';
  if (isMe) {
    return `<div class="${cls}" data-seat="${esc(p.id)}">
      <div class="me-top">
        <div class="s-head">${av}<span class="s-name">${esc(p.name)}</span><span class="p-tags">${tags}</span>${dealer}</div>
        ${score}
      </div>
      <div class="fan me-fan">${fanItemsHTML(d)}</div>
      ${chips}
    </div>`;
  }
  return `<div class="${cls}" data-seat="${esc(p.id)}">
    <div class="s-head">${av}<span class="s-name">${esc(p.name)}</span><span class="p-tags">${tags}</span>${dealer}</div>
    ${score}
    <div class="fan">${fanItemsHTML(d)}</div>
    ${chips}
  </div>`;
}
function hintHTML(R, g) {
  const me = R.players.find(p => p.id === R.you);
  const nameOf = (pid) => (R.players.find(p => p.id === pid) || {}).name || 'Player';
  const a = g.awaiting;
  if (g.phase === 'roundEnd' || g.phase === 'ended') return `<div class="hint-wait">Round over — scores are in…</div>`;
  if (a && a.type === 'hitstay') {
    if (a.pid === R.you) {
      const canBank = me.cards.length + me.mods.length > 0;
      const fine = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
      return `<div class="hint-turn">
        <span class="h-kicker"><i class="h-dot"></i>Your turn</span>
        <span class="h-act"><i class="h-ic dbl"></i>${fine ? 'Double-click' : 'Double-tap'} <em>to hit</em></span>
        <span class="h-act${canBank ? '' : ' dim'}"><i class="h-ic hold"></i>${fine ? 'Click' : 'Press'} &amp; hold <em>to bank</em></span>
      </div>`;
    }
    return `<div class="hint-wait"><span class="dots"><i></i><i></i><i></i></span><span><b>${esc(nameOf(a.pid))}</b> is thinking — hit or stay…</span></div>`;
  }
  if (a && a.type === 'choose') {
    if (a.pid === R.you) return `<div class="hint-wait"><b>Pick a target</b> — choose in the popup</div>`;
    return `<div class="hint-wait"><span class="dots"><i></i><i></i><i></i></span><span><b>${esc(nameOf(a.pid))}</b> is choosing a target${a.action === 'freeze' ? ' to Freeze ❄️' : ' to Flip Three ⚡'}…</span></div>`;
  }
  if (g.pausing) {
    const line = { bust: '💥 BUST — ouch…', freeze: '❄️ FROZEN!', flip3: '⚡ Flipping three…', second: '🛡️ Second Chance!', flip7: '🎉 FLIP 7!', action: '🎴 Action card!' }[g.fx && g.fx.type] || 'Hold on…';
    return `<div class="hint-wait"><span class="dots"><i></i><i></i><i></i></span><span><b>${line}</b></span></div>`;
  }
  return `<div class="hint-wait">Dealing…</div>`;
}
function tableHTML(R, g, prev) {
  const roundPop = !prev || prev.round !== g.round;
  const nameOf = (pid) => (R.players.find(p => p.id === pid) || {}).name || 'Player';
  const mi = R.seats.indexOf(R.you);
  const others = [...R.seats.slice(mi + 1), ...R.seats.slice(0, mi)].map(pid => R.players.find(p => p.id === pid)).filter(Boolean);
  const me = R.players.find(p => p.id === R.you);
  const lcFresh = !prev || prev.lc !== lastCardKey(g);
  const link = location.origin + '/?room=' + R.id;
  let draw = '';
  if (g.lastCard) {
    draw = `<div class="t-draw${lcFresh ? ' ld-fresh' : ''}"><span class="t-draw-cap">${esc(nameOf(g.lastCard.pid))} drew</span>${cardHTML(g.lastCard.card, 'lg')}</div>`;
  }
  return `<div class="table-screen" id="table-screen">
  <div class="tf">
    <div class="tf-noise" aria-hidden="true"></div>
    <div class="tf-watermark" aria-hidden="true"><span>✺</span><b>SOCIETY</b></div>
    <div class="t-topbar">
      <div class="t-room" title="${esc(R.name)}">
        <span class="t-rname">${esc(R.name)}</span>
        <span class="code-chip">${esc(R.id)}</span>
        <button class="t-mini" data-act="copy-link" data-link="${esc(link)}">copy link</button>
      </div>
      <div class="t-info">${gameTopHTML(R, g, roundPop)}</div>
      <div class="t-ctrls">
        <button class="t-btn sound-btn" data-act="mute" aria-label="Toggle sound" title="Sound on/off"></button>
        <button class="t-btn" data-act="rules">Rules</button>
        <button class="t-btn danger" data-act="leave">Leave</button>
      </div>
    </div>
    <div class="t-opps">${others.map(p => seatHTML(R, p, g, prev, false)).join('')}</div>
    <div class="t-center">
      <div class="ts-deck">
        <div class="deck-pile ${g.deckCount ? '' : 'empty'}" title="deck"><i class="cb"></i><i class="cb"></i><i class="cb top"></i></div>
        <div class="deck-meta"><b>${g.deckCount}</b>cards</div>
      </div>
      ${draw}
    </div>
    <div class="t-hints">${hintHTML(R, g)}</div>
    <div class="t-me-wrap">${me ? seatHTML(R, me, g, prev, true) : ''}</div>
    <div class="t-feedwrap">${feedHTML(R)}</div>
  </div>
</div>`;
}
function animateDeals(playedFx) {
  const fresh = [...document.querySelectorAll('.table-screen .card.fresh')];
  if (!fresh.length) return;
  if (!playedFx) SFX.play('draw');
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const deckEl = document.querySelector('.ts-deck .deck-pile');
  if (reduce || !deckEl) return;
  const dr = deckEl.getBoundingClientRect();
  const sx = dr.left + dr.width / 2, sy = dr.top + dr.height / 2;
  fresh.forEach((el, i) => {
    const fr = el.getBoundingClientRect();
    if (!fr.width) return;
    const dx = sx - (fr.left + fr.width / 2), dy = sy - (fr.top + fr.height / 2);
    try {
      el.animate([
        { transform: `translate(${dx}px, ${dy}px) rotate(-24deg) scale(.6)`, opacity: .2 },
        { transform: 'translate(0,0) rotate(0deg) scale(1)', opacity: 1 }
      ], { duration: 460, delay: i * 130, easing: 'cubic-bezier(.2,.85,.3,1)', fill: 'backwards' });
    } catch (e) {}
  });
}

function renderRoom() {
  const R = S.room; if (!R) return;
  const v = $('#view-room');
  const prev = S.gsnap;
  if (R.status === 'waiting') {
    document.body.classList.remove('in-game');
    const known = S.seatIds;
    if (known && R.players.some(p => !known.includes(p.id))) SFX.play('join');
    v.innerHTML = topHTML(R) + waitingHTML(R);
    S.gsnap = null;
    renderModal();
    S.wasMyTurn = false;
    return;
  }
  if (R.game) {
    const g = R.game;
    document.body.classList.add('in-game');
    const curPlayers = {};
    for (const p of R.players) curPlayers[p.id] = { status: p.status, score: p.score, nc: (p.cards || []).length, nm: (p.mods || []).length, flip7: !!p.flip7 };
    const cur = { round: g.round, lc: lastCardKey(g), players: curPlayers };
    v.innerHTML = tableHTML(R, g, prev);
    S.gsnap = cur;
    renderModal();
    updateMuteBtn();
    const fx = g.fx;
    let playedFx = false;
    if (fx && fx.type) {
      if (S.fxSeq === null) S.fxSeq = fx.seq;
      else if (fx.seq !== S.fxSeq) { S.fxSeq = fx.seq; playFx(fx, R); playedFx = true; }
    }
    animateDeals(playedFx);
    const myTurn = !!(g.phase === 'turn' && g.awaiting && g.awaiting.type === 'hitstay' && g.awaiting.pid === R.you);
    if (myTurn && !S.wasMyTurn) SFX.play('turn');
    S.wasMyTurn = myTurn;
    if (prev && prev.round !== g.round) SFX.play('round');
    return;
  }
  v.innerHTML = '';
  renderModal();
}

/* ------------------------------ table gestures ----------------------------- */
function gestureState() {
  const R = S.room; if (!R || R.status !== 'playing') return null;
  const g = R.game; if (!g || g.phase !== 'turn' || !g.awaiting || g.awaiting.type !== 'hitstay' || g.awaiting.pid !== R.you) return null;
  if (S.rulesOpen || document.querySelector('.overlay')) return null;
  return { R, g, me: R.players.find(p => p.id === R.you) };
}
function canBankNow() {
  const s = gestureState();
  return !!(s && s.me && (s.me.cards.length + s.me.mods.length) > 0);
}
function haptic(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {} }
function tapRingAt(x, y, big) {
  const r = document.createElement('div');
  r.className = 'tap-ring' + (big ? ' hit' : '');
  r.style.left = x + 'px'; r.style.top = y + 'px';
  document.body.appendChild(r);
  setTimeout(() => r.remove(), 700);
}
function gestureHit() {
  if (!gestureState()) return;
  send({ t: 'hit' }); haptic(12); SFX.play('click');
}
function gestureBank() {
  if (!gestureState()) return;
  if (!canBankNow()) { toast('Draw a card first to bank'); SFX.play('err'); return; }
  send({ t: 'stay' }); haptic(24); SFX.play('stay');
}
let gHold = null, gLastTap = { t: 0, x: 0, y: 0 };
function cancelHold() {
  if (gHold) {
    if (gHold.timer) clearTimeout(gHold.timer);
    if (gHold.orb && gHold.orb.parentNode) gHold.orb.remove();
    gHold = null;
  }
}
function startHold(e) {
  const hold = { x: e.clientX, y: e.clientY, orb: null, fired: false, timer: null };
  hold.timer = setTimeout(() => {
    if (gHold !== hold || !gestureState()) { cancelHold(); return; }
    if (!canBankNow()) { cancelHold(); toast('Draw a card first to bank'); return; }
    const orb = document.createElement('div');
    orb.className = 'hold-orb';
    orb.innerHTML = `<svg viewBox="0 0 86 86" aria-hidden="true"><circle class="track" cx="43" cy="43" r="34"/><circle class="fill" cx="43" cy="43" r="34"/></svg><span>BANK</span>`;
    orb.style.left = hold.x + 'px'; orb.style.top = hold.y + 'px';
    document.body.appendChild(orb);
    hold.orb = orb;
    hold.timer = setTimeout(() => {
      if (gHold !== hold || !gestureState()) { cancelHold(); return; }
      if (!canBankNow()) { cancelHold(); toast('Draw a card first to bank'); return; }
      hold.fired = true;
      orb.classList.add('done');
      const label = orb.querySelector('span'); if (label) label.textContent = 'BANKED';
      gestureBank();
      setTimeout(() => { if (orb.parentNode) orb.remove(); if (gHold === hold) gHold = null; }, 320);
    }, 620);
  }, 150);
  gHold = hold;
}
const NO_GESTURE = 'button, a, input, textarea, select, [data-act], .overlay, .modal, .toast, .t-feedwrap';
document.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const tgt = e.target instanceof Element ? e.target : null;
  if (!tgt || tgt.closest(NO_GESTURE)) return;
  if (!gestureState()) return;
  cancelHold();
  if (canBankNow()) startHold(e);
}, { passive: true });
document.addEventListener('pointermove', (e) => {
  if (!gHold) return;
  if (Math.hypot(e.clientX - gHold.x, e.clientY - gHold.y) > 16) { gHold.moved = true; cancelHold(); }
}, { passive: true });
document.addEventListener('pointerup', (e) => {
  if (gHold) {
    const fired = gHold.fired;
    cancelHold();
    if (fired) return;
  }
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const tgt = e.target instanceof Element ? e.target : null;
  if (!tgt || tgt.closest(NO_GESTURE)) return;
  if (!gestureState()) return;
  const now = performance.now();
  const double = (now - gLastTap.t < 380) && Math.hypot(e.clientX - gLastTap.x, e.clientY - gLastTap.y) < 48;
  if (double) {
    gLastTap = { t: 0, x: 0, y: 0 };
    tapRingAt(e.clientX, e.clientY, true);
    gestureHit();
  } else {
    gLastTap = { t: now, x: e.clientX, y: e.clientY };
    tapRingAt(e.clientX, e.clientY, false);
  }
}, { passive: true });
document.addEventListener('pointercancel', () => { cancelHold(); gLastTap = { t: 0, x: 0, y: 0 }; }, { passive: true });
document.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (!gestureState()) return;
  if (e.key === 'h' || e.key === 'd' || e.key === 'ArrowUp') {
    e.preventDefault(); tapRingAt(innerWidth / 2, innerHeight * 0.55, true); gestureHit();
  } else if (e.key === 's' || e.key === ' ' || e.key === 'ArrowDown') {
    e.preventDefault(); gestureBank();
  }
});

/* ------------------------------ dramatic FX -------------------------------- */
const FX_CLEAR = () => { const l = document.getElementById('fx-layer'); if (l) l.innerHTML = ''; };
function playFx(fx, R) {
  const layer = document.getElementById('fx-layer') || (() => { const l = document.createElement('div'); l.id = 'fx-layer'; document.body.appendChild(l); return l; })();
  const targetPid = fx.target || fx.pid;
  const el = document.querySelector(`.seatx[data-seat="${targetPid}"]`);
  const r = el ? el.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight * 0.35, width: 0, height: 0, bottom: innerHeight * 0.5, right: innerWidth / 2 };
  const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
  const bx = Math.min(Math.max(cx, 155), Math.max(155, innerWidth - 155));
  const name = (pid) => (R.players.find(p => p.id === pid) || {}).name || 'Player';
  const felt = document.querySelector('.tf') || document.querySelector('.felt');
  const token = (S.fxToken = (S.fxToken || 0) + 1);
  const clearIn = (ms) => setTimeout(() => { if (S.fxToken === token) FX_CLEAR(); }, ms);
  const flashMat = (cls, ms) => { if (el) { el.classList.add(cls); setTimeout(() => el.classList.remove(cls), ms); } };
  const fxSound = { bust: 'bust', freeze: 'freeze', flip3: 'flip3', second: 'second', flip7: 'flip7' }[fx.type];
  if (fxSound) SFX.play(fxSound);
  else if (fx.type === 'action') SFX.play(fx.action === 'second' ? 'second' : 'action');
  const stampShake = () => { if (felt) { felt.classList.remove('fx-shake'); void felt.offsetWidth; felt.classList.add('fx-shake'); setTimeout(() => felt.classList.remove('fx-shake'), 620); } };
  if (fx.type === 'bust') {
    const debris = Array.from({ length: 18 }, (_, i) => {
      const a = (i / 18) * Math.PI * 2 + (i % 3) * 0.18, d = 100 + ((i * 37) % 110);
      return `<i style="--dx:${Math.round(Math.cos(a) * d)}px;--dy:${Math.round(Math.sin(a) * d)}px;--r:${(i * 73) % 360}deg;--c:${['#ffd166', '#ff8a3d', '#ff5b2e', '#ffe9a8'][i % 4]}"></i>`;
    }).join('');
    layer.innerHTML = `<div class="fx fx-bust">
      <div class="fx-burst" style="--x:${cx}px;--y:${cy}px"></div>
      <div class="fx-debris" style="--x:${cx}px;--y:${cy}px">${debris}</div>
      <div class="fx-stamp" style="--x:${cx}px;--y:${cy - 34}px">BUST<span>!</span></div>
      <div class="fx-tomb" style="--x:${cx}px;--y:${Math.round(r.bottom - 4)}px">
        <div class="stone"><b>RIP</b><span>${esc(name(fx.pid))}</span></div><i class="mound"></i>
      </div>
    </div>`;
    stampShake();
    clearIn(1850);
    return;
  }
  if (fx.type === 'freeze') {
    const flakes = Array.from({ length: 11 }, (_, i) => {
      const a = (i / 11) * Math.PI * 2, d = 74 + ((i * 29) % 70);
      return `<span class="fx-flake" style="--dx:${Math.round(Math.cos(a) * d)}px;--dy:${Math.round(Math.sin(a) * d)}px;--r:${i * 42}deg;--dl:${(i % 4) * 45}ms">${iconSVG('freeze')}</span>`;
    }).join('');
    layer.innerHTML = `<div class="fx fx-freeze">
      <div class="fx-ring" style="--x:${cx}px;--y:${cy}px"></div>
      <div class="fx-flakes" style="--x:${cx}px;--y:${cy}px">${flakes}</div>
      <div class="fx-banner ice" style="--x:${bx}px;--y:${Math.max(cy - 130, 46)}px"><span class="fx-ic">${iconSVG('freeze')}</span> FROZEN!</div>
    </div>`;
    flashMat('fx-iced', 1500);
    clearIn(1600);
    return;
  }
  if (fx.type === 'flip3') {
    const bolts = [0, 1, 2].map((i) => `<span class="fx-bolt" style="top:${12 + i * 18}%;left:${10 + i * 26}%;--dl:${i * 90}ms;--rot:${i % 2 ? 14 : -12}deg">${iconSVG('flip3')}</span>`).join('');
    layer.innerHTML = `<div class="fx fx-flip3">
      <div class="fx-flash"></div>
      <div class="fx-bolts">${bolts}</div>
      <div class="fx-ring violet" style="--x:${cx}px;--y:${cy}px"></div>
      <div class="fx-banner violet" style="--x:${bx}px;--y:${Math.max(cy - 130, 46)}px"><span class="fx-ic">${iconSVG('flip3')}</span> FLIP THREE!</div>
    </div>`;
    flashMat('fx-zap', 1400);
    clearIn(1450);
    return;
  }
  if (fx.type === 'second') {
    layer.innerHTML = `<div class="fx fx-second">
      <div class="fx-ring teal" style="--x:${cx}px;--y:${cy}px"></div>
      <div class="fx-shield" style="--x:${cx}px;--y:${cy}px">${iconSVG('second')}</div>
      <div class="fx-banner teal" style="--x:${bx}px;--y:${Math.max(cy - 125, 46)}px">SECOND CHANCE!</div>
    </div>`;
    flashMat('fx-shielded', 1200);
    clearIn(1250);
    return;
  }
  if (fx.type === 'flip7') {
    layer.innerHTML = `<div class="fx fx-flip7">
      ${confettiHTML(44, GOLD_COLORS)}
      <div class="fx-rays" style="--x:${cx}px;--y:${cy}px"></div>
      <div class="fx-banner gold" style="--x:${bx}px;--y:${Math.max(cy - 100, 60)}px"><span class="fx-ic">${iconSVG('flip3')}</span> FLIP 7! <b>+15</b></div>
    </div>`;
    flashMat('fx-iced', 400);
    clearIn(2200);
    return;
  }
  if (fx.type === 'action') {
    const label = fx.action === 'freeze' ? 'FREEZE' : fx.action === 'flip3' ? 'FLIP THREE' : 'SECOND CHANCE';
    const cls = fx.action === 'freeze' ? 'ice' : fx.action === 'flip3' ? 'violet' : 'teal';
    layer.innerHTML = `<div class="fx fx-action">
      <div class="fx-banner top ${cls}"><span class="fx-ic">${iconSVG(fx.action === 'second' ? 'second' : fx.action)}</span> ${esc(name(fx.pid))} plays ${label}!</div>
    </div>`;
    clearIn(1100);
  }
}

function renderModal() {
  const root = $('#modal-root');
  let key = '', html = '';
  const R = S.room;
  if (S.rulesOpen) {
    key = 'rules'; html = rulesModalHTML();
  } else if (S.view === 'room' && R && R.game) {
    const g = R.game;
    const nameOf = (pid) => (R.players.find(p => p.id === pid) || {}).name || 'Player';
    if (g.awaiting && g.awaiting.type === 'choose' && g.awaiting.pid === R.you) {
      const a = g.awaiting;
      key = `choose|${g.round}|${a.action}|${a.pid}|${a.eligible.join(',')}`;
      html = `
      <div class="overlay" data-act="noop">
        <div class="modal">
          <h3>${a.action === 'freeze' ? '❄️ Freeze someone' : '⚡ Flip Three someone'}</h3>
          <p class="sub">${a.action === 'freeze' ? 'They bank their points and are out for the round.' : 'They must flip three cards right now.'} Pick an active player (you can pick yourself).</p>
          <div class="choose-zone">
            ${a.eligible.map(pid => `<button class="btn violet" data-act="choose" data-target="${esc(pid)}">${esc(nameOf(pid))}${pid === R.you ? ' (you)' : ''}</button>`).join('')}
          </div>
        </div>
      </div>`;
    } else if ((g.phase === 'roundEnd' || g.phase === 'ended') && g.roundSummary) {
      const sum = g.roundSummary; const ended = g.phase === 'ended';
      key = ended
        ? `ended|${sum.round}|${g.winnerId}|${sum.rows.map(r => r.total).join(',')}`
        : `round|${sum.round}|${sum.rows.map(r => r.total).join(',')}`;
      const rows = sum.rows.map((r, i) => {
        const leader = ended ? (r.pid === g.winnerId) : false;
        return `<div class="score-row ${leader ? 'leader' : ''}" style="--i:${i}">
        <span class="s-name">${leader ? '<span class="win-star">★</span> ' : ''}${esc(r.name)}${r.pid === R.you ? ' <span class="p-tag you">you</span>' : ''}${r.flip7 ? ' <span class="st flip7">Flip 7 +15</span>' : ''}${r.status === 'busted' ? ' <span class="st bust">bust</span>' : ''}</span>
        <span class="s-round">${r.roundScore > 0 ? '+' + r.roundScore : '0'}</span>
        <span class="s-total">${r.total}</span>
      </div>`;
      }).join('');
      const me = R.players.find(p => p.id === R.you) || {};
      let banner = '';
      if (ended) {
        const w = sum.rows.find(r => r.pid === g.winnerId) || {};
        banner = `<div class="summary-banner win"><span class="win-star">★</span> ${esc(w.name)} wins with ${w.total} points!</div>`;
      } else if (sum.flip7Pid) {
        const fw = sum.rows.find(r => r.pid === sum.flip7Pid) || {};
        banner = `<div class="summary-banner">🎉 ${esc(fw.name)} flipped 7 — +15 bonus, round over for everyone!</div>`;
      } else if (sum.tiebreak) {
        banner = `<div class="summary-banner">⚖️ Tied at the top — another round decides it.</div>`;
      }
      let foot = '';
      if (ended) {
        foot = me.isHost
          ? `<button class="btn gold" data-act="restart">Start rematch</button><span class="cd-note">Everyone in the room is carried into the rematch.</span>`
          : `<span class="cd-note">Waiting for the host to start a rematch…</span><button class="btn ghost small" data-act="leave">Leave room</button>`;
      } else {
        foot = `<span class="cd-note">Next round starts in <b id="cd-next">…</b></span>`
          + (me.isHost
            ? `<button class="btn gold small skip-btn" data-act="skip">Skip the wait <span aria-hidden="true">→</span></button>`
            : `<span class="cd-note">Host can skip the wait</span>`);
      }
      html = `
      <div class="overlay">
        ${ended ? confettiHTML(64) : ''}
        <div class="modal wide">
          <div class="eyebrow" style="margin-bottom:6px">${ended ? 'Game over' : 'Round ' + sum.round + ' complete'}</div>
          <h3>${ended ? 'We have a winner' : 'Scores are in'}</h3>
          <p class="sub">${ended ? 'Round score added to the totals — final table below.' : 'Round points added to running totals.'}</p>
          ${banner}
          <div class="score-head"><span>Player</span><span>Round</span><span>Total</span></div>
          <div class="score-table">${rows}</div>
          <div class="modal-foot">${foot}</div>
        </div>
      </div>`;
    }
  }
  if (key === S.modalKey) return;
  S.modalKey = key;
  root.innerHTML = html;
  if (key.startsWith('ended|')) SFX.play('win');
}

function rulesModalHTML() {
  return `
  <div class="overlay" data-act="noop">
    <div class="modal wide rules">
      <button class="modal-close" data-act="close-rules" aria-label="Close">✕</button>
      <div class="eyebrow" style="margin-bottom:6px">Flip 7 · how to play</div>
      <h3>Press your luck</h3>
      <p class="sub">First to <b>200 points</b> at the end of a round wins. 3–8 players (works with 2 too), ~5 minutes.</p>
      <h4>The goal</h4>
      <p>Collect Number cards without repeating a number. Sum of your numbers = points. Draw a duplicate → <b>bust</b>, you score 0 that round.</p>
      <h4>Your turn</h4>
      <ul>
        <li><b>Hit</b> — draw one card. If it's a duplicate you bust (unless a Second Chance saves you).</li>
        <li><b>Stay</b> — bank your points and sit out the rest of the round (needs at least one card in front of you).</li>
        <li>Play passes clockwise, one card per hit. Action cards resolve immediately.</li>
      </ul>
      <h4>Deck · 94 cards</h4>
      <div class="pill-list">
        <span>0 ×1 · 1 ×1 · 2 ×2 · … · 12 ×12 (79 numbers)</span>
        <span>+2 +4 +6 +8 +10 (×1 each)</span>
        <span>×2 (×1)</span>
        <span>❄ Freeze ×3</span>
        <span>⚡ Flip Three ×3</span>
        <span>🛡 Second Chance ×3</span>
      </div>
      <h4>Action cards — play on any active player (yourself included)</h4>
      <ul>
        <li><b>❄ Freeze</b> — that player banks their points and is out of the round.</li>
        <li><b>⚡ Flip Three</b> — that player must flip 3 cards right now, one at a time; stop early if they bust or Flip 7.</li>
        <li><b>🛡 Second Chance</b> — keep it. It cancels one duplicate bust (discard it and the duplicate). A second one is discarded.</li>
      </ul>
      <h4>Scoring at round end</h4>
      <ul>
        <li>Busted → 0. Everyone else adds up their Number cards.</li>
        <li>If you hold <b>×2</b>, double your Number cards first.</li>
        <li>Then add any <b>+2…+10</b> bonus cards.</li>
        <li><b>Flip 7:</b> 7 unique Number cards → +15 bonus and the round ends immediately for everyone.</li>
      </ul>
      <div class="modal-foot" style="margin-top:16px"><span class="cd-note">Modifiers &amp; action cards never count toward the 7 numbers.</span><button class="btn gold small" data-act="close-rules">Got it</button></div>
    </div>
  </div>`;
}

/* ------------------------------- clock / ticker ------------------------------ */
setInterval(() => {
  const g = S.room && S.room.game;
  if (g && g.nextRoundAt) {
    const el = document.getElementById('cd-next');
    if (el) el.textContent = Math.max(0, Math.ceil((g.nextRoundAt - Date.now()) / 1000)) + 's';
  }
  if (S.room && S.room.autoStartAt) {
    const el = document.getElementById('cd-auto');
    if (el) el.textContent = Math.max(0, Math.ceil((S.room.autoStartAt - Date.now()) / 1000)) + 's';
  }
}, 300);

/* --------------------------------- actions --------------------------------- */
document.addEventListener('input', (e) => {
  if (e.target && e.target.id === 'name-input') {
    S.name = e.target.value.replace(/[<>"'`\\]/g, '').slice(0, 16);
    localStorage.setItem('sg_name', S.name);
  }
});
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  if (act === 'noop') return;
  if (act === 'mute') {
    const m = SFX.toggle(); updateMuteBtn(); SFX.play('ui');
    toast(m ? 'Sound off' : 'Sound on'); return;
  }
  if (!['hit', 'stay', 'choose', 'mute'].includes(act)) SFX.play('click');
  if (act === 'stay') SFX.play('stay');
  if (act === 'choose') SFX.play('ui');
  if (act === 'home') { if (S.room) doLeave(); else showLobby(); return; }
  if (act === 'quick' || act === 'play-flip7') { send({ t: 'quick', name: S.name }); return; }
  if (act === 'create') {
    send({ t: 'create', name: S.name, roomName: ($('#room-name-input') || {}).value || '' });
    return;
  }
  if (act === 'join') {
    const code = (el.dataset.room || ($('#join-code') || {}).value || '').toUpperCase().trim();
    if (code.length !== 4) { toast('Enter a 4-letter room code'); return; }
    send({ t: 'join', roomId: code, name: S.name });
    return;
  }
  if (act === 'add-bot') { send({ t: 'add_bot' }); return; }
  if (act === 'kick') { const pid = el.dataset.pid; if (pid) send({ t: 'kick', pid }); return; }
  if (act === 'rules') { S.rulesOpen = true; renderModal(); return; }
  if (act === 'close-rules') { S.rulesOpen = false; renderModal(); return; }
  if (act === 'copy-link') {
    const link = el.dataset.link || location.href;
    (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(() => toast('Invite link copied')).catch(() => { window.prompt('Copy this link:', link); });
    return;
  }
  if (act === 'leave') { doLeave(); return; }
  if (act === 'ready') {
    const me = S.room && S.room.players.find(p => p.id === S.room.you);
    if (me) send({ t: 'ready', ready: !me.ready });
    return;
  }
  if (act === 'start') { send({ t: 'start' }); return; }
  if (act === 'restart') { send({ t: 'restart' }); return; }
  if (act === 'skip') { send({ t: 'skip' }); return; }
  if (act === 'hit') { send({ t: 'hit' }); return; }
  if (act === 'stay') { send({ t: 'stay' }); return; }
  if (act === 'choose') { const target = el.dataset.target; if (target) send({ t: 'choose', target }); return; }
});

function doLeave() {
  const R = S.room;
  if (R && R.status === 'playing' && R.game && R.game.phase !== 'ended') {
    if (!window.confirm('Leave the game? Your seat stays as away until you come back — you can refresh to rejoin.')) return;
  }
  send({ t: 'leave' });
  setSession(null);
  S.rulesOpen = false;
  showLobby();
}

document.addEventListener('pointerdown', () => SFX.unlock(), { capture: true, passive: true });
document.addEventListener('keydown', () => SFX.unlock());

/* ---------------------------------- boot ----------------------------------- */
renderLobby();
updateMuteBtn();
connect();
