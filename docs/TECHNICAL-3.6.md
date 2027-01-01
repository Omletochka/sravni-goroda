# 3.6 — runtime and storage notes

## Deployment invariant

Same Render Web Service, same URL and Neon DATABASE_URL. No schema reset, advisory-lock change or multiwriter bypass. `lib/render-handoff.js` keeps `/livez` responsive while waiting for the previous owner of PostgreSQL advisory lock `(1936879209, 2)`; only the new primary opens application/database traffic. `/healthz` reports 3.6.0 and actual storage after readiness. Account IDs, passwords, sessions, friendships and old histories keep their existing formats.

## Navigation

`#solo` is the same solo implementation, now labelled «Битва городов». `#online` is the multiplayer hub. `#numbers` contains the previous numerical lobby, room and match UI. Existing `#online?room=...` invitation URLs are still accepted. Standalone `/couriers.html` and `/world.html?mode=capture|borders` return to the hub. Busy checks remain authoritative on the server.

## Country bots

`lib/world-games.js`: `practice`, `planBots`, `BOT_LEVELS`. Practice reuses create/start and normal claim/plan/tick validation. Synthetic `world-bot:<roomCode>` participants are local to the room, never persisted as user accounts. Human-only histories carry `practice`, `botLevel` and display names. Public room listing excludes practice; joining a practice room is rejected. Owner leave ends/dismisses the practice room.

Capture: next action is persisted in `botNextAt` and scheduled through `needsTick`. Levels change delay/error chance: easy 8.5s/30%, normal 5.5s/12%, hard 3.2s/3%. Incorrect guesses use the ordinary cooldown. No capture is made while the human owner is offline; the 6-minute deadline still applies. Tick processes one action, never an offline catch-up burst.

Borders: bot BFS plans legal land/optional-sea neighbors via checkpoint then finish, respecting closures. Easy/normal periodically stay in place; hard does not deliberately skip. Plans stay server-side like human opponent plans. One shared turn is processed at a time. In practice, no turn advances while the human owner is offline; nextTick is rescheduled. A disconnected human multiplayer participant still stays in place under normal multiplayer rules. Maximum turns and idle expiry remain.

## Courier relative geometry

`public/courier-navigation.js` is a dependency-free UMD helper shared with `lib/couriers.js`. It wraps angle differences and classifies forward/slight-left/left/back/right/slight-right. Angle arithmetic is internal; displayed commands are relative words, not numbers. The client recomputes live guidance against current Pannellum/fallback camera. `nearest` chooses a neighbor within the forward cone; it never invents a connection.

Each scene exposes `initialYaw` from travel heading (or the initial route edge), plus `guide` only for a bot Navigator. Guide chooses a legal next edge toward the current stage or stage object orientation when at it. Server stores `previousNode` / `travelHeading` with accepted movement. Old persisted bot messages with numeric-degree instructions are filtered out of the displayed chat.

Control points are enforced in `move`: the current required stage cannot be walked past before confirm. Confirm still validates participant role, scene, revision, stage and camera proximity. Camera validation is cooperative game logic, not proof of what pixels a modified client displays. Both participants must be online; the server load barrier continues to require the Courier's actual scene load acknowledgment. A slow Navigator observer does not deadlock the Courier.

Local assets are inventoried at startup. Creating a Courier room uses a temporary room map; only after its selected route's images are present is the room committed and invitations/queue removed. Failure cannot leave a new active room. `/api/courier/catalog` reports localAssets counts. It checks file presence, not image decoding; the release asset check separately verifies hashes and dimensions.

## Panoramas and voice

Standard images use same-origin `/courier-scenes/*.jpg`. HD is optional remote Panoramax imagery. Attribution/licenses stay visible. Human Navigator map uses OpenStreetMap tiles; country games use the included GeoJSON. Former experimental SDK endpoints return 410 and no longer expose browser keys or expanded SDK CSP.

Human text chat remains escaped text and uses the shared server validator. Direction quick phrases belong only to Navigator; Courier has replies. Microphones start only on explicit button clicks. Audio is WebRTC with public STUN, no TURN and no universal NAT guarantee. Signaling/camera/loaded flags are ephemeral. TURN infrastructure and speech recognition are not part of this release.

## QA boundary

Tests must use local disposable SQLite or a PostgreSQL database whose name ends in `_test`. Browser QA creates disposable accounts. Do not aim it at the production database or URL. `test/browser36.py` covers menus, both autonomous world bots and two-human Courier/voice; `test/courier-routes36.py` drives all nine scenarios through UI. Recording is a separate visible-browser-control run with native viewport video, not synthesized still frames or a server-only traversal.
