> Историческая архитектура 3.4. Изменения чата, голоса, ботов, локальных кадров и барьера загрузки в 3.5 — [TECHNICAL-3.5.md](TECHNICAL-3.5.md).

# Courier test: architecture and catalogue contract

Version: 3.4.0-test.1. This is a limited Panoramax implementation; a Google integration is not included.

## State and persistence

`lib/couriers.js` is an independent authoritative state machine. `lib/game.js` and `lib/store.js` are unchanged from the 3.3 baseline. `server.js` integrates authentication, persistence transactions and existing busy checks with this new machine.

Durable fields live in `state.courierRooms[code]`, with per-user `courierHistory` (50 latest entries). Rooms progress through `lobby → playing → finished`; a room has one route, exactly two players, complementary roles, one current node/revision, stage index and shared stats. Each accepted movement increments revision. Changing roles in the lobby also increments revision and resets readiness. Finish archives the shared result once for each player; dismiss only hides the result for the requester.

Loaded flags and camera frames are ephemeral maps. They are not stored in the account JSON on every frame. Loading/quality changes emit `courier_unloaded`; actual viewer decode emits `courier_loaded`. Both include code/scene/revision; stale and foreign events are rejected. Movement and confirmation require both players online and loaded. A restart clears ephemeral flags, so clients reload/re-acknowledge the current scene before continuing.

Camera frames from Courier are client-throttled to 750 ms and server-limited to 300 ms minimum. No guarantee against a malicious client forging a camera exists: the server checks valid ranges and angle proximity, not pixels on the user's screen. This is cooperative gameplay, not an anti-cheat proof.

There is no hard game-over timer. Shared elapsed time continues through disconnections. Lobby links expire after 20 minutes; six hours without durable game action ends an active room; finished rooms are collected after a day, while user history remains independently capped at 50 entries.

## Client

`public/couriers.html`, `.js`, `.css` use the existing cookie/session endpoints, UX/theme/sound and local libraries. Pannellum loads equirectangular SD/HD images directly from the public source. Navigator mirrors camera yaw/pitch/hfov and uses Leaflet for the source GPS graph. The Courier state is redacted: no full route coordinates or path; the extended map endpoint authorizes Navigator only. Browser code is not a secrecy mechanism for public panorama metadata.

Movement arrows represent valid graph edges, not an omniscient arrow towards the distant target. The arrival marker exists only at the current stage's selected scene. Clicking it opens a confirmation dialog; the server checks stage, scene/revision, role, both loaded, and submitted camera orientation before advancing.

If a photo fails, the scene remains unacknowledged and play waits; no fallback to invented imagery or invisible teleport. If OSM background tiles fail, the client displays a notice and keeps route geometry. Public image hosting is not an SLA; observed rate limiting is documented in the test report.

## HTTP

- `GET /api/courier/catalog`: enabled/experimental flag, catalogue version, public route summaries, lengths, signals.
- `GET /api/courier/rooms/:code`: safe invite preview; not the full graph.
- `GET /api/courier/rooms/:code/map`: authenticated Navigator participant only.
- `GET /api/courier/history`: current authenticated user's last 50 results.

## WebSocket

All durable commands go through existing serialized state transactions and return request-id acknowledgements:

- `courier_create {level, role, routeId}` (`random` supported for role and routeId).
- `courier_join {code}`.
- `courier_role {code, role}`; lobby only.
- `courier_ready {code}`.
- `courier_move {code, sceneId, revision, to}`.
- `courier_confirm {code, sceneId, revision, stageIndex, camera:{yaw,pitch,hfov}}`.
- `courier_signal {code, signal}`.
- `courier_leave {code}`; ends for both and dismisses the leaver's result.
- `courier_dismiss {code}`; finished only.

Ephemeral `courier_loaded`, `courier_unloaded` take `{code,sceneId,revision}`; `courier_camera` adds camera. Outbound `courier_state` updates game/loaded state and `courier_camera` updates the peer camera. The ordinary `state` snapshot includes `courier`; reconnect uses existing `sync`.

The feature flag `COURIERS_ENABLED=false` blocks new creation/joining, not existing progress/leave/history. Existing standard matchmaking, invitations and 3.3 rooms reject active courier players as busy.

## Versioned dataset

`lib/courier-catalog.json` version 1 contains `provider`, `collection`, retrieval/capture dates, author/license, `routes[]` and `nodes{}`. Source links and image metadata are retained per node.

Each route has an ordered `path`, a bounded `allowed` node set (including short backtracking margins), `start`, lengths, level, final-object description and ordered `stages`. A stage contains the selected node, yaw/pitch and `virtual` flag. A virtual checkpoint must not be presented as a real POI. All nodes must exist; every main-path edge must be a real selected-neighbour edge, and stages must be reachable in order.

Current selected edges skip some adjacent raw photos but follow the original contiguous previous/next sequence; the source gap was excluded. Neither neighbour graph nor GPS establishes legal pedestrian access. Source bicycle capture, image date, object identity and present-day access must be separately reviewed when adding routes.

For a future catalogue revision, do not silently replace/remove nodes required by persisted active rooms. Keep old route/node IDs available until those rooms finish or implement explicit per-room catalogue-version loading. The current single bundled dataset is sufficient for this fixed test, **not** a hot-swappable catalogue management service.

Before promoting a route from experimental: inspect every scene and connecting raw segment, verify spherical image availability/camera heading, review OSM object/access references and any source-date discrepancies, adjust marker on the visible object, do a two-player browser walkthrough, retain photo licenses, and run local graph/state tests. Do not call the existing nine scenarios a fully manually verified database.

## Future provider boundary

State-machine identifiers/roles/confirmations can remain, but loading and metadata are currently Panoramax-specific. A production Google path requires separate source/viewer adapters for scene ID validation, neighbouring moves, camera normalization/events, loaded/error handshake, attribution and map-policy requirements. Add separate provider-specific catalogues and policies; do not scrape/rehost Google imagery or assume it can use the OSM/Panoramax combination unchanged. No ready-made Google switch is claimed here.
