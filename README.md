# air-hockey

[![npm version](https://img.shields.io/npm/v/air-hockey.svg)](https://www.npmjs.com/package/air-hockey)
[![npm downloads](https://img.shields.io/npm/dm/air-hockey.svg)](https://www.npmjs.com/package/air-hockey)
[![bundle size](https://img.shields.io/bundlephobia/minzip/air-hockey)](https://bundlephobia.com/package/air-hockey)
[![CI](https://github.com/korial29/air-hockey/actions/workflows/ci.yml/badge.svg)](https://github.com/korial29/air-hockey/actions/workflows/ci.yml)
[![zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](package.json)
[![license](https://img.shields.io/npm/l/air-hockey.svg)](LICENSE)
[![play the demo](https://img.shields.io/badge/demo-play%20now-ff6b35)](https://korial29.github.io/air-hockey/)

**▶ Play it now: https://korial29.github.io/air-hockey/**

Open it in two or more tabs of the same browser, pick a name in each, and play, or pick some bots and play alone. Add `?goals=2` to the first tab's URL for short rounds.

A multiplayer air hockey game for the browser, written in TypeScript with no game library and no runtime dependency. Players join with a name, get a colour of their own, and play in teams in 3D, each from behind their own goal, through three scenes, one per round: an ice rink with icebergs and sliding penguins, the sea with vortices and sharks, and an Arabian Nights desert with whirlwinds and genies. Every hit, bounce, goal and spell has its sound, synthesised in the browser, over the ambience of the scene (wind on the ice, waves at sea, desert wind), with a crowd that cheers your goals and a fanfare for the podium.

Up to 16 players. Past 4, each round turns into a tournament: the players are dealt to tables of at most 4, played side by side, and the team that wins the most tables wins the round. Every table plays on the same big rink, and the client compensates for network lag.

![On the ice, seen from behind the own goal: the red mallet in front, the hockey puck and three players down the table, icebergs, the opponents' red net far up](https://raw.githubusercontent.com/korial29/air-hockey/master/docs/screenshot-ice.jpg)

![Round 2 at sea: rippling water inside a ship's rail, a vortex of foam, a shark by the centre rope, the gold doubloon puck](https://raw.githubusercontent.com/korial29/air-hockey/master/docs/screenshot-sea.jpg)

![Round 3 in the desert: matt sand inside sandstone boards, whirlwinds of sand, the zellige star at the centre](https://raw.githubusercontent.com/korial29/air-hockey/master/docs/screenshot-desert.jpg)

## Framework-agnostic, light to add

`airHockey()` mounts the game into any element, inside its own Shadow DOM: React, Vue, Angular, Svelte or a plain page, nothing leaks in or out. The tables are drawn in 3D with WebGL2, by hand (no 3D library), and every sound is synthesised with Web Audio: no images, models, fonts, audio files or other assets to serve. A browser without WebGL2 gets a message instead of the game.

| Entry | What it is | Size (gzip) |
| --- | --- | --- |
| `air-hockey` | The game client: 3D rendering, input, prediction, sound | ~23.4 KB |
| `air-hockey/local` | Same-browser multiplayer, no server | ~9.2 KB |
| `air-hockey/server` | Node WebSocket server (needs `ws`) | Node only |
| `air-hockey/room` | One game, for any transport you already have (Socket.io…) | Node only |

The budgets (26 KB and 9.5 KB) are checked in CI on every pull request.

---

## Installation

```sh
npm install air-hockey
```

The server entry also needs [`ws`](https://github.com/websockets/ws), an optional peer dependency:

```sh
npm install ws
```

---

## Basic usage

### Tabs of the same browser, no server

```ts
import { airHockey } from 'air-hockey';
import { localSocket } from 'air-hockey/local';

const game = airHockey(document.getElementById('game')!, {
  name: 'Ana',
  socket: localSocket('my-room'),
});
```

Every tab that opens `localSocket('my-room')` joins the same game over a [`BroadcastChannel`](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel). One tab hosts the match, elected with [`navigator.locks`](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API); when it closes, another tab takes over. `navigator.locks` needs a secure context: on `http://` from a LAN address, each tab plays alone.

### Across devices, with a WebSocket server

```ts
// server.ts (Node)
import { serve } from 'air-hockey/server';

const stop = serve({ port: 8787 }); // or serve({ server: existingHttpServer })
```

```ts
// in the browser
import { airHockey } from 'air-hockey';

airHockey(document.getElementById('game')!, {
  name: 'Ana',
  url: 'wss://your-host.example/my-room',
});
```

One room per URL path: `/my-room` and `/other` are two separate games. A ready-made server ships as a command:

```sh
PORT=8787 npx air-hockey-server
```

### Over a transport you already have

An app that already talks to its server (Socket.io, an existing WebSocket, a worker) can carry the game itself. On the server, drive a `Room` from `air-hockey/room`, which needs no `ws`. On the client, pass a `socket` that relays the same frames:

```ts
// server: one Room per game, fed the frames of each peer
import { Room } from 'air-hockey/room';

const room = new Room({ goals: 3 });
room.start();
const conn = { send: (data: string | ArrayBuffer) => peer.emit('game', data) };
room.connect(conn);
peer.on('game', (data: string | ArrayBuffer) => room.receive(conn, data));
peer.on('disconnect', () => room.disconnect(conn)); // room.stop() once nobody is left
```

```ts
// client: a SocketLike over the same channel
airHockey(el, {
  name: 'Ana',
  socket: {
    binaryType: 'arraybuffer',
    onopen: null,
    onclose: null,
    onmessage: null,
    send: data => io.emit('game', data),
    close: () => io.emit('leave'),
  },
}); // then call its onopen() once the server has the peer, and onmessage({ data }) per frame
```

Text frames are JSON (`join`, and a `ping` every 2 s the room answers with a `pong`: forward both); binary frames (inputs, snapshots) must reach the room as an `ArrayBuffer` of exactly their bytes. Cap what a peer may send: inputs are 5 bytes, a join or a ping a few dozen.

### Sizing

The simplest is to give the game a box and let it fill it: with `fill: true` the container sets both the width and the height, and the canvas takes all of it. The table spans the full width (drawn up to twice as wide as true on a wide screen), the score and the rosters sit in the top corners, beside the far end of the table. The bigger the box, the better the game reads: a page of its own, or full screen, is best.

```ts
airHockey(el, { name: 'Ana', socket, fill: true });
```

```css
#game {
  width: 100%;
  height: calc(100dvh - 64px); /* whatever the page leaves */
}
```

Without `fill`, the game fills the width of its container and keeps a 5:3 aspect ratio, 2.6:1 on a landscape screen at most 500 px high (a phone on its side). Give the container a width; to fit a screen, cap it by the height too:

```css
#game {
  max-width: calc((100dvh - 100px) * 5 / 3);
  margin: 0 auto;
}
```

A mute button and a full-screen button sit in the top-right corner of the game (bottom-right in the wide frame). In full screen a phone turns landscape where the browser allows it; held upright, it shows a hint to turn it.

### Sound

Every action has a sound: your hits and the others', bounces off the boards, each kind of obstacle, a break, a splash, a genie's spell, the countdown, a goal for or against your team, a round or a match won or lost, a player joining. Browsers keep audio locked until the page is used, so the game stays silent until the first click or touch on it. Muting is remembered per browser; `sound: false` turns it all off and hides the button.

---

## API

### `airHockey(container, options)`

Mounts the game and joins. Returns `{ on, destroy }`.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `name` | `string` | — | Player name shown above the paddle (16 characters max). A taken name gets a suffix (`Bob 2`). |
| `url` | `string` | — | WebSocket URL, room in the path. Ignored when `socket` is given. |
| `socket` | `SocketLike` | — | Any WebSocket-like object, e.g. `localSocket('room')`. |
| `fullscreen` | `boolean` | `true` | Show the full-screen button (hidden anyway where the browser does not allow it). |
| `fill` | `boolean` | `false` | Fill the container (give it a width and a height): the canvas takes all of it, the table its full width. |
| `sound` | `boolean` | `true` | Synthesised sound effects (no files) and their mute button. |
| `lock` | `boolean` | `true` | A click on the table in play locks a mouse or trackpad pointer: the mallet follows its moves, `-` and `+` set the sensitivity (remembered per browser), Escape frees it. |

### Events

`on(event, callback)` returns a function that removes the listener.

| Event | Payload | When |
| --- | --- | --- |
| `open` | — | Connected. |
| `close` | — | Disconnected. |
| `roster` | `{ you, players }` | A player joined or left, or the tables were dealt. `players` are `{ id, name, color, team, table? }`; `table` (from 0) only past one table. |
| `score` | `[left, right]` | The score of the round changed. |
| `goal` | `{ team, score }` | A goal was scored. |
| `match` | `MatchState` | The phase changed: `wait`, `ready` (countdown), `play`, `break`, `end`. `break` and `end` carry the winner and the full ranking. Past one table: `table`, every table's score and winner in `boards` (also sent again on a goal at another table), the own table's winner in `won`; a table done before the others gets `break` with no `winner` yet. |

```ts
game.on('match', m => {
  if (m.phase === 'end') saveResults(m.ranking);
});
```

### `destroy()`

Leaves the game, stops rendering, removes every listener and the game's DOM. Safe to call twice.

### `localSocket(room, rules?)` — `air-hockey/local`

A same-browser socket for `airHockey`. `rules` apply to the match the tab hosts: pass the same ones from every tab.

### `serve({ port | server, rules? })` — `air-hockey/server`

Starts the WebSocket server and returns an async `stop()`. `rules` apply to every room.

### `new Room(rules?)` — `air-hockey/room`

One match, all its tables. `start()` and `stop()` run its clock; `connect(conn)`, `receive(conn, data)` and `disconnect(conn)` feed it a peer and its frames, and it answers through `conn.send(data)`. `size` is the number of joined players.

---

## Rules

Every field is optional; missing ones keep their default.

| Rule | Default | Description |
| --- | --- | --- |
| `arena` | `['ice', 'sea', 'desert']` | Scene, or scenes taking turns from one round to the next: `'ice'`, `'sea'`, `'desert'`, `'classic'` (empty rink). |
| `rounds` | `3` | Rounds in a match, all of them played, one scene each: the team that wins the most wins the match. |
| `goals` | `3` | Goals that win a round. |
| `hit` | `1` | Points for a hit, when the previous toucher was someone else. |
| `goal` | `20` | Points for the scorer of a goal. |
| `ownGoal` | `10` | Points taken from the last toucher of an own goal. |
| `roundWin` | `10` | Points for each player of the team that wins a round at their table. |
| `matchWin` | `30` | Points for each player of the team that wins the match. |
| `headStart` | `1` | Uneven teams: goals the smaller team starts each round with, per missing player. |
| `readySec` | `3` | "3, 2, 1, PLAY!" countdown before each round (`0` turns it off). |
| `breakSec` | `3` | Pause between rounds. |
| `endSec` | `15` | Time the final podium stays on screen. |
| `table` | `4` | Players per table: past it, each round deals the players to tables played in parallel. |
| `players` | `16` | Players in a room: the next one is told it is full. |
| `bots` | `0` | Bots played by the host, on top of the players and within `players`: they join with the first player, balanced across the teams, and leave with the last one. They show on the podium as Bot 1, Bot 2… |
| `obstacles` | `false` | Obstacles on the rink (icebergs, penguins, vortices, sharks, whirlwinds, genies). Off, each scene keeps its table, weather and sound, the rink clear. |

```ts
serve({ port: 8787, rules: { arena: 'sea', goals: 5, rounds: 1 } });
```

---

## How a match plays

- **In 3D, from your end of the table**: each player stands behind their own goal and looks down the table at the opponents' goal, the way a real table is played. The mallet goes where the pointer points across the table; along it, your half is spread evenly over the screen from your goal line to the centre line, where perspective would squeeze the far part of it into a few pixels. A light filter takes the tremor out of slow moves and none of the speed out of quick ones. Click the table to lock a mouse or trackpad pointer: the mallet then follows its moves, as far along the table as across.
- **A real-size puck**: about 0.8 of a mallet across, as on a real table (radius 60 for a mallet of 75).
- **Teams**: players are spread left and right as they join, each with a paddle in their half. Up to 16 players.
- **Tables of 4**: past 4 players, every round deals the players again, each team shuffled, to as few tables of at most 4 as it takes, both teams at each (5 → 3 + 2, 6 → 3 + 3, 8 → 4 + 4, 9 → 3 + 3 + 3, 16 → four of 4). The tables play at the same time, each on its own rink; a table that has a winner waits for the others, their scores on screen. The team that won the most tables wins the round; on a tie, the one that scored the most goals at all tables; then the first to win a table. Three rounds, one per scene, all played, and one podium for everyone. A player who joins mid-round sits at the smallest table until the next deal; one whose table loses a whole side gives it to the other side.
- **One rink for everyone**: 2.2:1 (`W` 2500 by `H` 1125, the 16:9 it was made wider), ×2 on each side (`MAX_SIZE`), whatever the players at the table, so there is room to play. Until 1.1 it grew with the players, from ×1 up to 3 of them.
- **No obstacles by default** (`obstacles: false`); with them on, **at most 3 obstacles**: one pair of icebergs (vortices, whirlwinds) and one penguin (shark, genie) in the centre lane; fewer from 6 players at a table, none from 8. The rink adapts while waiting, at round start and at every serve until someone touches the puck.
- **Three scenes, one per round**: ice, sea, desert.
- **Obstacles bounce the puck like pinball bumpers**, except those that grab it. Icebergs, vortices and whirlwinds stand in front of the goals, each on a random square of a grid there, every game and every round: one side's in the top half, the other's in the bottom half. They break after 3 hits and come back on another square. Penguins cross the width and are shot out on the first hit. Genies float at random along their lane and never go: a genie hit makes the puck vanish, served again in front of the shooter's opponents, and the genie stops to strike the shooter with lightning, a bolt between them, a countdown on the paddle: both stand still for 5 s, then the genie floats on. One victim at a time: a genie under its spell bounces the puck. Everything comes back after 10 s, with a ghost for the last 3 s.
- **Some obstacles grab the puck.** A whirlwind spins it round for about a second and flings it out in a random direction. A vortex sucks it under the water and lets it up, at rest, somewhere else on the rink. A shark, zig-zagging across the width, eats it and spits it out in a random direction; sharks are never shot out. A puck that comes up splashes and pops back to its size.
- **Wide goals**: each mouth is 480 units high, 43 % of the end (380 until 3.0).
- **One goalie per crease**: in the half-disc marked in front of each goal, only the defender nearest the goal stops the puck. The other defenders in it turn see-through and the puck goes through them, so a wall of paddles cannot shut a goal.
- **Serves**: a served puck ignores obstacles until a player touches it, and is never served under a paddle.
- **End of match**: a stadium screen with the winning team's cup, a podium of the top scorers and the points ranking.

---

## Features

- [x] Multiplayer over WebSocket, or between tabs of one browser with no server
- [x] 3D tables in WebGL2, written by hand (no 3D library): first-person view from behind your goal, reflections on ice and water, a real-size puck
- [x] Unique colour per player, names over the other players' mallets, team rosters
- [x] Teams, 3-round matches (one scene each), individual points ranking, podium screen
- [x] Tournaments: tables of 4 in parallel, one ranking
- [x] One goalie per crease: no wall of defenders in front of a goal
- [x] Three scenes taking turns, each with its own play: ice (icebergs, sliding penguins), sea (rippling water, vortices that swallow the puck, zig-zagging sharks that spit it out, a ship's rail and a rope net), Arabian Nights desert (blowing sand, whirlwinds that catch and fling the puck, wandering genies whose lightning paralyses the shooter, sandstone boards with zellige)
- [x] Breakable obstacles with respawn and ghost
- [x] One big, wide rink for every table, at most 3 obstacles, none from 8 players
- [x] Client-side prediction: your paddle and the puck react at once
- [x] Lag compensation: the round trip is measured, the puck drawn where the host has it now, inputs sent on the pointer event
- [x] Synthesised sound for every action, with a mute button, no audio files
- [x] `fill` mode: the rink as big as the page's box allows
- [x] "3, 2, 1, PLAY!" countdown, goal flash with the scorer's name, puck light and trail in the last toucher's colour, rings on hits and bounces, lit boards and a shake on a goal, a buzz on phones
- [x] Full-screen button, mouse and touch, phone-sized screens: thumb-sized paddles, the rink full height on a phone on its side (score and rosters beside it), landscape in full screen, a hint to turn a phone held upright
- [x] Shadow DOM, zero runtime dependencies, size-gated in CI

---

## Upgrading to 3.0

3.0 changes nothing in the API you call, but the defaults play a different game:

- **No obstacles** unless the rules ask for them: `rules: { obstacles: true }`.
- **First to 3 goals** a round (was 5), **wider goals** (`GOAL` 480, was 380) and a wider crease (`CREASE` 380, was 300). With obstacles on, a straight shot from the centre spot still reaches the middle 380 units of each mouth, no longer its edges.
- **A finer pointer**: your half spread evenly over the screen, a filter on the tremor, and the pointer locked on a click (`lock: false` keeps it free).

## Upgrading to 2.0

2.0 changes nothing in the API you call, but:

- **The game is 3D only** and needs WebGL2 (every current browser has it). Without it, the game shows a message instead of the rink. The flat 2D view is gone.
- **The puck is real-size** (`PUCK_R` 60, was 28), so the obstacles of every scene were moved, grown and spaced to keep every gap playable. Whirlwinds turn 2 times a second (was 2.5).
- **The client weighs 23.4 KB gzip** (was about 20 KB).

## Upgrading from 0.x

1.0 changes nothing in the API you call, but:

- **Your own transport** (`air-hockey/room` behind Socket.io or similar) must forward the client's `ping` text frames to the room, as it forwards `join`; the room answers each with a `pong`. Without it the game still plays, with no lag compensation.
- **Rink sizes and obstacle counts changed** for most player counts (see [How a match plays](#how-a-match-plays)).
- **Sound is on by default.** Pass `sound: false` to keep the game silent.

---

## Development

Node 24 (see `.nvmrc`).

```sh
npm install
npm start            # demo with hot reload (Vite)
npm run dev:server   # WebSocket server on :8787
npm test             # Vitest
npm run lint         # Prettier, ESLint, tsc
npm run build        # dist/: client, local, server, types
npm run size         # gzip budgets
```

The demo reads `?name=`, `?mode=local|server`, `?url=`, `?goals=`, `?rounds=`, `?bots=` and `?arena=` (for example `desert`, or `ice,sea`) from its URL, which makes testing several players in several tabs quick.

Pull requests need one release label (`release:major`, `release:minor`, `release:patch` or `release:skip`); merging one into `master` publishes the matching npm release. See [`.github/CI.md`](.github/CI.md).

---

## License

[Apache-2.0](LICENSE)
