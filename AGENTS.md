# air-hockey

Tiny multiplayer air hockey for the browser, published on npm. A personal project on `korial29`: never move or mirror it to an organisation.

Read this file before any change. It records the rules agreed while building the game; change a gameplay rule only when the user asks.

## Layout

| Path | Role |
| --- | --- |
| `src/shared/constants.ts` | Field size, radii, speeds, tick rate, network scale, default rules (`RULES`) |
| `src/shared/types.ts` | World, Snapshot, Obstacle, Rules, SocketLike, Conn |
| `src/shared/arena.ts` | Scenes and obstacles: `obstacles(arena, t, size, count, seed)`, `layout(players)`, `scene()`, `fixed()`, `swirl()`, `draw()` (seeded random) |
| `src/shared/physics.ts` | Fixed-step physics, shared by the host and the client's prediction |
| `src/shared/protocol.ts` | Wire format: JSON text frames, binary input and snapshot frames |
| `src/shared/bots.ts` | The bots: their roles, where they shoot, the hand that moves their mallet (`think`, `move`); `Room.steer` runs them |
| `src/shared/room.ts` | One match, transport-agnostic: roster, teams, tables, rounds, points, rink size, scenes |
| `src/server/` | Node `ws` adapter (`air-hockey/server`) and its CLI |
| `src/room/` | `Room` alone (`air-hockey/room`), for hosts with their own transport: never import `ws` from it |
| `src/local/` | Same-browser multiplayer over BroadcastChannel (`air-hockey/local`) |
| `src/client/` | `airHockey()` API (`index.ts`), the pointer to the own target (`aim.ts`), local prediction (`predict.ts`), the 3D view (`three.ts`, WebGL2) and its eyes (`camera.ts`), the HUD and the rink surfaces (`render.ts`), helpers (`util.ts`) |
| `demo/` | Demo page, deployed to gh-pages on every merge to `master` |
| `docs/` | README screenshots |

## Commands

Node 24 (`.nvmrc`).

```bash
npm start           # demo with hot reload (Vite)
npm run dev:server  # WebSocket server on :8787
npm test            # Vitest
npm run lint        # Prettier + ESLint + tsc --noEmit
npm run build       # dist/: client, local, server, types
npm run size        # gzip budgets
```

The demo reads `?name=`, `?mode=local|server`, `?url=`, `?goals=` and `?rounds=`: two tabs with `?mode=local&goals=1` reach round 2 in one goal.

## Size comes first

- Budgets, gated in CI by `npm run size`: `dist/index.js` ≤ 33 KB gzip, `dist/local.js` ≤ 9.5 KB. Raise one only when the user agrees (last raised: client from 26 KB for the realistic scenes and the 3D podium; before that, client from 24 KB for the scenes' rooms round the table; before that, local from 9 KB for the bots' new play; before that, client from 20 KB for the 3D view, local from 8 KB for the bots; for the obstacle grid, client from 15.5 KB and local from 6.5 KB).
- No game library, no 3D library, no runtime dependency, no images, models, fonts or assets: everything is built from boxes, tubes, lathes and spheres in `three.ts`, its materials (wood, sandstone, snow, sand, water, cloth) computed in the fragment shader from one noise texture, the rink markings painted on a canvas.
- WebAssembly and Workers were ruled out for the game itself: the physics is a few circles.
- Browser bundles are built separately (client and local) and fully minified.
- Prefer plain functions and closures; reuse the drawing helpers (`fill`, `ball`, `shadow`, `line`…) before adding new ones.

## Architecture

- **The host is authoritative**: the Node server or the local host tab. Clients send only their pointer target.
- **The client predicts** its own paddle and the puck with the shared physics, rebased on each snapshot and eased on corrections. A snapshot is taken as the host state half a round trip ago (`ping` / `pong` every 2 s, at most 80 ms) and simulated to now. Inputs go out on the pointer event, at most one per 8 ms. Other paddles are interpolated 35 ms behind.
- **Sound**: Web Audio synthesis only (`src/client/sound.ts`), no audio files; silent until the first press, muted remembered in `localStorage`.
- **`src/shared` never touches the DOM or Node APIs.**
- **Obstacles are a pure function of the tick** (and the round's seed): every screen computes them with no extra traffic. Their motion period divides 65536 ticks so the u16 snapshot tick wraps seamlessly. Only their state (hits, removal, flight angle) travels, plus which obstacle holds the puck and for how long still. Randomness comes from `draw(seed, i)`, never `Math.random`, so host and prediction draw the same.
- **Wire format**: coordinates in fixed point (`SCALE` 16, up to 4095 units), snapshots at 60 Hz, a `match` message on every phase change carrying the round's scene, rink size, obstacle count and seed.
- **Local mode**: one tab hosts (elected with `navigator.locks`), its Room ticks from a Worker so a hidden tab keeps 240 Hz.
- `erasableSyntaxOnly` is on: no enums, no parameter properties, no namespaces.

## Physics and fairness

- Fixed step at 240 Hz, `ceil(size)` sub-steps on a bigger rink. Document the no-tunnelling arithmetic (per-step closing distance < contact distance) next to any speed or radius change.
- **Mirror symmetry**: obstacle layouts, motions and whirlwind senses mirror across the centre line; a centre mover may cross the line or wander on its own if it is fair over time.
- **Thumb-sized paddles**: `PADDLE_R` 75 (was 44), the user's call for phones: Ø 52 CSS px on an iPhone on its side (844 × 390), 48 on an 800 × 360 Android. A goalie covers 27 % of the mouth (40 % before the wide goals).
- **Bigger mallets with no obstacles**: `BIG_R` 90 on a rink with no obstacles, the default (the user's call: 75 made the game too hard to play); `paddleR(count)` gives the radius, from the obstacle count every screen already has (`match`), nothing more on the wire. Among obstacles it stays `PADDLE_R`: their layouts and guarantees are built for it. A goalie covers 32 % of the mouth.
- **Fast mallets**: `PADDLE_MAX_SPEED` 14400 (was 7200, the user's call: the client used to replay the own mallet on each snapshot, which ran it 2 to 3.5 × faster, and that was the speed players knew). A mallet and the puck close in by at most 70 units a step, under the 150 of their contact. Bots keep their own top speed (`Paddle.top`).
- **Strikes at the hand's speed**: a strike uses the mallet's velocity averaged over `SWING` (12 ms), `Paddle.hx` and `hy`, not that of the sub-step: the mallet covers each target in a sub-step or two then waits, so the same swing hit 3 to 6 × too hard, or not at all. The own target goes to the prediction on the pointer event (`track`), not on the next frame, or a snapshot in between freezes the mallet for that frame.
- **Wide goals**: `GOAL` 560, half the end (was 480, 380 before: the user's calls, goals came too rarely against bots, then the bigger mallets covered more of the mouth). The crease grew with it, `CREASE` 410 (was 380, 300 before): a keeper on its arc still reaches both posts inside it.
- **Real-size puck**: `PUCK_R` 60 (was 28, the user's call: it looked like a pea in the 3D view). The obstacles were redesigned for it, the geometry changed rather than the guarantees: iceberg, vortex and whirlwind r 90 and 80 (were 72 and 62), on cells x 400–520, y 250–270 (were 225–450 × 225–300); penguin, shark, genie lanes 345 off the centre line (were 280), sharks r 45 (was 44), zig-zag `ZA` 70. Only the goal-mouth rule is stated differently (below).
- **Guarantees on ice**, at every size, count and seed: every gap fits a paddle (150 units), a side lane to the centre line (a wall for paddles) fits a paddle and a puck side by side (270; the lanes leave 305), serve spots, centre spot and spawn points stay clear, straight shots from the centre spot reach every point of the middle 380 units of either goal mouth (the whole mouth before the wide goals; the obstacles are off by default since, so their geometry was kept). The last one is the straight shot itself (a puck-wide corridor from the centre spot to each of 21 points of each mouth stays free of every cell), no longer the stricter strip of the mouth's height: with a puck of 60 no iceberg that fills its cell could keep that clear and still leave a paddle between it and the board.
- **Sea**: the paddle rule holds there too now, at every tick, the full swing included: vortices to the nearest lane ≥ 180, lane to lane ≥ 177, the pair's lanes to the centre line ≥ 230 (it used to drop below a paddle, down to 84, while two sharks swung by). The wider lanes bought that; the shark zig-zag is as visible as before (±70). A shark is smaller than the puck, so a held puck is kept inside the boards (`twirl`).
- **Desert**: the user chose wandering genies over the paddle rule; there, only the puck alone must always fit (2 · PUCK_R + 20 = 140; the genies leave 214 lane to lane), and serve spots and spawn points stay clear. A side genie keeps a paddle and a puck to the centre line (275). Fixed obstacles keep the ice guarantees.
- **A served puck is not live**: obstacles let it through until a paddle touches it, so no obstacle starts a round or scores alone.
- **Serve on a free spot**: after a goal the puck goes to the first spot of its side, 160 units apart (the spot, then up to three steps either way), that no paddle or obstacle crowds. Never push paddles off a served puck: they rush back and strike it.
- A paddle squeezed against a board by a mover slips to its far side rather than getting stuck.

## Gameplay rules (agreed with the user)

| Topic | Rule |
| --- | --- |
| Teams | Players alternate left and right as they join; up to `players` (16: a table of 4 costs the host ~2 % of a core and each player ~5 KB/s, so 16 was the user's cap, 48 measured under 4 % of a core). Names are unique (`Bob 2`). |
| Tables | At most `table` (4) players per game, the user's call. Past it, each round (and every arrival or departure during its countdown) deals the players again, each team shuffled, to `min(ceil(players / 4), smaller team)` tables, the bigger team dealt round them first and the smaller one going on from there: 5 → 3 + 2, 6 → 3 + 3, 7 → 4 + 3, 9 → 3 + 3 + 3. Each table plays its own world, rink and obstacles fitted to its players, snapshots and goals to its players only; the others get its score (`boards`). A table done waits on 'break', no round winner yet. Round winner: most tables won, then most goals at all tables, then the first table won. A joiner mid-round sits at the smallest table still playing (it may go past 4 until the next deal); a table that loses a side goes to the other side. One table: nothing of this on the wire. |
| Crease | A half-disc of radius 300 × size in front of each goal. Only the defender in it nearest the goal (lower id on a tie) stops the puck; the others are ghosts, drawn see-through, the puck goes through them. Computed from positions every sub-step (`solid()` in `physics.ts`). |
| Match | 3 rounds to 3 goals (was 5, the user's call: an ice breaker is short), all played (one scene each; most rounds won takes the match, the last round's winner on a tie), a "3, 2, 1, PLAY!" countdown (3 s) before each round. |
| Points | Hit +1 (only when the previous toucher was someone else, or after a serve), goal +20, own goal −10 (last toucher), round won at the player's table +10 per player, match won +30 per player. |
| Bots | They play like a hand on a mallet, so they glide (the user's call: they used to jump to a new random spot six times a second). Top speed 1300 × size, acceleration 16000 × size, set on the mallet as `Paddle.top`; ×0.6 in defence, so a good shot beats them. A thought every sixth of a second: the role, the puck's velocity (read late, and a little wrong). The bot of a team nearest the puck plays it: it blocks a fast one, shoots a slower one from behind it, straight or off a board, where the opponents and the obstacles leave room; the others keep the goal. A player who stands still is not waited for. Bot matches score 1 to 4 goals a minute at a table. |
| Uneven teams | The smaller team starts each round with 1 goal per missing player; an upset win multiplies its match bonus by bigger / smaller. |
| Rink size | √(players at the table / 3), from 1 (up to 3 players) to 2 (12 and more): ×1.63 at 8. Was √(players / 2): at 8 players everything was drawn at half size, unplayable; √(players / 4) then felt cramped (the user's calls). Host pages should give the game all the height they can (`fill`). Puck and paddle radii do not scale; speeds, goals and obstacles do. |
| Obstacles | Off by default (`rules.obstacles`, the user's call: they made a hard aim feel random); the scenes keep their tables, weather and sound. On: 8 − players at the table, from 7 (1 player) down to none from 8 players on, too crowded for them (the user's calls; it used to grow with the players). In mirrored pairs plus a centre mover when odd (1: the centre one alone). |
| When the rink changes | While waiting, at round start, and at every serve until someone touches the puck. Never while the puck is in play. |
| Scenes | One per round, in turn, each with its own play: ice (icebergs, sliding penguins), sea (vortices, zig-zag sharks), desert (whirlwinds, wandering genies). `classic` is an empty rink. |
| Vortices | Suck the puck under for 0.6 to 1.4 s (a random draw), then let it up at rest on a random spot clear of paddles and obstacles, at least 300 units from the goal lines, mirrored for a vortex right of the centre line. The client draws a splash there and pops the puck back to its size (`RISE`, 700 ms). |
| Sharks | Eat the puck, keep it 0.6 s while swimming on, then spit it from their rim in a direction drawn from the seed, never at a player: aimed at the shooter, two players could send it back and forth through the shark. Never shot out. |
| Whirlwinds | Catch the puck, turn it in their eye out of every paddle's reach for 0.6 to 1.4 s (a random draw), then fling it from the rim in a random direction. Each catch is a hit. Two turns a second (`TURNS`, was 2.5) and sinking at `SINK` 1400 units/s (was 600): at the rim of an r 90 whirlwind the puck would otherwise go past `PUCK_MAX_SPEED`, and the longer way to a puck-sized eye (r 30) would leave it deep in the eye for under 70 % of the shortest hold. |
| Genies | Float at random in a fixed band: along their lane, up to 30 units off it, between waypoints drawn from the round's seed. Never shot out. A hit makes the puck vanish, served again on the serve spot of the shooter's opponents, and the host's spell freezes the genie and its victim, the last toucher, for 5 s (`STUN`; `ObstacleState.cast`, `victim`, `lag` on the wire): the victim stays put but solid, a bolt joins them all along, a draining ring and a countdown on the victim; then the genie floats on from where it stood (its route `lag` ticks behind). One victim at a time: a casting genie is a plain bumper. The centre spot would not do: the centre genie floats over it. |
| Fixed obstacles | Each game and round, each one on a random cell of a 7-cell grid in front of its goal (`CELLS`, every cell keeps every guarantee); the two of a pair in opposite halves, the two of a side too; another cell at each respawn (`times`); break after 3 hits. Spawn points under one are skipped. |
| Movers | Penguins are shot out on the first hit; sharks and genies never. |
| Respawn | 10 s after removal, intact; a ghost that blocks nothing for the last 3 s. |
| End screen | A hall at night in 3D (`podium` in `three.ts`): the top three on the podium (goals, then points), the first holding the cup up, the crowd in the players' colours, floodlights, confetti; over it the winning team, names, goals and a small points ranking (`stadium` in `render.ts`). |

## Drawing

- **3D only**, the user's call (the flat view is gone): WebGL2 by hand on a canvas, under a 2D canvas that carries the HUD, the names and the round messages, both in a Shadow DOM; nothing leaks into the host page. Without WebGL2 the game shows a message instead, and ignores the pointer.
- **First person**: each player sees the table from behind their own goal (`camera.ts`), eyes 1000 units up and 200 behind the line (1 unit ≈ 1 mm of a real table), the opponents' goal far up the screen. The own goal and its net are not drawn: they would stand in the player's face. `camera.test.ts` holds the round trip of `project` and `unproject`.
- **Aiming** (`aim.ts`, the user's call: a trackpad was too coarse by the centre line): across, the mallet is under the pointer; along, the own half is spread evenly over the screen from the goal line to the centre line (`reach`), where perspective gave its far quarter 149 px against 391 for the near one (1440 × 800). A 1€ filter (min cut-off 1.5 Hz, beta 0.012 per unit/s) calms a slow move's tremor, keeps a swing on time, and runs every frame so the target catches up at rest. Its speed is the gap to its output over a fixed 2 ms (`GAP`), so it lags as little at 60 events a second (Safari, Firefox) as at Chromium's 1000 raw ones. A click in play locks a mouse pointer (`lock`, default on): moves then steer the mallet at `gain` (the own half over its screen height) × the sensitivity, `-` and `+`, kept in `localStorage`; Escape, or the end of play, frees it. Moves, locked or not, are read from `pointerrawupdate` when the browser has it. Locked, the `pointermove` after each is ignored. Unlocked, it brings only its lead (its predicted point over its point), added to the raw moves for `LEAD` (25 ms): taken as a point, it sent the target a frame ahead and back on the next raw move. Embedded views may refuse the lock (`WrongDocumentError`): the pointer then works as unlocked.
- The table spans the full width of the canvas, whatever its aspect (the user's call: the most room to read the game). Seen down its length it is a trapezoid much wider than tall: on a landscape screen it is drawn up to 2 × wider than true to reach the edges (`STRETCH`), the pointer follows; past that (a phone on its side) it keeps the height and leaves a margin.
- The canvas has no bands: the buttons and the round line along the top (`NAV`, 52 CSS px), each team's score, round dots and roster in a top corner (`COL`), beside the far end of the table, which perspective leaves narrow. Game info never goes over the play area (the round messages, the countdown and the goal flash are the exceptions). `fill` gives the canvas the whole box; without it the canvas is 5:3 (2.6:1 on a phone on its side), drawn the same way.
- Each scene its table (`THEMES` in `three.ts`): glossy ice with snow, rippling water with a ship's rail and rope net, matt sand with sandstone boards and blowing sand, the dark classic table. The rink surface is painted flat once per scene (`surface` in `render.ts`) and laid on the table; the shader adds what moves or catches the light (ripples, caustics, scratches, grains); reflections show through ice and water. One sun a scene, its shadow map, linear light then a tone map.
- **Each scene its room** (`ROOMS` in `three.ts`, the user's call: the black round the table): a snowy pine forest with igloos and peaks, islands with palms, boats and buoys at sea, dunes, pyramids, cacti and an oasis in the desert, an arcade hall with neon for classic. Built from the same shapes, once per scene, scattered round the table by `rnd`, an aisle left clear behind each goal; far ground fades into the scene's sky. The HUD text has a soft shadow to stay readable over it.
- **Feedback** (the user's call, in place of the obstacles): the puck's light and trail take the colour of its last toucher, the own hits from the prediction, the others' from contact in the snapshots (their hits are not predicted); a ring spreads where it hits a mallet (that colour) or a board (white). A goal lights the boards gold (red against us), names the scorer under GOAL! (OWN GOAL! when they put it in their own net: `by` on the `goal` message), shakes the 3D canvas a moment (a hard shot too, softer; none under `prefers-reduced-motion`) and buzzes a phone (`navigator.vibrate`: one short tick on the own hits). A ring marks the own target where the mallet lags 60 units behind it.
- Puck and mallets are drawn at their true radii (`PUCK_R`, `PADDLE_R`): no minimum size any more. Names float over the other players' mallets, never over the own one.
- Fonts never under 12 CSS px. Target 60 fps with 16 players.
- Check every screen at 343 px wide (phone), at 844 × 390 (a phone on its side, the way it is played) and on dark text against light ground (names on sand and ice).

## Tests

- Vitest. A fix comes with a test that **fails without the fix**: prove it by disabling the fix once, from a backup copy, never with `git checkout` on uncommitted work.
- Long sweeps (angles, seeds, ticks) must stay fast on CI (it is slower than a laptop): stop a run once its checks are done, and give a sweep an explicit timeout.
- Do not hard-code timings or rates that depend on the machine; tolerances must hold on a loaded runner.
- Keep the scrambled-game invariants on every scene: no overlap beyond 0.1, no stuck or pinned puck, no NaN, puck inside the rink or a goal slot.
- Visual work: play the demo (`?arena=ice|sea|desert&bots=3`) in Chromium with WebGL2, look at a screenshot of each scene from both ends of the table, then report. Client tests fake the 3D view (`./three`) and check what it is given.

## Git, PRs and releases

- Branch from `master`: `feature/…`, `fix/…`, `docs/…`. One PR per change; keep unrelated work apart.
- Every PR carries exactly one label: `release:major`, `release:minor`, `release:patch` or `release:skip`. Merging into `master` releases at once, no approval: the run publishes `master` with the strongest label among the PRs merged since the latest tag, one run at a time. Pick the label with care: merging is releasing.
- Stacked PRs: merge one, wait until the next shows `master` as its base, then merge it. Merged in a burst, they land in their base branches instead.
- Update a branch with a rebase on `origin/master` and `--force-with-lease`, never a merge commit.
- Pushing changes under `.github/workflows/` needs the `workflow` scope: if the shell's `GITHUB_TOKEN` lacks it, push with `env -u GITHUB_TOKEN`. Large binary pushes may need `git -c http.postBuffer=157286400 push`.
- Dependabot ignores TypeScript majors: bump TypeScript and `typescript-eslint` together, by hand.
- Conventional commit subjects (`feat(scope): …`, `fix: …`, `test: …`, `docs: …`), in English.

## Working with several agents

- Write the shared contract first (types, signatures, constants) and commit it.
- Give each agent its own worktree from that commit and a clear file ownership (for example rules: `src/shared`, `src/server`, `src/local`, `predict.ts`; drawing: `three.ts`, `camera.ts`, `render.ts`, `util.ts`, drawing in `index.ts`, `demo/`).
- Merge by hand: fast-forward one branch, cherry-pick the other, resolve, run every check, then look at the result in a screenshot.
- Check the seams between agents (for example the turning sense of a whirlwind in physics and in the drawing).

## Writing

- English for code, comments, docs, commits and PRs.
- Comments state the non-obvious fact and stop. Lists and tables for enumerations.
