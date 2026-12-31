# Society Games

Party games for the crew — **no sign-up**. Pick a name, join a room with a 4-letter code (or hit **Quick Play**) and play live in the browser.

## Live game: Flip 7

Press-your-luck card game for 2–8 players, first to **200 points** wins.

- 94-card deck: numbers 0–12 (79 cards), +2/+4/+6/+8/+10 and ×2 modifiers (6), Freeze / Flip Three / Second Chance actions (9)
- Each round the dealer deals one card to everyone (actions resolve immediately), then turns go clockwise: **Hit** (one card) or **Stay** (bank your points)
- Duplicate number = bust (unless a Second Chance saves you); 7 unique numbers = Flip 7, +15 bonus, round ends for everyone
- Scoring: numbers (×2 doubles them) + flat bonus cards + 15 for a Flip 7; highest total at/above 200 wins the game

## Features

- **Lobby** — live list of open rooms, create a room (optional name), join by code, or **Quick Play** auto-match
- **Rooms** — share a 4-letter code or invite link; host starts when 2+ players are in; ready toggles; instant rematch after a game
- **Skip the wait** — the between-round countdown stays visible for everyone, but the host gets a "Skip the wait →" button on the round-summary modal to jump straight into the next round
- **Bot players** — the host can add server-driven bots in the waiting room (and remove them) to fill seats; they hit, stay and pick action targets on their own
- **Optional names** — leave the name blank and you get a fun guest name (e.g. "Fuzzy Koala"); nothing blocks you from playing
- **Live table** — real-time board over WebSocket: every player's cards, running totals, deck count, drawn card, event feed
- **Refresh-safe** — seats are kept through a browser refresh (20s reconnect grace); no account needed
- **Built for more games** — the room/lobby layer is game-agnostic; Flip 7 lives behind one module, more games slot in next
- **Visuals & motion** — animated aurora backdrop, floating hero card fan, gold-serif display type, deal/flip card animations, turn-glow panels, bust shake, score pops, staggered modals and end-of-game confetti; self-hosted fonts (no external font CDN)
- **Cards & full-screen table** — game cards styled like real playing cards (paper stock, triple border frame, corner indices, coloured number medallions, gold-foil modifiers, SVG-icon action cards, patterned card backs) dealt from a central deck onto a full-viewport wood-rail felt table: opponents seated along the top, your fanned hand at the bottom, deck + last drawn card in the centre, glass HUD chips over the felt
- **Table gestures** — your turn: **double-tap / double-click** anywhere on the felt to hit, **press & hold** (ring fills) to bank; keyboard `H`/`D`/↑ hit, `S`/Space/↓ bank; ripple + haptic feedback; cards fly in from the deck with a staggered deal animation
- **Dramatic FX with pacing** — busts get a comic explosion + BUST! stamp + RIP tombstone; Freeze / Flip Three / Second Chance / Flip 7 fire targeted effects with banners; the server briefly holds the game (1.7s bust, 1.3s actions, one card at a time during Flip Three — scaled by `PAUSE_SCALE`) so everyone can watch before play continues
- **Sound effects** — fully synthesized in the browser (Web Audio, no audio files): card draws, turn ping, stay chime, button clicks, join pop, boom on bust, icy freeze, lightning zap, shield chime, Flip 7 + winner fanfares, with a persistent mute toggle (speaker button in the header)
- **Phone-ready** — safe-area aware, 16px inputs (no iOS zoom), touch-friendly hit areas, hover effects gated to pointer devices, compact layout for small/landscape screens that keeps Hit/Stay above the fold

## Run locally

```bash
npm install
npm start            # http://localhost:3000
```

Env: `PORT` (default 3000), `ROUND_DELAY_MS` (default 8000, pause between rounds), `BOT_DELAY_MS` (default 850, thinking time for bot players).

## Tests

```bash
npm test             # protocol simulation: 8 full 3-bot games + a host-vs-2-server-bots game (blank name too)
```

## Deploy

`Dockerfile` included (node:22-alpine, port 3000, `/healthz`). Deployed on Coolify behind Traefik.
