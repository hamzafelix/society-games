'use strict';
// Auto-playing helper bot for UI tests. Usage: node test/helperbot.js <ws-url> <name> [roomCode|quick]
const WebSocket = require('ws');
const [url, name, mode] = process.argv.slice(2);
const ws = new WebSocket(url);
let pid = null, lastKey = '', ended = false;

ws.on('open', () => {
  if (mode && mode !== 'quick') ws.send(JSON.stringify({ t: 'join', roomId: mode, name }));
  else ws.send(JSON.stringify({ t: 'quick', name }));
});
ws.on('message', (d) => {
  let m; try { m = JSON.parse(String(d)); } catch { return; }
  if (m.t === 'joined') pid = m.pid;
  if (m.t === 'error') console.log('bot err:', m.message);
  if (m.t !== 'roomstate') return;
  const R = m.room, g = R.game;
  if (!g || !g.awaiting || g.awaiting.pid !== pid) return;
  const key = JSON.stringify([g.round, g.awaiting, g.deckCount, g.awaiting.eligible && g.awaiting.eligible.length, R.players.map(p => p.status + p.cards.join('.'))]);
  if (key === lastKey) return;
  lastKey = key;
  const me = R.players.find(p => p.id === pid);
  setTimeout(() => {
    if (ended) return;
    if (g.awaiting.type === 'hitstay') {
      const n = me.cards.length + me.mods.length;
      const stay = n >= 3 && Math.random() < 0.6;
      ws.send(JSON.stringify({ t: stay ? 'stay' : 'hit' }));
    } else if (g.awaiting.type === 'choose') {
      const elig = g.awaiting.eligible;
      const tgt = elig[Math.floor(Math.random() * elig.length)];
      ws.send(JSON.stringify({ t: 'choose', target: tgt }));
    }
  }, 700); // slower than sim so the human test can watch
});
