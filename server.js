'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = parseInt(process.env.PORT || '3000', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_PLAYERS = 8;
const TARGET_SCORE = 200;
const ROUND_DELAY_MS = parseInt(process.env.ROUND_DELAY_MS || '8000', 10);
const AUTO_START_MS = 4000;
const BOT_DELAY_MS = parseInt(process.env.BOT_DELAY_MS || '850', 10);
const DISCONNECT_GRACE_MS = 20000; // time to refresh/reconnect before an away player is auto-played
/* dramatic pauses so everyone can watch the FX (scaled to ~0 in tests) */
const PAUSE_SCALE = parseFloat(process.env.PAUSE_SCALE || '1');
const HOLD = (ms) => Math.max(5, Math.round(ms * PAUSE_SCALE));
const BUST_HOLD_MS = HOLD(1700);
const FLIP3_HOLD_MS = HOLD(1300);
const FLIP_STEP_MS = HOLD(620);
const SECOND_HOLD_MS = HOLD(950);
const FLIP7_HOLD_MS = HOLD(1800);
const ACTION_HOLD_MS = HOLD(600);

/* ---------------------------------- static ---------------------------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return; }
  let p = decodeURIComponent(u.pathname);
  if (p === '/') p = '/index.html';
  const f = path.normalize(path.join(PUBLIC_DIR, p));
  if (!f.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end(); return; }
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});

/* --------------------------------- helpers --------------------------------- */
const ROOM_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function makeRoomCode() {
  let s = '';
  for (let i = 0; i < 4; i++) s += ROOM_ALPHA[crypto.randomInt(ROOM_ALPHA.length)];
  return s;
}
function uid(n = 10) { return crypto.randomBytes(n).toString('hex'); }
function cleanName(s, fallback = '') {
  if (typeof s !== 'string') return fallback;
  const v = s.replace(/[<>"'`\\]/g, '').trim().slice(0, 16);
  return v || fallback;
}
const GUEST_ADJ = ['Lucky', 'Swift', 'Sneaky', 'Mellow', 'Fuzzy', 'Cosmic', 'Turbo', 'Quiet', 'Brave', 'Ninja', 'Salty', 'Peppy', 'Zesty', 'Royal', 'Wild', 'Sunny', 'Calm', 'Spicy'];
const GUEST_NOUN = ['Otter', 'Fox', 'Panda', 'Tiger', 'Moose', 'Koala', 'Gecko', 'Owl', 'Wolf', 'Bear', 'Falcon', 'Raccoon', 'Comet', 'Bagel', 'Noodle', 'Cactus', 'Penguin', 'Dolphin'];
function randomGuestName() {
  return GUEST_ADJ[crypto.randomInt(GUEST_ADJ.length)] + ' ' + GUEST_NOUN[crypto.randomInt(GUEST_NOUN.length)];
}
function cleanRoomName(s) {
  if (typeof s !== 'string') return '';
  return s.replace(/[<>"'`\\]/g, '').trim().slice(0, 28);
}
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ----------------------------------- rooms ---------------------------------- */
const rooms = new Map(); // id -> room
const conns = new Set(); // all websocket conns

function makeRoom(name, quick) {
  let id;
  do { id = makeRoomCode(); } while (rooms.has(id));
  const room = {
    id, name: name || 'Game room', quick: !!quick, createdAt: Date.now(),
    hostId: null, seats: [], players: {}, status: 'waiting',
    game: null, log: [], logSeq: 0, timers: {}, autoStartAt: null,
  };
  rooms.set(id, room);
  return room;
}
function log(room, text, card) {
  room.log.push({ id: ++room.logSeq, ts: Date.now(), text, card: card || null });
  if (room.log.length > 60) room.log.splice(0, room.log.length - 60);
}
function delRoom(room) {
  room.deleted = true;
  clearTimeout(room.timers && room.timers.autoStart);
  clearTimeout(room.timers && room.timers.grace);
  clearTimeout(room.timers && room.timers.waitSweep);
  clearTimeout(room.botTimer);
  if (room.game && room.game.timer) clearTimeout(room.game.timer);
  if (room.game && room.game.pauseTimer) clearTimeout(room.game.pauseTimer);
  for (const pid of room.seats) {
    const p = room.players[pid];
    if (p && p.conn) { p.conn.roomId = null; p.conn.pid = null; }
  }
  rooms.delete(room.id);
}

function lobbyRooms() {
  return [...rooms.values()]
    .filter(r => r.seats.length > 0)
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, 24)
    .map(r => ({
      id: r.id, name: r.name, quick: r.quick, status: r.status,
      players: r.seats.length, max: MAX_PLAYERS,
      host: r.hostId ? (r.players[r.hostId] || {}).name || '' : '',
      round: r.game ? r.game.round : null,
    }));
}
function lobbySend(conn) {
  send(conn, { t: 'lobby', rooms: lobbyRooms() });
}
function broadcastLobby() {
  for (const c of conns) if (!c.roomId) lobbySend(c);
}

function stateFor(room, you) {
  const g = room.game;
  return {
    t: 'roomstate',
    room: {
      id: room.id, name: room.name, quick: room.quick, status: room.status, hostId: room.hostId,
      you, seats: room.seats.slice(), maxPlayers: MAX_PLAYERS, targetScore: TARGET_SCORE,
      autoStartAt: room.autoStartAt || null,
      players: room.seats.map(pid => {
        const p = room.players[pid]; const ps = g ? g.pstate[pid] : null;
        return {
          id: pid, name: p.name, connected: p.connected, ready: !!p.ready, isBot: !!p.isBot, isHost: pid === room.hostId,
          score: p.score || 0, cards: ps ? ps.cards.slice() : [], mods: ps ? ps.mods.slice() : [],
          second: ps ? ps.second : 0, status: ps ? ps.status : 'active', flip7: ps ? !!ps.flip7 : false,
          roundScore: ps ? ps.roundScore : null,
        };
      }),
      game: g ? {
        round: g.round, phase: g.phase,
        dealerPid: room.seats[g.dealerIdx] || null, turnPid: g.turnPid || null,
        awaiting: g.awaiting ? { pid: g.awaiting.pid, type: g.awaiting.type, action: g.awaiting.action || null, eligible: g.awaiting.eligible || null } : null,
        deckCount: g.deck.length, discardCount: g.discard.length,
        roundSummary: g.roundSummary, winnerId: g.winnerId || null, nextRoundAt: g.nextRoundAt || null,
        lastCard: g.lastCard || null, tiebreak: !!g.tiebreak,
        fx: g.fx || null, pausing: !!g.pausing,
      } : null,
      log: room.log.slice(-40),
    },
  };
}
function broadcastRoom(room) {
  if (room.deleted) return;
  for (const pid of room.seats) {
    const p = room.players[pid];
    if (p && p.conn && p.conn.ws && p.conn.ws.readyState === 1) sendConn(p.conn, stateFor(room, pid));
  }
}
function send(conn, obj) { sendConn(conn, obj); }
function sendConn(conn, obj) {
  try { if (conn.ws && conn.ws.readyState === 1) conn.ws.send(JSON.stringify(obj)); } catch (e) {}
}
function err(conn, message) { sendConn(conn, { t: 'error', message }); }

/* ------------------------------ flip 7 deck/logic ----------------------------- */
function buildDeck() {
  const d = [];
  d.push({ kind: 'num', v: 0 });
  for (let v = 1; v <= 12; v++) for (let i = 0; i < v; i++) d.push({ kind: 'num', v });
  for (const m of ['+2', '+4', '+6', '+8', '+10', 'x2']) d.push({ kind: 'mod', m });
  for (let i = 0; i < 3; i++) {
    d.push({ kind: 'act', a: 'freeze' });
    d.push({ kind: 'act', a: 'flip3' });
    d.push({ kind: 'act', a: 'second' });
  }
  return d; // 94 cards
}

function newGame(room) {
  if (room.game && room.game.timer) clearTimeout(room.game.timer);
  if (room.game && room.game.pauseTimer) clearTimeout(room.game.pauseTimer);
  clearTimeout(room.timers.autoStart);
  clearTimeout(room.botTimer);
  room.botKey = '';
  room.autoStartAt = null;
  for (const pid of room.seats) room.players[pid].score = 0;
  room.status = 'playing';
  room.game = {
    round: 0, dealerIdx: crypto.randomInt(room.seats.length), phase: 'idle',
    pstate: {}, deck: [], discard: [], stack: [], turnPid: null, awaiting: null,
    pendingAdvance: false, roundSummary: null, winnerId: null, nextRoundAt: null, lastCard: null,
    tiebreak: false, timer: null, startedAt: Date.now(),
    fx: null, fxSeq: 0, pausing: false, pauseTimer: null,
  };
  log(room, '🎲 New game started — first to 200 wins!');
  startNextRound(room);
}

function resetPstate(room) {
  const g = room.game; g.pstate = {};
  for (const pid of room.seats) g.pstate[pid] = { cards: [], mods: [], second: 0, status: 'active', flip7: false, roundScore: null };
}

function startNextRound(room) {
  const g = room.game; const n = room.seats.length;
  g.round += 1;
  if (g.round > 1) g.dealerIdx = (g.dealerIdx + 1) % n;
  room.botKey = '';
  g.phase = 'deal';
  g.pausing = false; if (g.pauseTimer) { clearTimeout(g.pauseTimer); g.pauseTimer = null; }
  g.fx = null;
  resetPstate(room);
  g.deck = shuffle(buildDeck()); g.discard = []; g.stack = []; g.awaiting = null;
  g.pendingAdvance = false; g.roundSummary = null; g.nextRoundAt = null; g.lastCard = null;
  g.turnPid = null; g.tiebreak = false;
  const order = [];
  for (let k = 1; k <= n; k++) order.push(room.seats[(g.dealerIdx + k) % n]);
  g.stack.push({ t: 'deal', order, i: 0 });
  log(room, `— Round ${g.round} — dealer: ${room.players[room.seats[g.dealerIdx]].name}`);
  drain(room);
}

function nextActiveFrom(room, fromIdx) {
  const g = room.game; const n = room.seats.length;
  for (let k = 1; k <= n; k++) {
    const pid = room.seats[(fromIdx + k) % n];
    if (g.pstate[pid] && g.pstate[pid].status === 'active') return pid;
  }
  return null;
}

function drawCard(room) {
  const g = room.game;
  if (!g.deck.length) {
    if (g.discard.length) { g.deck = shuffle(g.discard); g.discard = []; log(room, '🔄 Deck exhausted — discard pile reshuffled'); }
    else { g.deck = shuffle(buildDeck()); }
  }
  return g.deck.pop();
}

function drawFor(room, pid, ctx) {
  const card = drawCard(room);
  applyCard(room, pid, card, ctx);
}

function emitFx(room, fx) {
  const g = room.game; if (!g) return;
  g.fxSeq = (g.fxSeq || 0) + 1;
  g.fx = { ...fx, seq: g.fxSeq, ts: Date.now() };
}
function pauseDrain(room, ms) {
  const g = room.game; if (!g) return;
  g.pausing = true;
  clearTimeout(g.pauseTimer);
  g.pauseTimer = setTimeout(() => {
    if (room.deleted || room.game !== g) return;
    g.pausing = false; g.pauseTimer = null;
    drain(room);
    sync(room);
  }, ms);
}
function holdEndRound(room, flip7Pid, ms) {
  const g = room.game; if (!g) return;
  g.pausing = true;
  clearTimeout(g.pauseTimer);
  g.pauseTimer = setTimeout(() => {
    if (room.deleted || room.game !== g) return;
    g.pausing = false; g.pauseTimer = null;
    endRound(room, flip7Pid);
    sync(room);
  }, ms);
}

function applyCard(room, pid, card, ctx) {
  const g = room.game; const ps = g.pstate[pid]; const name = room.players[pid].name;
  g.lastCard = { pid, card, ts: Date.now() };
  if (card.kind === 'num') {
    if (ps.cards.includes(card.v)) {
      if (ps.second > 0) {
        ps.second -= 1; g.discard.push(card);
        log(room, `🛡️ ${name} drew ${card.v} — Second Chance saves them!`, card);
        emitFx(room, { type: 'second', pid });
        pauseDrain(room, SECOND_HOLD_MS);
      } else {
        ps.status = 'busted'; g.discard.push(card);
        log(room, `💥 ${name} drew ${card.v} — BUST!`, card);
        emitFx(room, { type: 'bust', pid, card: card.v });
        pauseDrain(room, BUST_HOLD_MS);
      }
      return;
    }
    ps.cards.push(card.v);
    log(room, `${name} drew ${card.v}`, card);
    if (ps.cards.length >= 7) {
      ps.flip7 = true;
      log(room, `🎉 ${name} FLIPPED 7! Round ends — +15 bonus`, card);
      emitFx(room, { type: 'flip7', pid });
      holdEndRound(room, pid, FLIP7_HOLD_MS);
    }
    return;
  }
  if (card.kind === 'mod') {
    ps.mods.push(card.m);
    log(room, `${name} drew ${card.m === 'x2' ? '×2' : card.m} bonus`, card);
    return;
  }
  // action card
  g.discard.push(card);
  if (card.a === 'second') {
    if (ps.second > 0) log(room, `${name} drew Second Chance — already has one, discarded`, card);
    else {
      ps.second = 1; log(room, `🛡️ ${name} drew Second Chance`, card);
      emitFx(room, { type: 'action', action: 'second', pid });
      pauseDrain(room, ACTION_HOLD_MS);
    }
    return;
  }
  log(room, `${name} drew ${card.a === 'freeze' ? '❄️ Freeze' : '⚡ Flip Three'}`, card);
  emitFx(room, { type: 'action', action: card.a, pid });
  const elig = room.seats.filter(p => g.pstate[p].status === 'active');
  if (elig.length <= 1) { resolveAction(room, card.a, elig[0] || pid, pid); return; }
  g.awaiting = { pid, type: 'choose', action: card.a, eligible: elig };
  pauseDrain(room, ACTION_HOLD_MS);
}

function resolveAction(room, action, targetPid, byPid) {
  const g = room.game; const tname = room.players[targetPid].name;
  if (action === 'freeze') {
    g.pstate[targetPid].status = 'frozen';
    log(room, `❄️ ${tname} is FROZEN — banks points, out of the round`);
    emitFx(room, { type: 'freeze', by: byPid, target: targetPid });
    pauseDrain(room, FLIP3_HOLD_MS);
  } else if (action === 'flip3') {
    log(room, `⚡ ${tname} must flip three cards!`);
    g.stack.push({ t: 'flip3', pid: targetPid, left: 3 });
    emitFx(room, { type: 'flip3', by: byPid, target: targetPid });
    pauseDrain(room, FLIP3_HOLD_MS);
  }
}

function drain(room) {
  const g = room.game; if (!g) return;
  if (g.pausing) return;
  let guard = 0;
  while (guard++ < 3000 && !g.pausing && g.phase !== 'roundEnd' && g.phase !== 'ended' && !g.awaiting) {
    if (g.stack.length) {
      const f = g.stack[g.stack.length - 1];
      if (f.t === 'deal') {
        while (f.i < f.order.length) {
          const pid = f.order[f.i++];
          if (g.pstate[pid].status !== 'active') continue;
          drawFor(room, pid, 'deal');
          break;
        }
        if (f.i >= f.order.length) g.stack.pop();
        continue;
      }
      if (f.t === 'flip3') {
        const ps = g.pstate[f.pid];
        if (f.left <= 0 || ps.status !== 'active' || ps.flip7) { g.stack.pop(); continue; }
        f.left -= 1;
        drawFor(room, f.pid, 'flip3');
        if (g.pausing) continue; // bust / flip7 / second-chance hold takes over
        if (f.left > 0 && ps.status === 'active' && !ps.flip7) pauseDrain(room, FLIP_STEP_MS);
        continue;
      }
      g.stack.pop(); continue;
    }
    if (g.phase === 'deal') {
      g.phase = 'turn';
      g.turnPid = nextActiveFrom(room, g.dealerIdx);
      continue;
    }
    if (g.phase === 'turn') {
      if (g.pendingAdvance) {
        g.pendingAdvance = false;
        const cur = g.turnPid ? room.seats.indexOf(g.turnPid) : g.dealerIdx;
        g.turnPid = nextActiveFrom(room, cur);
      }
      if (!g.turnPid || g.pstate[g.turnPid].status !== 'active') {
        const cur = g.turnPid ? room.seats.indexOf(g.turnPid) : g.dealerIdx;
        g.turnPid = nextActiveFrom(room, cur);
      }
      if (!g.turnPid) { endRound(room, null); continue; }
      g.awaiting = { pid: g.turnPid, type: 'hitstay' };
      continue;
    }
    break;
  }
}

function endRound(room, flip7Pid) {
  const g = room.game;
  if (g.phase === 'roundEnd' || g.phase === 'ended') return;
  g.phase = 'roundEnd'; g.awaiting = null; g.stack = []; g.pendingAdvance = false; g.turnPid = null;
  const rows = [];
  for (const pid of room.seats) {
    const ps = g.pstate[pid];
    let score = 0;
    if (ps.status !== 'busted') {
      let sum = ps.cards.reduce((a, b) => a + b, 0);
      if (ps.mods.includes('x2')) sum *= 2;
      const flat = ps.mods.reduce((a, m) => a + (m === 'x2' ? 0 : parseInt(m.slice(1), 10)), 0);
      score = sum + flat;
      if (ps.cards.length >= 7) score += 15;
    }
    ps.roundScore = score;
    room.players[pid].score += score;
    rows.push({
      pid, name: room.players[pid].name, cards: ps.cards.slice(), mods: ps.mods.slice(),
      status: ps.status, roundScore: score, total: room.players[pid].score, flip7: ps.cards.length >= 7,
    });
  }
  g.roundSummary = { round: g.round, rows, flip7Pid: flip7Pid || null };
  log(room, `— Round ${g.round} complete —`);
  const max = Math.max(...rows.map(r => r.total));
  if (max >= TARGET_SCORE) {
    const leaders = rows.filter(r => r.total === max);
    if (leaders.length === 1) {
      g.phase = 'ended'; g.winnerId = leaders[0].pid; room.status = 'ended';
      g.roundSummary.winnerId = g.winnerId;
      log(room, `🏆 ${leaders[0].name} wins with ${max} points!`);
      return;
    }
    g.roundSummary.tiebreak = true; // tied at 200+: play another round
    log(room, '⚖️ Tie at the top — extra round to decide it!');
  }
  g.nextRoundAt = Date.now() + ROUND_DELAY_MS;
  clearTimeout(g.timer);
  g.timer = setTimeout(() => {
    if (room.deleted || !room.game || room.game.phase !== 'roundEnd') return;
    startNextRound(room);
    sync(room);
  }, ROUND_DELAY_MS);
}

function sync(room) { settle(room); scheduleBot(room); broadcastRoom(room); broadcastLobby(); }

function settle(room) {
  let guard = 0;
  while (room.game && room.game.awaiting && guard++ < 80) {
    const g = room.game; const a = g.awaiting;
    const pl = room.players[a.pid];
    if (pl && pl.connected) break;
    if (pl && pl.disconnectAt && Date.now() - pl.disconnectAt < DISCONNECT_GRACE_MS) {
      // give the browser a moment to reconnect/refresh before auto-playing for them
      if (!room.timers.grace) {
        room.timers.grace = setTimeout(() => { room.timers.grace = null; settle(room); broadcastRoom(room); }, Math.max(50, DISCONNECT_GRACE_MS - (Date.now() - pl.disconnectAt) + 50));
      }
      break;
    }
    if (a.type === 'hitstay') {
      g.awaiting = null; g.pendingAdvance = true;
      const ps = g.pstate[a.pid];
      if (ps.status === 'active') {
        if (ps.cards.length + ps.mods.length > 0) { ps.status = 'stayed'; log(room, `${pl ? pl.name : 'Player'} auto-stays (away)`); }
        else drawFor(room, a.pid, 'auto');
      }
      drain(room);
    } else if (a.type === 'choose') {
      const elig = a.eligible; const tgt = elig.find(x => x !== a.pid) || elig[0];
      g.awaiting = null;
      resolveAction(room, a.action, tgt, a.pid);
      drain(room);
    }
  }
}

/* ------------------------------- ws protocol -------------------------------- */
const wss = new WebSocketServer({ server });
wss.on('connection', (ws) => {
  const conn = { ws, roomId: null, pid: null, name: null };
  conns.add(conn);
  ws.on('message', (data) => { try { onMessage(conn, JSON.parse(String(data))); } catch (e) { /* ignore bad frames */ } });
  ws.on('close', () => onClose(conn));
  ws.on('error', () => {});
  lobbySend(conn);
});

function onMessage(conn, m) {
  if (!m || typeof m.t !== 'string') return;
  const room = conn.roomId ? rooms.get(conn.roomId) : null;

  if (m.t === 'create') {
    if (room) return;
    const name = cleanName(m.name) || randomGuestName();
    const r = makeRoom(cleanRoomName(m.roomName) || `${name}'s room`, false);
    joinRoom(r, conn, name);
    return;
  }
  if (m.t === 'quick') {
    if (room) return;
    const name = cleanName(m.name) || randomGuestName();
    let r = [...rooms.values()]
      .filter(x => x.quick && x.status === 'waiting' && x.seats.length < MAX_PLAYERS)
      .sort((a, b) => a.createdAt - b.createdAt)[0];
    if (!r) r = makeRoom('Quick Play', true);
    joinRoom(r, conn, name);
    return;
  }
  if (m.t === 'join' || m.t === 'resume') {
    if (room) return;
    const id = String(m.roomId || '').toUpperCase();
    const r = rooms.get(id);
    if (!r) { err(conn, 'Room not found.'); return; }
    if (m.pid && r.players[m.pid]) {
      // resume existing seat
      const p = r.players[m.pid];
      const wasAway = !p.connected;
      if (p.conn && p.conn.ws && p.conn.ws !== conn.ws) { try { p.conn.ws.close(); } catch (e) {} }
      p.conn = conn; p.connected = true; p.disconnectAt = null;
      conn.roomId = r.id; conn.pid = m.pid;
      if (wasAway) log(r, `${p.name} is back`);
      sync(r);
      return;
    }
    if (r.status !== 'waiting') { err(conn, r.status === 'playing' ? 'That game is already in progress.' : 'That game has ended.'); return; }
    if (r.seats.length >= MAX_PLAYERS) { err(conn, 'Room is full (8 players).'); return; }
    joinRoom(r, conn, cleanName(m.name) || randomGuestName());
    return;
  }
  if (!room) return;

  if (m.t === 'leave') { leaveRoom(room, conn, true); return; }
  if (m.t === 'rename') { conn.name = cleanName(m.name, room.players[conn.pid] ? room.players[conn.pid].name : 'Player'); if (room.players[conn.pid]) room.players[conn.pid].name = conn.name; sync(room); return; }
  if (m.t === 'ready') {
    const p = room.players[conn.pid]; if (!p) return;
    p.ready = !!m.ready; sync(room); return;
  }
  if (m.t === 'start') {
    if (conn.pid !== room.hostId) { err(conn, 'Only the host can start the game.'); return; }
    if (room.status !== 'waiting') { err(conn, 'Game already started.'); return; }
    if (room.seats.length < 2) { err(conn, 'Need at least 2 players to start.'); return; }
    newGame(room); sync(room); return;
  }
  if (m.t === 'restart') {
    if (conn.pid !== room.hostId) { err(conn, 'Only the host can start a rematch.'); return; }
    if (room.status !== 'ended') return;
    newGame(room); sync(room); return;
  }
  if (m.t === 'skip') {
    if (conn.pid !== room.hostId) { err(conn, 'Only the host can skip the countdown.'); return; }
    const g = room.game;
    if (room.status !== 'playing' || !g || g.phase !== 'roundEnd' || !g.nextRoundAt) return;
    clearTimeout(g.timer);
    g.timer = null;
    g.nextRoundAt = null;
    log(room, `⏭ ${room.players[conn.pid].name} skipped the countdown`);
    startNextRound(room);
    sync(room);
    return;
  }
  if (m.t === 'kick') {
    if (conn.pid !== room.hostId) return;
    const target = room.players[m.pid];
    if (!target || m.pid === conn.pid) return;
    if (room.status !== 'waiting') return;
    if (target.isBot) { removeSeat(room, m.pid); return; }
    if (target.conn) { sendConn(target.conn, { t: 'kicked' }); leaveRoom(room, target.conn, true); }
    return;
  }
  if (m.t === 'add_bot') {
    if (conn.pid !== room.hostId) { err(conn, 'Only the host can add bots.'); return; }
    if (room.status !== 'waiting') { err(conn, 'Bots can only be added before the game starts.'); return; }
    addBot(room);
    return;
  }
  // ----- in-game actions -----
  const g = room.game;
  if (!g || !conn.pid || !g.pstate[conn.pid]) return;
  if (m.t === 'hit' || m.t === 'stay') {
    if (m.t === 'stay' && g.pstate[conn.pid].cards.length + g.pstate[conn.pid].mods.length === 0) {
      err(conn, 'You need at least one card to stay.'); return;
    }
    if (!gameAct(room, conn.pid, m.t)) return;
    sync(room); return;
  }
  if (m.t === 'choose') {
    if (!gameAct(room, conn.pid, 'choose', { target: m.target })) { err(conn, 'Pick an active player.'); return; }
    sync(room); return;
  }
}

/* ----- shared game action entry points (used by ws handlers and bots) ----- */
function gameAct(room, pid, type, data) {
  const g = room.game; if (!g || !room.players[pid] || !g.pstate[pid]) return false;
  if (type === 'hit' || type === 'stay') {
    if (g.phase !== 'turn' || !g.awaiting || g.awaiting.type !== 'hitstay' || g.awaiting.pid !== pid) return false;
    const ps = g.pstate[pid];
    if (type === 'stay') {
      if (ps.cards.length + ps.mods.length === 0) return false;
      g.awaiting = null; g.pendingAdvance = true; ps.status = 'stayed';
      log(room, `${room.players[pid].name} STAYS and banks the points`);
      drain(room);
    } else {
      g.awaiting = null; g.pendingAdvance = true;
      log(room, `${room.players[pid].name} hits…`);
      drawFor(room, pid, 'hit');
      drain(room);
    }
    return true;
  }
  if (type === 'choose') {
    if (!g.awaiting || g.awaiting.type !== 'choose' || g.awaiting.pid !== pid) return false;
    const a = g.awaiting;
    if (!data || !a.eligible.includes(data.target)) return false;
    g.awaiting = null;
    resolveAction(room, a.action, data.target, pid);
    drain(room);
    return true;
  }
  return false;
}

/* ----- bots (host-addable seats, server-driven) ----- */
function addBot(room) {
  if (room.status !== 'waiting' || room.seats.length >= MAX_PLAYERS) return;
  const pid = uid(6);
  const taken = Object.values(room.players).map(p => p.name.toLowerCase());
  let name = 'Bot', i = 2;
  while (taken.includes(name.toLowerCase())) { name = 'Bot ' + i; i++; }
  room.players[pid] = { id: pid, name, connected: true, ready: true, score: 0, conn: null, isBot: true };
  room.seats.push(pid);
  log(room, `🤖 ${name} joined the room`);
  sync(room);
}

function scheduleBot(room) {
  const g = room.game; if (!g || !g.awaiting) return;
  const p = room.players[g.awaiting.pid]; if (!p || !p.isBot) return;
  const ps = g.pstate[g.awaiting.pid];
  const key = [g.round, g.awaiting.type, g.awaiting.pid, g.awaiting.action || '', g.turnPid || '', g.deck.length, g.discard.length,
    (g.awaiting.eligible || []).join(','), ps ? JSON.stringify([ps.cards, ps.mods, ps.second, ps.status]) : ''].join('|');
  if (room.botKey === key) return;
  room.botKey = key;
  clearTimeout(room.botTimer);
  const think = g.awaiting.type === 'choose' ? Math.max(BOT_DELAY_MS, 1250) : BOT_DELAY_MS;
  room.botTimer = setTimeout(() => botPlay(room), think + crypto.randomInt(Math.max(1, Math.min(450, think))));
}

function botPlay(room) {
  if (room.deleted || !room.game || !room.game.awaiting) return;
  const a = room.game.awaiting; const p = room.players[a.pid];
  if (!p || !p.isBot) return;
  let ok = false;
  if (a.type === 'hitstay') {
    const ps = room.game.pstate[a.pid];
    const n = ps.cards.length + ps.mods.length;
    const stay = n >= 3 && crypto.randomInt(100) < 55;
    ok = gameAct(room, a.pid, stay ? 'stay' : 'hit');
    if (!ok) ok = gameAct(room, a.pid, 'hit');
  } else if (a.type === 'choose') {
    const elig = a.eligible; if (elig && elig.length) ok = gameAct(room, a.pid, 'choose', { target: elig[crypto.randomInt(elig.length)] });
  }
  if (!ok) room.botKey = '';
  sync(room);
}

function joinRoom(room, conn, name) {
  const pid = uid(6);
  let finalName = name;
  const taken = Object.values(room.players).map(p => p.name.toLowerCase());
  if (taken.includes(finalName.toLowerCase())) {
    let i = 2; while (taken.includes((finalName + ' ' + i).toLowerCase())) i++;
    finalName = finalName + ' ' + i;
  }
  room.players[pid] = { id: pid, name: finalName, connected: true, ready: false, score: 0, conn, isBot: false };
  room.seats.push(pid);
  if (!room.hostId) { room.hostId = pid; room.players[pid].ready = true; }
  conn.roomId = room.id; conn.pid = pid; conn.name = finalName;
  log(room, `${finalName} joined the room`);
  sendConn(conn, { t: 'joined', roomId: room.id, pid });
  if (room.quick && room.status === 'waiting' && room.seats.length >= 2) {
    if (!room.autoStartAt) {
      room.autoStartAt = Date.now() + AUTO_START_MS;
      clearTimeout(room.timers.autoStart);
      room.timers.autoStart = setTimeout(() => {
        if (room.deleted || room.status !== 'waiting') return;
        if (room.seats.length < 2) { room.autoStartAt = null; sync(room); return; }
        room.autoStartAt = null;
        newGame(room); sync(room);
      }, AUTO_START_MS);
    }
  } else if (!room.quick) {
    // if players later drop below 2 by leaving, quick timer irrelevant
  }
  sync(room);
}

function leaveRoom(room, conn, explicit) {
  if (!conn || !conn.pid) return;
  const pid = conn.pid; const p = room.players[pid];
  if (!p) return;
  if (p.conn !== conn) return; // stale socket (already replaced by a resumed one)
  if (room.status === 'waiting' && explicit) { removeSeat(room, pid); return; }
  // detach but keep the seat so the browser can refresh / rejoin within the grace window
  p.connected = false;
  p.disconnectAt = Date.now();
  if (p.conn) { p.conn.roomId = null; p.conn.pid = null; }
  p.conn = null;
  conn.roomId = null; conn.pid = null;
  log(room, explicit ? `${p.name} left` : `${p.name} dropped — seat held for reconnect`);
  if (room.status === 'waiting') scheduleWaitingSweep(room);
  sync(room);
}

function scheduleWaitingSweep(room) {
  if (room.timers.waitSweep) return;
  room.timers.waitSweep = setTimeout(() => {
    room.timers.waitSweep = null;
    if (room.deleted || room.status !== 'waiting') return;
    for (const pid of room.seats.slice()) {
      const p = room.players[pid];
      if (p && !p.connected) removeSeat(room, pid);
    }
  }, DISCONNECT_GRACE_MS);
}

function removeSeat(room, pid) {
  const p = room.players[pid];
  if (!p) return;
  if (p.conn) { p.conn.roomId = null; p.conn.pid = null; p.conn = null; }
  delete room.players[pid];
  room.seats = room.seats.filter(x => x !== pid);
  if (room.hostId === pid) room.hostId = room.seats[0] || null;
  if (!room.seats.length) { delRoom(room); broadcastLobby(); return; }
  if (room.status === 'waiting' && room.quick) {
    // reset quick auto-start when someone left
    if (room.autoStartAt) { room.autoStartAt = null; clearTimeout(room.timers.autoStart); }
  }
  log(room, `${p.name} left the room`);
  sync(room);
}

function onClose(conn) {
  conns.delete(conn);
  const room = conn.roomId ? rooms.get(conn.roomId) : null;
  if (room) leaveRoom(room, conn);
  else broadcastLobby();
}

/* ---------------------------------- cleanup --------------------------------- */
setInterval(() => {
  const now = Date.now();
  for (const r of [...rooms.values()]) {
    const anyone = r.seats.some(pid => r.players[pid] && r.players[pid].connected);
    if (!anyone && now - r.createdAt > 15 * 60 * 1000) delRoom(r);
    if (r.status === 'waiting' && r.quick && r.autoStartAt && now > r.autoStartAt + 30000) {
      r.autoStartAt = null; clearTimeout(r.timers.autoStart);
    }
  }
}, 60 * 1000).unref();

/* --------------------------------- listen ---------------------------------- */
if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => console.log(`[society-games] on http://0.0.0.0:${PORT}`));
}
module.exports = { buildDeck, shuffle, rooms, server };
