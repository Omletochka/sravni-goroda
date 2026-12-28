# Technical overview

## Runtime and deployment model

Node.js 24 LTS, Express 5, ws 8, Argon2id via the maintained `argon2` package, SQLite via `better-sqlite3`, optional PostgreSQL via `pg`. Exact dependency versions are in `package-lock.json`. Leaflet 1.9.4 is vendored with its license; no font/script CDNs are required. Map tiles still require network access.

This is a **single-writer, single-server** application designed for a small deployment. It is not a horizontally distributed game platform. SQLite uses a filesystem ownership lock and full-synchronous WAL. PostgreSQL uses a session advisory lock: use a direct connection, not a transaction pooler. Attempting to launch a second owner fails rather than silently creating independent rooms. Use stop-before-start deployment when retaining the same database. The supplied VPS Compose recipe does this explicitly.

The initial version uses one atomic state document in a SQL table. This makes accepted answers, scores and account mutations atomic and straightforward to back up. It also means write cost grows with the state size; use profiling/load tests and normalized tables before scaling substantially. No numerical concurrent-player SLA is claimed.

## Trust boundaries

- Express static middleware serves **only `public/`**. Databases, server files, node_modules, environment variables and backups are outside this root.
- Authentication is HTTP-only session cookies, SameSite=Strict; production deployment sets Secure. Tokens are random, only token digests are stored, sessions expire after 30 days. User IDs are public identifiers, never credentials.
- Register/login wait for server success; no passwords or fake user database in localStorage. Logout revokes the server session and closes its WebSockets. Password changes require the current password and revoke other sessions.
- Origin is checked on mutations and WebSocket upgrades. Canonical origin is `PUBLIC_URL`, then Render's service URL, then the same-origin request host for development. Trust proxy is opt-in and assumes one controlled proxy.
- Rate limits apply to API requests, authentication and each WebSocket. Payload sizes are bounded; ws handles framing, ping/pong and fragmentation. Slow consumers are disconnected. A heartbeat detects dead clients.
- Server computes the canonical answer, winner and scores from its dataset. No `realVal`, client streak or client winner update is accepted.
- Every game mutation checks account membership, current phase and round. Numeric answers must be finite, within range and match the permitted precision; the first accepted answer is final. Late and stale answers are rejected.
- Online presence groups all sockets of a user. Multiple tabs cannot match that account against itself. The last disconnected socket starts a 45-second grace period. Explicit leave is different from disconnection.
- Public comparison data is intentionally readable in the browser. This is not cheat-resistant competition against players who inspect that data. No cryptographic or anti-automation security claim is made.

## State machine

```text
queue OR invitation
      ↓
round (startAt → deadline; answers accepted once per participant)
      ↓ both answers OR deadline
result (canonical answers, winner, cumulative scores)
      ↓ both ready                       ↓ target score reached
next round                              finished

explicit leave → finished immediately
last socket gone → reconnect grace → restore OR finished
result idle timeout → finished
```

A round lasts 25 seconds following a short shared countdown. A single received answer wins over a missing answer, equal distances draw, two missing answers draw. Match target: 10 points. A hard cap of 30 rounds prevents endless repeated ties: the score leader wins at the cap, or the match is drawn if scores are equal. Both participants must be ready for the next round. After 2 minutes on the result screen the match ends; if exactly one participant is ready and online, that participant wins the match, otherwise no winner is assigned.

Matches, accepted answers, sessions, scores and user data are persisted. Queue, invitations and online presence are transient: they are safely cleared on restart, rather than resurrecting stale online users. Absolute round deadlines remain authoritative across process restarts. Existing unfinished matches get a fresh reconnect grace period on startup. Long outages can therefore end an overdue round or match; service uptime is not fabricated by the client.

All mutations are serialized. State and transient maps are rolled back on validation/persistence failure; network snapshots are broadcast only after a successful write. Graceful shutdown stops accepting connections, waits for writes and closes storage. PostgreSQL connection failure causes the process to terminate so its supervisor can restart it and reload canonical state instead of continuing from a disconnected, unfenced in-memory copy. Deploy with automatic restart, as in Compose or a Web Service.

## HTTP API

- GET `/healthz`, `/api/config`, `/api/me`, `/api/leaderboard`
- POST `/api/auth/register`, `/api/auth/login`, `/api/auth/logout`
- PATCH `/api/profile`
- GET `/api/users?q=...`
- POST `/api/friends/request`, `/api/friends/respond`
- DELETE `/api/friends/:id`
- POST `/api/solo/new`, `/api/solo/answer`

Authenticated endpoints derive identity from the cookie; a posted user ID does not choose the acting account. API errors are JSON, private responses are not cached, server-side failures are logged without returning stack traces. There is no permissive cross-origin API configuration: frontend and backend use the same origin.

## WebSocket protocol

Authenticated same-origin connection to `/ws`. All outgoing commands include a client `requestId`. The server sends an `ack` with the same ID and either `{ok:true}` or `{ok:false,error}`. Commands:

- `sync`
- `queue_join`, `queue_cancel`
- `invite_send {targetId}`
- `invite_cancel {inviteId}`
- `invite_respond {inviteId,accept}`
- `answer {matchId,round,value}`
- `ready {matchId,round}`
- `leave {matchId}`
- `dismiss {matchId}`

`state` snapshots contain the caller's own hydrated profile/friends, online users and busy flags, leaderboard, queue state, incoming/outgoing invites and the caller's current match. Other users' sessions, passwords and private profile fields are never included. During a round, only the caller's accepted answer and an opponent-submitted boolean are exposed; the result contains both answers and the canonical value. Every message contains `serverNow`; the browser uses it to estimate clock offset and display the server's absolute deadline, not to decide when a late answer should count.

The browser reconnects with jitter/backoff and requests a fresh snapshot. It does not pretend an unacknowledged answer was accepted. Restoring a page or connection shows the server's saved answer. The UI doesn't regenerate bot values in the PvP path. A bot is a separate local state and is explicitly labelled as training.

## Browser/UI implementation

Vanilla JS SPA, shared account component, semantic labels, native dialog focus containment/Escape, visible focus indicators, reduced-motion CSS, keyboard switching of comparison tabs, status/error live regions. Core CSS/JS/fonts do not depend on external CDNs. The map degrades to an explanatory message/coordinates if tiles fail. Old paths redirect to the matching route.

Server state updates do not redraw comparison inputs. In the game, draft values are retained and identical periodic snapshots do not rebuild the form. Only canonical state changes determine accepted answers, round results and final scores. A reminder is shown when leaving the game route without leaving an active match.

## Testing

`node --test`: game rules, dataset, state/ownership, backups, auth/session lifecycle, profile uniqueness, friends, queue/cancel/expiry, invitations/refusal/cancel/expiry, participant/phase/round enforcement, score consistency, timeouts, readiness, explicit leave, multiple tabs, reconnect, SQLite restart and optional real PostgreSQL restart.

`test/browser.py`: end-to-end with separate Chromium contexts, ordinary visible account forms, 10-round match at the default 10-point target, forced network interruption/reload, matching results, real WebSocket answers, social flows and clean-browser login. Uses a staging server and disposable accounts.

`test/accessibility.py`: automated axe WCAG-tagged scanning; does not replace manual assistive-technology testing. The scan context bypasses CSP only to inject the test tool. The end-to-end test runs with the real CSP enabled.

A successful local test is evidence for the tested scenarios, not a guarantee of every network, browser, payment provider or future deployment. Docker/Caddy files are supplied and syntax-checked; external production hosting/DNS/TLS issuance must still be verified after deployment by the owner.


## UI release 3.0

`public/theme-init.js` applies saved appearance before styles. `public/ux.js` owns local preferences, Web Audio oscillators, multi-tab audio ownership, one-shot state-transition feedback and reduced-motion handling. `public/app.js` remains the view/controller for authoritative server snapshots. Initial/reconnected snapshots prime feedback silently; audio and animation never advance a round or decide a score. No additional runtime dependency is required.

The OSM layer checks fetch response status before decoding images (CORS supported by the selected standard provider), honours default browser caching, passes a genuine origin Referer and uses temporary blob URLs that are released after load/error/unload. Aborted tiles are cancelled on map teardown. CSP permits this exact tile host for connect and images, plus blob images, but no remote script CDN. Do not introduce anonymous proxying, cache bypass or bulk prefetch.

Both themes use CSS tokens rather than bitmap inversion. Manrope is served locally, OFL text in `public/fonts/OFL.txt`. SVG icons and `atlas.svg` are local. No user accounts or secrets are stored in preferences. `test/design.py` verifies appearance, audio, map failure handling, CSP, responsive layouts and accessibility; its map requests are mocked to avoid automated tile traffic.

## UI release 3.1

`public/questions.js` maps all sixteen category keys to specific multiplayer and duel questions, labels and unit hints. It loads before the controller and is covered by Node and browser tests. The duel renders a next-pair action only after an answer and moves keyboard focus to it; skip is no longer offered.

Preferences use `sg.preferences.v3.1`: default dark and sound enabled. Only legacy volume and reduced-motion values migrate from 3.0. Later explicit theme/sound choices persist. WebAudio still requires a user gesture and active-tab audio ownership. `UX.detent()` uses one 12ms noise buffer, band-pass filtering, gain envelope and a 55ms throttle for actual numeric input changes. Programmatic mirroring never dispatches an extra input event. The effect obeys global mute and volume; it is not part of authoritative game state.

The dataset has `status: imported`, with owner-reported manual OpenStreetMap provenance, ODbL attribution and no invented snapshot date. Validator support for this metadata does not relax numerical validation. Values/coordinates/IDs are identical to 3.0.

## UI release 3.2

The hero globe is now self-contained inline SVG returned by generated `homeAtlas()` in `public/app.js`. It does not request `/atlas.svg`; that asset is retained only for compatibility. Natural Earth 110m land, graticule, a great-circle route and the two WGS84 city coordinates share one orthographic projection centered on 90E/25N. Generated inputs and a build-only d3-geo script live in `scripts/atlas-source/` and `scripts/generate-atlas.mjs`. No runtime dependency was added. Explicit SVG aspect ratio and width containment prevent resource-loading layout shifts and horizontal overflow. Logo rendering is larger; the PNG and game/persistence code are unchanged. Preferences remain under `sg.preferences.v3.1`.

## Release 3.3: link rooms, pinned rules and bounded personal history

`lib/rooms.js` validates room settings against fixed server choices, known category keys and region names. Empty, duplicate or unknown selections and client-supplied fields outside the schema are rejected. Room state lives in the existing version-2 atomic payload, under `rooms`. Each owner has at most one room. It expires after ten minutes, can be cancelled only by its owner, and is consumed atomically by a successful two-account join. Both accounts must be online and not in an active match. Queue/search and regular invitations retain their standard rules. A pending room owner is marked busy in presence, without publishing the invitation link in the global list.

WebSocket commands:

- `room_create {settings:{categories:string[],regions:string[],roundSec:15|25|40,targetScore:5|10|15}}`: returns an acknowledged `roomCode`; it does not start a match.
- `room_join {code}`: the recipient explicitly joins after seeing the rules; returns `matchId`. Joining one's own room, joining after expiry/cancellation, or reusing a consumed link fails.
- `room_cancel {code}`: owner-only cancellation.

`GET /api/rooms/:code` permits an unauthenticated preview of the host nickname, online state, settings and expiry, not login, password, sessions or a list of rooms. Links are intended for direct sharing; possession of an unexpired link is sufficient to take its free seat after account login. No intended-recipient allowlist is claimed.

Every new match captures its effective settings. `G.matchConfig` applies that snapshot for timer/target/round limit, and `G.question(settings)` filters category and city pools. Server view exposes `roundSec`, `maxRounds`, `settings` and `source`, never the active canonical answer. Settings persist across restart. The UI uses the match's duration, not a global constant, for custom rounds. The existing ordinary rematch remains ordinary and is labelled accordingly after a custom game.

`Rooms.archiveMatch` records both perspectives exactly once at completion, in `user.matchHistory`, capped at fifty and sorted newest first. Each entry snapshots opponent nickname, relative scores, outcome, finish reason, round count, timestamps, source and settings. The user-facing win/loss/draw summary describes those retained rows, not lifetime statistics. The authenticated `GET /api/history` returns only the session user's rows and does not accept a target user ID. History is not embedded in public presence or other users' profiles. Bot training never enters server matches or history.

Startup backfills still-present completed matches before the daily detailed-match GC. Already-deleted historical games cannot be reconstructed; lifetime online win counters are not re-awarded. Version-2 data loads additively without clearing accounts. Roll back code only with a deliberate backup/restore plan; old versions do not implement new room/history semantics.

`profile.duelStreak` exposes the user's existing server solo streak. The prominent solo scoreboard shows current streak and best before and after questions. Guest best uses localStorage `sg.duel.best.v1` with a memory fallback; a guest value is never uploaded as an account record. Existing preferences remain under `sg.preferences.v3.1`.
