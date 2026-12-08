# Blood on the Clocktower — party edition

Play Blood on the Clocktower in person, with everyone on their own phone. Built for pre-games and parties: open a room, people scan a QR code, and the game runs itself.

## Playing

1. **Open a room.** One person goes to the site, enters their name and taps **Start a new game**. They get a four-letter room code.
2. **Invite the town.** Everyone else scans the QR code (or types the code). 5 to 15 players.
3. **Pick who runs it.**
   - **The app** — everyone plays, including the host. The app deals, wakes players, kills, and keeps every secret. Trouble Brewing.
   - **Me, as Storyteller** — the host sits out and gets the Grimoire: every character, every night choice, and suggested information to send. Trouble Brewing, Bad Moon Rising or Sects & Violets.
4. **Match the seats** to where people are actually sitting (tap two players to swap). Neighbours matter.
5. **Deal the characters** and play.

Put the game on a TV: open the room link with `?tv` on the end (for example `/ABCD?tv`). It shows the town square, the vote sweep and the public log, never secrets.

## What's in it

- **Room codes and QR invites.** Any number of separate games at once. Rejoin by reopening the link; seats and secrets are kept.
- **The town square.** Players sit around a brass clock. Dead players wear a shroud and keep one ghost vote.
- **Private by design.** Your character is behind a press-and-hold card. At night *every* phone gets a prompt, so nobody can tell who has an ability by watching. Secrets hide when you switch apps.
- **Clock-hand voting.** After a nomination, the clock hand sweeps around the circle from beside the nominee. Raise your hand before it reaches you. Votes lock as it passes, exactly like the real game. Thresholds, ties, ghost votes and the Butler are handled.
- **A complete app Storyteller for Trouble Brewing.** Every character works: Poisoner and Drunk give false information, Spy and Recluse can misregister, the Monk and Soldier protect, the Imp can pass the Demon to a Minion, the Scarlet Woman takes over, the Mayor's death can bounce, the Virgin, Slayer, Saint, Ravenkeeper, Undertaker, Fortune Teller's red herring, Butler votes, and the Mayor's three-player win.
- **A Storyteller's Grimoire.** Night order with each player's choice and pre-written information (correct, or deliberately false when they're drunk or poisoned) that you can edit before sending. Suggested deaths you can override. Decisions for public moments like Slayer shots and the Virgin. Reminder tokens, poison and drunk marks, character changes, private messages, and asking any player to choose something.
- **Notebook and notes.** Everything you learn is kept in your notebook. Tap any player to keep private guesses that show on their seat.
- **Almanac.** Every character's ability with a beginner tip, the night order, and how to play.
- **End-of-game reveal.** Every character, the Demon's bluffs, who the town suspected most, and the full story of what happened each night.
- Bells at dusk and dawn, ticks during votes, vibration on your turn, and the screen stays awake.

## How it's built

- `src/index.ts` — the Cloudflare Worker and the `GameRoom` Durable Object (one per room code; WebSockets, alarms for votes and timers, rooms are forgotten after 3 idle days).
- `src/engine.ts` — all game rules. Pure TypeScript with no Cloudflare APIs.
- `src/roles.ts` — every character in the three base scripts, night orders and setup counts.
- `public/` — the app: `index.html`, `styles.css`, `app.js`, `qr.js` (QR codes are generated in the browser).
- `test/` — rules tests, Durable Object tests, and a local server that runs the real Worker code. These aren't deployed.

Deploys happen automatically: Cloudflare builds the repo with `npx wrangler deploy` when `main` changes.

### Running the tests (optional)

With Node 22 or later:

```sh
node --import ./test/loader.mjs test/engine.test.mjs   # rules, plus 400 random full games
node --import ./test/loader.mjs test/glue.test.mjs     # the Durable Object end to end
node --import ./test/loader.mjs test/server.mjs        # local game at http://localhost:8787 (needs the ws package)
```

Blood on the Clocktower is a game by The Pandemonium Institute. This is an unofficial fan-made companion for playing it in person; character art here is original emoji tokens, not the official artwork.
