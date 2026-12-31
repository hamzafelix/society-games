'use strict';
// Protocol-level simulation test for Society Games (Flip 7)
const WebSocket = require('ws');
const { spawn } = require('child_process');
const path = require('path');
const PORT = 3911;
const BASE = `http://127.0.0.1:${PORT}`;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(BASE + '/healthz');
      if (r.ok) return;
    } catch (e) {}
    await sleep(100);
  }
  throw new Error('server did not start');
}

class Bot {
  constructor(name) {
    this.name = name; this.ws = null; this.state = null; this.pid = null;
    this.lastKey = ''; this.errors = []; this.ended = false;
    this.policy = name.length; // vary
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
      this.ws.on('message', (data) => {
        let m; try { m = JSON.parse(String(data)); } catch (e) { return; }
        if (m.t === 'joined') { this.pid = m.pid; this.roomId = m.roomId; }
        if (m.t === 'error') { this.errors.push(m.message); }
        if (m.t === 'roomstate') { this.state = m.room; this.act(); }
      });
    });
  }
  send(o) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  act() {
    const s = this.state; const g = s && s.game;
    if (!g || !g.awaiting) return;
    if (g.awaiting.pid !== this.pid) return;
    const key = JSON.stringify([g.round, g.awaiting, g.deckCount, g.discardCount, g.roundSummary && g.roundSummary.round, s.players.map(p => p.id + p.status + p.cards.join('.'))]);
    if (key === this.lastKey) return;
    this.lastKey = key;
    const me = s.players.find(p => p.id === this.pid);
    setTimeout(() => {
      if (this.ended || !this.state) return;
      if (g.awaiting.type === 'hitstay') {
        const n = me.cards.length + me.mods.length;
        // mix policies so we exercise stay/hit/bust/flip7
        const wantStay = (n >= 3) && (Math.random() < 0.55 + (this.policy % 4) * 0.05);
        this.send({ t: wantStay ? 'stay' : 'hit' });
      } else if (g.awaiting.type === 'choose') {
        const elig = g.awaiting.eligible;
        const tgt = elig[Math.floor(Math.random() * elig.length)];
        this.send({ t: 'choose', target: tgt });
      }
    }, 5);
  }
}

async function runRoom(players) {
  const bots = players.map(n => new Bot(n));
  for (const b of bots) await b.connect();
  bots[0].send({ t: 'create', name: 'P0', roomName: 'Test room' });
  await sleep(60);
  const roomId = bots[0].roomId;
  if (!roomId) throw new Error('no room created');
  for (let i = 1; i < bots.length; i++) {
    bots[i].send({ t: 'join', roomId, name: 'P' + i });
    await sleep(40);
  }
  // lobby listing check
  const lobbyBot = new Bot('lobby');
  await lobbyBot.connect();
  await sleep(100);
  let lobbyFound = false;
  await new Promise((resolve) => {
    lobbyBot.ws.on('message', (d) => {
      try { const m = JSON.parse(String(d)); if (m.t === 'lobby' && m.rooms.some(r => r.id === roomId)) lobbyFound = true; } catch (e) {}
    });
    bot_lobby_msg(lobbyBot, roomId, resolve);
  });
  bots[0].send({ t: 'start' });
  // wait for game end
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    await sleep(100);
    if (bots.every(b => b.state && b.state.status === 'ended')) break;
  }
  const s = bots[0].state;
  const out = {
    roomId, ended: s.status === 'ended', round: s.game.round, winnerId: s.game.winnerId,
    players: s.players.map(p => ({ name: p.name, score: p.score })),
    errors: bots.flatMap(b => b.errors), lobbyFound,
    log: s.log.slice(-3).map(l => l.text),
  };
  for (const b of bots) { b.ended = true; b.ws.close(); }
  lobbyBot.ws.close();
  return out;
}

// helper to wait for a lobby message
function bot_lobby_msg(bot, roomId, resolve) {
  // poll bot? simplest: resolve shortly (lobby message may have arrived before this call)
  setTimeout(resolve, 300);
}


async function runBotRoom() {
  const host = new Bot('HostBot');
  await host.connect();
  host.send({ t: 'create', name: '' }); // optional name → server assigns a guest name
  await sleep(150);
  const rid = host.roomId;
  if (!rid) throw new Error('bot room not created');
  host.send({ t: 'add_bot' });
  await sleep(80);
  host.send({ t: 'add_bot' });
  await sleep(200);
  const st = host.state;
  if (!st || st.players.length !== 3) throw new Error('bots not added: ' + (st ? st.players.length : 'no state'));
  const bots = st.players.filter(p => p.isBot);
  const hostP = st.players.find(p => p.id === host.pid);
  if (bots.length !== 2) throw new Error('expected 2 bots');
  if (!hostP.name || hostP.name === 'Player') throw new Error('guest name not assigned: ' + JSON.stringify(hostP.name));
  host.send({ t: 'start' });
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    await sleep(60);
    if (host.state && host.state.status === 'ended') break;
  }
  const s = host.state;
  const ok = s.status === 'ended' && s.players.some(p => p.score >= 200) && s.players.length === 3 && s.players.every(p => p.name.length > 0) && host.errors.length === 0;
  host.ended = true; host.ws.close();
  return { ok, rid, hostName: hostP.name, players: s.players.map(p => ({ n: p.name, s: p.score, bot: p.isBot })), errors: host.errors, rounds: s.game ? s.game.round : null };
}

(async () => {
  // deck unit check
  const { buildDeck } = require(path.join(__dirname, '..', 'server.js'));
  const deck = buildDeck();
  const counts = {};
  for (const c of deck) { const k = c.kind === 'num' ? 'n' + c.v : c.kind === 'mod' ? 'm' + c.m : 'a' + c.a; counts[k] = (counts[k] || 0) + 1; }
  console.log('deck total', deck.length, 'num total', Object.entries(counts).filter(([k]) => k[0] === 'n').reduce((a, [, v]) => a + v, 0));

  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), ROUND_DELAY_MS: '40', BOT_DELAY_MS: '12', PAUSE_SCALE: '0.02' }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', d => console.error('[srv]', String(d).trim()));
  await waitHealth();
  console.log('server up');
  let fails = 0;
  for (let i = 0; i < 8; i++) {
    try {
      const res = await runRoom(['A', 'B', 'C']);
      const ok = res.ended && res.players.length === 3 && res.players.some(p => p.score >= 200) && res.lobbyFound && res.errors.length === 0;
      console.log(`room ${i + 1}:`, ok ? 'OK' : 'FAIL', JSON.stringify(res.players), 'rounds', res.round, 'errors', res.errors, 'lobby', res.lobbyFound);
      if (!ok) { fails++; console.log(' tail log:', res.log); }
    } catch (e) {
      fails++; console.error('room err', e.message);
    }
  }
  // bot players + optional name test
  try {
    const br = await runBotRoom();
    console.log('bot room:', br.ok ? 'OK' : 'FAIL', JSON.stringify(br));
    if (!br.ok) fails++;
  } catch (e) { fails++; console.error('bot room err', e.message); }
  srv.kill();
  console.log(fails ? `FAILED ${fails}` : 'ALL SIMS PASSED');
  process.exit(fails ? 1 : 0);
})();
