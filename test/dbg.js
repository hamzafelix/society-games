'use strict';
const WebSocket = require('ws');
const { spawn } = require('child_process');
const path = require('path');
const PORT = 3912;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', d => console.log('[srv-err]', String(d).trim()));
  await sleep(500);
  const mk = (tag) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    ws.on('open', () => resolve({ tag, ws, pid: null, send: o => ws.send(JSON.stringify(o)) }));
    ws.on('message', d => {
      const m = JSON.parse(String(d));
      if (m.t === 'joined') { ws.pid = m.pid; ws.roomId = m.roomId; console.log(tag, 'joined', m.pid, m.roomId); }
      if (m.t === 'error') console.log(tag, 'ERROR', m.message);
      if (m.t === 'roomstate') {
        const g = m.room.game;
        if (g) console.log(tag, 'state status=' + m.room.status, 'phase=' + g.phase, 'round=' + g.round, 'turn=' + (g.turnPid || '').slice(0, 4), 'awaiting=' + (g.awaiting ? g.awaiting.type + ':' + g.awaiting.pid.slice(0, 4) : 'none'), 'you=' + m.room.you.slice(0, 4));
        if (g && g.awaiting && g.awaiting.pid === ws.pid) {
          if (g.awaiting.type === 'hitstay') {
            const me = m.room.players.find(p => p.id === ws.pid);
            console.log(tag, 'acting hit (cards=' + me.cards.join(',') + ')');
            ws.send(JSON.stringify({ t: 'hit' }));
          } else if (g.awaiting.type === 'choose') {
            console.log(tag, 'acting choose', g.awaiting.action, g.awaiting.eligible.map(x => x.slice(0, 4)));
            ws.send(JSON.stringify({ t: 'choose', target: g.awaiting.eligible[0] }));
          }
        }
      }
    });
  });
  const a = await mk('A'); const b = await mk('B');
  a.send({ t: 'create', name: 'Alice', roomName: 'dbg' });
  await sleep(200);
  b.send({ t: 'join', roomId: a.ws.roomId, name: 'Bob' });
  await sleep(200);
  a.send({ t: 'start' });
  await sleep(6000);
  srv.kill();
  process.exit(0);
})();
