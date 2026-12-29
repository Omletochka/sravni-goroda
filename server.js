"use strict";
const http = require("node:http");
const path = require("node:path");
const { randomUUID, randomBytes, createHash } = require("node:crypto");
const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const cookie = require("cookie");
const argon2 = require("argon2");
const { WebSocketServer, WebSocket } = require("ws");
const { openStore } = require("./lib/store");
const G = require("./lib/game");
const Rooms = require("./lib/rooms");
const C = require("./lib/couriers");
const W = require("./lib/world-games");
const Chat = require("./lib/room-chat");
const own = (map, key) =>
  typeof key === "string" && Object.hasOwn(map, key) ? map[key] : null;
const hash = (s) => createHash("sha256").update(s).digest("hex");
const SESSION_MS = 30 * 24 * 3600000;
const COOKIE = "sg_session_v2";

async function createApplication(options = {}) {
  const config = {
    roundMs: 25000,
    countdownMs: 1200,
    targetScore: 10,
    maxRounds: 30,
    reconnectMs: 45000,
    resultIdleMs: 120000,
    queueMs: 60000,
    inviteMs: 60000,
    roomMs: 10 * 60000,
    ...options.game,
  };
  const store = await openStore({
    dataDir:
      options.dataDir || process.env.DATA_DIR || path.join(__dirname, "data"),
    databaseUrl: options.databaseUrl ?? process.env.DATABASE_URL,
  });
  let state = (await store.load()) || {
    version: 2,
    users: {},
    sessions: {},
    matches: {},
    solo: {},
  };
  if (state.version !== 2)
    throw new Error(
      "Unsupported database version. Restore a compatible backup.",
    );
  state.rooms ??= {};
  C.init(state);
  W.init(state);
  const courierLoaded = new Map(), courierCameras = new Map();
  const loadedKey = (r, uid) => r.code + ":" + uid;
  const isCourierLoaded = (r, uid) => uid === r.botId || courierLoaded.get(loadedKey(r, uid)) === r.revision;
  const courierView = (r, uid) => C.view(state, r, uid, online, isCourierLoaded, r && courierCameras.get(r.code)?.revision === r.revision ? courierCameras.get(r.code) : r ? C.botCamera(r) : null);
  for (const m of Object.values(state.matches))
    m.settings ??= G.settingsFor(m, config);
  const queue = new Map(),
    invites = new Map(),
    sockets = new Set();
  let chain = Promise.resolve(),
    shuttingDown = false,
    healthy = true,
    lastGC = 0;
  const now = () => Date.now();
  const online = (uid) =>
    [...sockets].some((s) => s.uid === uid && s.readyState === WebSocket.OPEN);
  const active = (uid) =>
    Object.values(state.matches).find(
      (m) => m.phase !== "finished" && m.players.includes(uid),
    );
  const busy = (uid) => !!active(uid) || !!C.active(state, uid) || !!W.active(state, uid);
  const current = (uid) =>
    active(uid) ||
    Object.values(state.matches)
      .filter(
        (m) =>
          m.phase === "finished" &&
          m.players.includes(uid) &&
          !m.dismissed.includes(uid),
      )
      .sort((a, b) => b.finishedAt - a.finishedAt)[0] ||
    null;
  const userPublic = (u) =>
    u
      ? {
          id: u.id,
          login: u.login,
          nickname: u.nickname,
          bestDuelStreak: u.bestDuelStreak,
          onlineWins: u.onlineWins || 0,
          duelStreak: state.solo[u.id]?.streak || 0,
        }
      : null;
  const leaderboard = () =>
    Object.values(state.users)
      .filter((u) => u.bestDuelStreak > 0)
      .sort(
        (a, b) =>
          b.bestDuelStreak - a.bestDuelStreak ||
          a.nickname.localeCompare(b.nickname),
      )
      .slice(0, 10)
      .map((u) => ({
        id: u.id,
        nickname: u.nickname,
        bestDuelStreak: u.bestDuelStreak,
      }));
  const profile = (uid) => {
    const u = state.users[uid];
    if (!u) return null;
    const mini = (id) =>
      state.users[id]
        ? {
            id,
            nickname: state.users[id].nickname,
            online: online(id),
            busy: busy(id) || !!ownerRoom(id),
            inRoom: !!ownerRoom(id),
          }
        : null;
    return {
      ...userPublic(u),
      friends: u.friends.map(mini).filter(Boolean),
      incomingRequests: u.incomingRequests.map(mini).filter(Boolean),
      outgoingRequests: u.outgoingRequests.map(mini).filter(Boolean),
    };
  };
  function send(s, msg) {
    if (s.readyState === WebSocket.OPEN) {
      if (s.bufferedAmount > 1024 * 1024) return s.terminate();
      s.send(JSON.stringify({ ...msg, serverNow: now() }));
    }
  }
  function roomView(room) {
    return {
      code: room.code,
      host: {
        nickname: state.users[room.ownerId]?.nickname || "Игрок",
        online: online(room.ownerId),
      },
      settings: room.settings,
      expires: room.expires,
    };
  }
  function ownerRoom(uid) {
    return (
      Object.values(state.rooms).find(
        (r) => r.ownerId === uid && r.expires > now(),
      ) || null
    );
  }
  function closeRooms(uid) {
    for (const [code, r] of Object.entries(state.rooms))
      if (r.ownerId === uid) delete state.rooms[code];
  }
  function snapshot(uid) {
    const m = current(uid);
    return {
      type: "state",
      courier: courierView(C.current(state, uid), uid),
      world: W.view(state, W.current(state, uid), uid, online),
      user: profile(uid),
      onlineUsers: Object.values(state.users)
        .filter((u) => online(u.id))
        .map((u) => ({
          id: u.id,
          nickname: u.nickname,
          busy: busy(u.id) || !!ownerRoom(u.id),
          inRoom: !!ownerRoom(u.id),
        })),
      leaderboard: leaderboard(),
      room: ownerRoom(uid) ? roomView(ownerRoom(uid)) : null,
      queued: queue.has(uid),
      queueUntil: queue.get(uid) || null,
      incomingInvites: [...invites.values()].filter((i) => i.to === uid),
      outgoingInvites: [...invites.values()].filter((i) => i.from === uid),
      match: m ? G.view(m, uid, state.users, config) : null,
    };
  }
  function broadcast() {
    for (const s of sockets) if (state.users[s.uid]) send(s, snapshot(s.uid));
  }
  function award() {
    for (const m of Object.values(state.matches)) {
      if (m.phase !== "finished") continue;
      Rooms.archiveMatch(state, m);
      if (!m.awarded) {
        m.awarded = true;
        if (m.winnerId && state.users[m.winnerId])
          state.users[m.winnerId].onlineWins =
            (state.users[m.winnerId].onlineWins || 0) + 1;
      }
    }
  }
  function tx(fn, { publish = true } = {}) {
    const task = chain.then(async () => {
      const before = structuredClone(state),
        q0 = new Map(queue),
        i0 = new Map(invites);
      try {
        const result = await fn();
        award();
        await store.save(state);
        healthy = true;
        if (publish) broadcast();
        return result;
      } catch (e) {
        state = before;
        queue.clear();
        for (const [k, v] of q0) queue.set(k, v);
        invites.clear();
        for (const [k, v] of i0) invites.set(k, v);
        if (!e.status) {
          healthy = false;
          console.error("Transaction failed:", e.message);
        }
        throw e;
      }
    });
    chain = task.catch(() => {});
    return task;
  }
  // Surviving matches are restored, with a fresh reconnect grace period after a restart.
  for (const m of Object.values(state.matches))
    if (m.phase !== "finished")
      for (const id of m.players) m.offline[id] = now() + config.reconnectMs;
  award();
  await store.save(state);
  function sessionFrom(req) {
    let token;
    try {
      token = cookie.parse(req.headers.cookie || "")[COOKIE];
    } catch {
      return null;
    }
    if (!token || token.length > 200) return null;
    const key = hash(token),
      session = state.sessions[key];
    return session && session.expires > now() && state.users[session.uid]
      ? { ...session, key }
      : null;
  }
  const configuredUrl =
    options.publicUrl ||
    process.env.PUBLIC_URL ||
    process.env.RENDER_EXTERNAL_URL;
  const originAllowed = (req) => {
    const origin = req.headers.origin;
    const expected = configuredUrl
      ? new URL(configuredUrl).origin
      : `${req.protocol || (req.headers["x-forwarded-proto"] === "https" && process.env.TRUST_PROXY === "1" ? "https" : "http")}://${req.headers.host}`;
    return !!origin && origin === expected;
  };
  const app = express();
  app.disable("x-powered-by");
  if (process.env.TRUST_PROXY === "1") app.set("trust proxy", 1);
  const isProd = process.env.NODE_ENV === "production";
  app.use(
    helmet({
      referrerPolicy: { policy: "strict-origin-when-cross-origin" },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: [
            "'self'",
            "data:",
            "blob:",
            "https://tile.openstreetmap.org",
            "https://panoramax.openstreetmap.fr",
          ],
          connectSrc: ["'self'", "https://tile.openstreetmap.org", "https://panoramax.openstreetmap.fr"],
          fontSrc: ["'self'"],
          frameAncestors: isProd ? ["'self'"] : ["*"],
          upgradeInsecureRequests: null,
        },
      },
      strictTransportSecurity: isProd ? undefined : false,
      frameguard: isProd ? undefined : false,
      crossOriginResourcePolicy: { policy: "same-origin" },
    }),
  );
  app.use('/providers.html', helmet.contentSecurityPolicy({directives:{
    defaultSrc:["'self'"],
    scriptSrc:["'self'", "'unsafe-eval'", 'blob:', 'https://api-maps.yandex.ru','https://*.maps.yandex.net','https://yastatic.net','https://maps.googleapis.com','https://maps.gstatic.com'],
    styleSrc:["'self'","'unsafe-inline'",'https://fonts.googleapis.com'],
    imgSrc:["'self'",'data:','blob:','https://*.yandex.ru','https://*.yandex.net','https://*.yandex.com','https://*.googleapis.com','https://*.gstatic.com','https://*.google.com','https://*.googleusercontent.com'],
    connectSrc:["'self'",'https://*.yandex.ru','https://*.yandex.net','https://*.yandex.com','https://*.googleapis.com','https://*.gstatic.com','https://*.google.com','https://*.googleusercontent.com'],
    fontSrc:["'self'",'data:','https://fonts.gstatic.com'],workerSrc:["'self'",'blob:'],frameSrc:['https://*.google.com'],frameAncestors:isProd?["'self'"]:['*'],upgradeInsecureRequests:null
  }}));
  app.use(
    "/api",
    rateLimit({
      windowMs: 60000,
      limit: 240,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      message: { error: "Слишком много запросов. Подождите минуту." },
    }),
  );
  app.use(express.json({ limit: "8kb" }));
  app.use((req, res, next) => {
    if (req.path.startsWith("/api")) res.set("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && !originAllowed(req))
      return res.status(403).json({
        error:
          "Запрос разрешён только с адреса этого сайта. Обновите страницу.",
      });
    req.auth = sessionFrom(req);
    next();
  });
  function requireUser(req, res, next) {
    if (!req.auth) return res.status(401).json({ error: "Войдите в аккаунт." });
    next();
  }
  function credentials(body) {
    const login = String(body.login || "")
        .trim()
        .toLowerCase(),
      password = body.password;
    if (!/^[a-z0-9_.-]{3,32}$/.test(login))
      G.fail(
        "Логин: 3–32 латинские буквы, цифры, точка, дефис или подчёркивание.",
      );
    if (
      typeof password !== "string" ||
      password.length < 10 ||
      Buffer.byteLength(password) > 256
    )
      G.fail("Пароль: от 10 символов, не более 256 байт.");
    return { login, password };
  }
  function nickname(n) {
    const value = String(n || "").trim();
    if (!/^[\p{L}\p{N}_-]{3,20}$/u.test(value))
      G.fail("Ник: 3–20 букв, цифр, дефисов или подчёркиваний.");
    if (/admin|moderator|админ|модератор/i.test(value))
      G.fail("Выберите ник без служебного названия.");
    return value;
  }
  function unique(login, nick, except) {
    if (
      Object.values(state.users).some(
        (u) =>
          u.id !== except &&
          (u.login === login ||
            u.nickname.toLocaleLowerCase() === nick.toLocaleLowerCase()),
      )
    )
      G.fail("Этот логин или ник уже занят.", 409);
  }
  function issueSession(uid, req, res) {
    const token = randomBytes(32).toString("base64url"),
      key = hash(token);
    // Bound the number of sessions per user.
    const old = Object.entries(state.sessions)
      .filter(([, s]) => s.uid === uid)
      .sort((a, b) => a[1].expires - b[1].expires);
    while (old.length >= 10) {
      delete state.sessions[old.shift()[0]];
    }
    state.sessions[key] = { uid, expires: now() + SESSION_MS };
    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.COOKIE_SECURE === "true" || req.secure,
      maxAge: SESSION_MS,
      path: "/",
    });
    return key;
  }
  const authLimit = rateLimit({
    windowMs: 15 * 60000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      error: "Слишком много попыток входа. Повторите через 15 минут.",
    },
  });
  app.get(["/healthz", "/readyz", "/livez"], (req, res) =>
    res.status(healthy && !shuttingDown ? 200 : 503).json({
      ok: healthy && !shuttingDown,
      version: "3.5.0",
      storage: store.kind,
    }),
  );
  app.get("/api/config", (req, res) =>
    res.json({
      version: "3.5.0",
      roundSec: config.roundMs / 1000,
      targetScore: config.targetScore,
      maxRounds: config.maxRounds,
      reconnectSec: config.reconnectMs / 1000,
      dataset: {
        version: G.dataset.version,
        status: G.dataset.status,
        source: G.dataset.source,
        snapshotDate: G.dataset.snapshotDate,
        methodology: G.dataset.methodology || null,
        license: G.dataset.license || null,
      },
      cityCount: G.cities.length,
      roomOptions: {
        regions: Rooms.regions,
        ...Rooms.choices,
        expirySec: config.roomMs / 1000,
        historyLimit: 50,
      },
    }),
  );
  const couriersEnabled = process.env.COURIERS_ENABLED !== "false";
  app.get('/api/world/catalog', (req,res)=>res.json({countries:W.countries,modes:W.MODES,seaLinks:W.catalog.seaLinks,sources:W.catalog.sources}));
  app.get('/api/world/rooms', (req,res)=>res.json({rooms:Object.values(state.worldRooms).filter(r=>r.phase==='lobby'&&r.expiresAt>now()&&online(r.owner)).map(W.summary).slice(0,100)}));
  app.get('/api/world/history', requireUser, (req,res)=>res.json({rows:state.users[req.auth.uid]?.worldHistory||[]}));
  app.get('/api/providers', (req,res)=>res.json({yandex:{configured:!!process.env.YANDEX_MAPS_API_KEY,key:process.env.YANDEX_MAPS_API_KEY||'',status:'experimental-unverified'},google:{configured:!!process.env.GOOGLE_MAPS_API_KEY,key:process.env.GOOGLE_MAPS_API_KEY||'',status:'experimental-unverified'}}));
  app.get("/api/courier/catalog", (req, res) => res.json({
    enabled: couriersEnabled, experimental: true, version: C.catalog.version,
    provider: "Panoramax", captureDate: C.catalog.captureDate,
    levels: C.LEVELS, signals: C.SIGNALS, replies: C.REPLIES,
    routes: C.catalog.routes.map(C.publicRoute),
  }));
  app.get("/api/courier/rooms/:code", (req, res) => {
    const r = own(state.courierRooms, req.params.code);
    if (!r || r.phase === "finished" || C.expired(r, now()))
      C.fail("Комната закрыта или срок ссылки истёк.", 404);
    res.json({ room: C.preview(state, r, online) });
  });
  app.get("/api/courier/rooms/:code/map", requireUser, (req, res) => {
    res.json(C.map(C.get(state, req.params.code, req.auth.uid), req.auth.uid));
  });
  app.get("/api/courier/history", requireUser, async (req, res) => {
    await chain;
    res.json({rows: state.users[req.auth.uid]?.courierHistory || [], limit: 50});
  });
  app.get("/api/me", (req, res) =>
    res.json({ user: req.auth ? profile(req.auth.uid) : null }),
  );
  app.get("/api/leaderboard", (req, res) => res.json({ rows: leaderboard() }));
  app.get("/api/rooms/:code", (req, res) => {
    const room = own(state.rooms, req.params.code);
    if (!room || room.expires <= now())
      G.fail("Комната закрыта, уже занята или срок ссылки истёк.", 404);
    res.json({ room: roomView(room) });
  });
  app.get("/api/history", requireUser, async (req, res) => {
    await chain;
    const rows = state.users[req.auth.uid]?.matchHistory || [];
    res.json({ rows, limit: 50 });
  });
  app.post("/api/auth/register", authLimit, async (req, res) => {
    const { login, password } = credentials(req.body),
      nick = nickname(req.body.nickname);
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
    const result = await tx(() => {
      unique(login, nick);
      const id = randomUUID();
      state.users[id] = {
        id,
        login,
        nickname: nick,
        passwordHash,
        createdAt: now(),
        bestDuelStreak: 0,
        onlineWins: 0,
        friends: [],
        incomingRequests: [],
        outgoingRequests: [],
      };
      issueSession(id, req, res);
      return { user: profile(id) };
    });
    res.status(201).json(result);
  });
  // A fixed dummy hash makes the unknown-user path perform password verification too.
  const dummyHash = await argon2.hash(randomBytes(32), {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
  app.post("/api/auth/login", authLimit, async (req, res) => {
    const { login, password } = credentials(req.body);
    const u = Object.values(state.users).find((u) => u.login === login);
    const valid = await argon2.verify(u?.passwordHash || dummyHash, password);
    if (!u || !valid) G.fail("Неверный логин или пароль.", 401);
    const result = await tx(() => {
      issueSession(u.id, req, res);
      return { user: profile(u.id) };
    });
    res.json(result);
  });
  app.post("/api/auth/logout", requireUser, async (req, res) => {
    const key = req.auth.key;
    await tx(() => {
      delete state.sessions[key];
    });
    res.clearCookie(COOKIE, {
      path: "/",
      sameSite: "strict",
      secure: process.env.COOKIE_SECURE === "true" || req.secure,
      httpOnly: true,
    });
    for (const s of sockets)
      if (s.sessionKey === key) s.close(4001, "Signed out");
    res.json({ ok: true });
  });
  app.patch("/api/profile", requireUser, async (req, res) => {
    const nick = nickname(req.body.nickname),
      login = String(req.body.login || "")
        .trim()
        .toLowerCase();
    if (!/^[a-z0-9_.-]{3,32}$/.test(login)) G.fail("Некорректный логин.");
    await tx(async () => {
      const u = state.users[req.auth.uid];
      unique(login, nick, u.id);
      if (login !== u.login || req.body.newPassword) {
        if (
          typeof req.body.currentPassword !== "string" ||
          !(await argon2.verify(u.passwordHash, req.body.currentPassword))
        )
          G.fail("Для смены логина или пароля введите текущий пароль.", 403);
      }
      if (req.body.newPassword) {
        credentials({ login, password: req.body.newPassword });
        u.passwordHash = await argon2.hash(req.body.newPassword, {
          type: argon2.argon2id,
          memoryCost: 19456,
          timeCost: 2,
          parallelism: 1,
        });
        for (const [k, s] of Object.entries(state.sessions))
          if (s.uid === u.id && k !== req.auth.key) delete state.sessions[k];
      }
      u.nickname = nick;
      u.login = login;
    });
    for (const s of sockets)
      if (!state.sessions[s.sessionKey]) s.close(4001, "Session revoked");
    res.json({ user: profile(req.auth.uid) });
  });
  app.get("/api/users", requireUser, (req, res) => {
    const q = String(req.query.q || "")
      .trim()
      .toLocaleLowerCase()
      .slice(0, 32);
    res.json({
      users: Object.values(state.users)
        .filter(
          (u) =>
            u.id !== req.auth.uid &&
            (!q || u.nickname.toLocaleLowerCase().includes(q)),
        )
        .slice(0, 20)
        .map((u) => ({ id: u.id, nickname: u.nickname, online: online(u.id) })),
    });
  });
  app.post("/api/friends/request", requireUser, async (req, res) => {
    await tx(() => {
      const me = state.users[req.auth.uid],
        them = own(state.users, req.body.targetId);
      if (!them || them.id === me.id) G.fail("Выберите другого игрока.");
      if (me.friends.includes(them.id)) G.fail("Вы уже друзья.", 409);
      if (them.incomingRequests.includes(me.id)) return;
      if (me.incomingRequests.includes(them.id)) {
        me.incomingRequests = me.incomingRequests.filter(
          (id) => id !== them.id,
        );
        them.outgoingRequests = them.outgoingRequests.filter(
          (id) => id !== me.id,
        );
        me.friends.push(them.id);
        them.friends.push(me.id);
        return;
      }
      them.incomingRequests.push(me.id);
      me.outgoingRequests.push(them.id);
    });
    res.json({ user: profile(req.auth.uid) });
  });
  app.post("/api/friends/respond", requireUser, async (req, res) => {
    await tx(() => {
      const me = state.users[req.auth.uid],
        them = own(state.users, req.body.requesterId);
      if (!them || !me.incomingRequests.includes(them.id))
        G.fail("Заявка не найдена.", 404);
      if (typeof req.body.accept !== "boolean") G.fail("Некорректное решение.");
      me.incomingRequests = me.incomingRequests.filter((id) => id !== them.id);
      them.outgoingRequests = them.outgoingRequests.filter(
        (id) => id !== me.id,
      );
      if (req.body.accept) {
        if (!me.friends.includes(them.id)) me.friends.push(them.id);
        if (!them.friends.includes(me.id)) them.friends.push(me.id);
      }
    });
    res.json({ user: profile(req.auth.uid) });
  });
  app.delete("/api/friends/:id", requireUser, async (req, res) => {
    await tx(() => {
      const me = state.users[req.auth.uid],
        them = own(state.users, req.params.id);
      me.friends = me.friends.filter((id) => id !== req.params.id);
      if (them) them.friends = them.friends.filter((id) => id !== me.id);
    });
    res.json({ user: profile(req.auth.uid) });
  });
  app.post("/api/solo/new", requireUser, async (req, res) => {
    const q = await tx(
      () => {
        const uid = req.auth.uid,
          prev = state.solo[uid];
        if (prev && !prev.answered && prev.expires > now() && !req.body.skip)
          return G.soloView(prev);
        const next = G.soloQuestion(prev, now());
        state.solo[uid] = next;
        return G.soloView(next);
      },
      { publish: false },
    );
    res.json(q);
  });
  app.post("/api/solo/answer", requireUser, async (req, res) => {
    const result = await tx(() => {
      const uid = req.auth.uid,
        q = state.solo[uid];
      if (!q || q.id !== req.body.questionId || q.answered)
        G.fail("Это задание уже отвечено или устарело.", 409);
      if (now() > q.expires)
        G.fail("Задание устарело. Возьмите следующую пару.", 409);
      if (req.body.choice !== 0 && req.body.choice !== 1)
        G.fail("Выберите город.");
      const values = q.pair.map((id) => G.cityMap.get(id).stats[q.catKey]),
        winner = values[0] > values[1] ? 0 : 1;
      q.answered = true;
      q.correct = req.body.choice === winner;
      q.streak = q.correct ? q.streak + 1 : 0;
      q.result = { values, winner, correct: q.correct, streak: q.streak };
      state.users[uid].bestDuelStreak = Math.max(
        state.users[uid].bestDuelStreak,
        q.streak,
      );
      return q.result;
    });
    res.json(result);
  });
  app.use(
    express.static(path.join(__dirname, "public"), {
      dotfiles: "deny",
      index: "index.html",
      etag: true,
      maxAge: 0,
    }),
  );
  for (const route of ["/clash.html", "/manual.html", "/coop.html"])
    app.get(route, (req, res) =>
      res.redirect(
        "/#" +
          {
            "/clash.html": "solo",
            "/manual.html": "compare",
            "/coop.html": "online",
          }[route],
      ),
    );
  app.use((req, res) =>
    res.status(404).json({ error: "Страница не найдена." }),
  );
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || 500;
    if (status >= 500) console.error("HTTP error:", err.message);
    if (status >= 500) res.removeHeader("Set-Cookie");
    res.status(status).json({
      error:
        status >= 500
          ? "Сервер временно недоступен. Повторите запрос."
          : err.message,
    });
  });
  const server = options.httpServer || http.createServer(app);
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 16384,
    perMessageDeflate: false,
  });
  server.on("upgrade", (req, socket, head) => {
    if (shuttingDown || req.url !== "/ws" || !originAllowed(req)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const auth = sessionFrom(req);
    if (!auth) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    if ([...sockets].filter((s) => s.uid === auth.uid).length >= 8) {
      socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.uid = auth.uid;
      ws.sessionKey = auth.key;
      wss.emit("connection", ws, req);
    });
  });
  function removeInvites(uid) {
    for (const [id, i] of invites)
      if (i.from === uid || i.to === uid) invites.delete(id);
  }
  function matchPlayers(a, b, options = {}) {
    if (a === b || busy(a) || busy(b) || !online(a) || !online(b))
      G.fail("Игрок недоступен или уже в матче.", 409);
    queue.delete(a);
    queue.delete(b);
    closeRooms(a);
    closeRooms(b);
    removeInvites(a);
    removeInvites(b);
    for (const m of Object.values(state.matches))
      if (m.phase === "finished")
        for (const uid of [a, b])
          if (m.players.includes(uid) && !m.dismissed.includes(uid))
            m.dismissed.push(uid);
    const m = G.newMatch([a, b], now(), config, options);
    state.matches[m.id] = m;
    return m;
  }
  function findMatch(uid, msg) {
    const m = own(state.matches, msg.matchId);
    if (!m || !m.players.includes(uid))
      G.fail("Матч не найден или вы не его участник.", 403);
    return m;
  }
  function command(uid, msg) {
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string")
      G.fail("Некорректное сообщение.");
    if(msg.type.startsWith('world_')){
      if(msg.type==='world_create'){
        if(busy(uid)||ownerRoom(uid))W.fail('Сначала завершите текущую игру.');
        queue.delete(uid);removeInvites(uid);const r=W.create(state,uid,msg,now());return {ok:true,roomCode:r.code};
      }
      if(msg.type==='world_join'){
        if(busy(uid)||ownerRoom(uid))W.fail('Сначала завершите текущую игру.');const r=own(state.worldRooms,msg.code);if(!r)W.fail('Комната не найдена.',404);W.join(state,r,uid,now());queue.delete(uid);removeInvites(uid);return {ok:true,roomCode:r.code};
      }
      const r=W.get(state,msg.code,uid);
      if(msg.type==='world_ready')W.ready(r,uid,now());
      else if(msg.type==='world_start')W.start(state,r,uid,now(),online);
      else if(msg.type==='world_claim'){if(now()>=r.deadline)W.fail('Время вышло.');return W.claim(state,r,uid,msg,now());}
      else if(msg.type==='world_plan')W.plan(r,uid,msg.country,now());
      else if(msg.type==='world_chat')return Chat.add(r,uid,msg.text,now());
      else if(msg.type==='world_leave')W.leave(state,r,uid,now());
      else if(msg.type==='world_dismiss'){if(r.phase!=='finished')W.fail('Игра ещё продолжается.');if(!r.dismissed.includes(uid))r.dismissed.push(uid);}
      else W.fail('Неизвестная команда.',400);return {ok:true};
    }
    if (typeof msg.type === "string" && msg.type.startsWith("courier_")) {
      if (msg.type === "courier_create" || msg.type === "courier_practice") {
        if (!couriersEnabled) C.fail("Тестовый режим временно выключен.", 503);
        if (busy(uid) || ownerRoom(uid)) C.fail("Сначала завершите матч или закройте текущую комнату.");
        queue.delete(uid); removeInvites(uid);
        const r = msg.type === "courier_practice" ? C.practice(state, uid, msg, now()) : C.create(state, uid, msg, now());
        return {ok: true, roomCode: r.code};
      }
      if (msg.type === "courier_join") {
        if (!couriersEnabled) C.fail("Тестовый режим временно выключен.", 503);
        if (busy(uid) || ownerRoom(uid)) C.fail("Сначала завершите матч или закройте текущую комнату.");
        const r = own(state.courierRooms, msg.code);
        if (!r) C.fail("Комната не найдена.", 404);
        if (!online(r.ownerId)) C.fail("Создатель комнаты не в сети. Дождитесь его возвращения.");
        C.join(state, r, uid, now());
        queue.delete(uid); removeInvites(uid);
        return {ok: true, roomCode: r.code};
      }
      const r = C.get(state, msg.code, uid);
      if (msg.type === "courier_role") {C.role(r, uid, msg.role, now());if(r.botId)r.ready=[r.botId];}
      else if (msg.type === "courier_ready") {
        if (!isCourierLoaded(r, uid)) C.fail("Сначала дождитесь загрузки панорамы.");
        C.ready(r, uid, now(), id => id === r.botId || online(id));
      } else if (msg.type === "courier_move" || msg.type === "courier_confirm") {
        if (!r.players.filter(id=>r.roles[id]==='courier').every(id => isCourierLoaded(r, id))) C.fail("Дождитесь загрузки панорамы у Курьера.");
        if (msg.type === "courier_move") C.move(r, uid, msg, now(), id => id === r.botId || online(id));
        else C.confirm(state, r, uid, msg, now(), id => id === r.botId || online(id));
        C.hint(r, now());
      } else if(msg.type==='courier_chat'){const answer=Chat.add(r,uid,msg.text,now());C.hint(r,now());return answer;}
      else if(msg.type==='courier_bot'){if(!isCourierLoaded(r,uid))C.fail('Дождитесь загрузки сцены.');C.botAction(state,r,uid,msg.action,now(),online);}
      else if (msg.type === "courier_signal") C.signal(r, uid, msg.signal, now());
      else if (msg.type === "courier_leave") {
        C.end(state, r, "leave", now());
        if (!r.dismissed.includes(uid)) r.dismissed.push(uid);
        for (const id of r.players) courierLoaded.delete(loadedKey(r, id));
        courierCameras.delete(r.code);
      } else if (msg.type === "courier_dismiss") {
        if (r.phase !== "finished") C.fail("Сначала завершите экспедицию.");
        if (!r.dismissed.includes(uid)) r.dismissed.push(uid);
      } else C.fail("Неизвестная команда экспедиции.", 400);
      return {ok: true};
    }
    if (msg.type === "room_create") {
      if (busy(uid)) G.fail("Сначала завершите текущий матч.", 409);
      if (ownerRoom(uid))
        G.fail(
          "У вас уже есть комната. Закройте её перед созданием новой.",
          409,
        );
      if (Object.keys(state.rooms).length >= 1000)
        G.fail("Сейчас слишком много комнат. Повторите позже.", 429);
      const settings = Rooms.validateSettings(msg.settings);
      const code = randomBytes(12).toString("base64url");
      queue.delete(uid);
      removeInvites(uid);
      closeRooms(uid);
      for (const m of Object.values(state.matches))
        if (
          m.phase === "finished" &&
          m.players.includes(uid) &&
          !m.dismissed.includes(uid)
        )
          m.dismissed.push(uid);
      state.rooms[code] = {
        code,
        ownerId: uid,
        settings,
        createdAt: now(),
        expires: now() + config.roomMs,
      };
      return { ok: true, roomCode: code };
    } else if (msg.type === "room_cancel") {
      const r = own(state.rooms, msg.code);
      if (!r || r.ownerId !== uid) G.fail("Вы не владелец этой комнаты.", 403);
      delete state.rooms[r.code];
    } else if (msg.type === "room_join") {
      const r = own(state.rooms, msg.code);
      if (!r || r.expires <= now())
        G.fail("Комната закрыта, уже занята или срок ссылки истёк.", 404);
      if (r.ownerId === uid)
        G.fail("Это ваша комната. Отправьте ссылку другу.", 409);
      if (busy(uid)) G.fail("Вы уже участвуете в матче.", 409);
      if (!online(r.ownerId))
        G.fail("Создатель комнаты не в сети. Дождитесь его возвращения.", 409);
      const m = matchPlayers(r.ownerId, uid, {
        settings: r.settings,
        source: "room",
      });
      return { ok: true, matchId: m.id };
    } else if (msg.type === "queue_join") {
      if (busy(uid)) G.fail("Вы уже в матче.", 409);
      removeInvites(uid);
      closeRooms(uid);
      queue.set(uid, now() + config.queueMs);
      const opponent = [...queue.entries()].find(
        ([id, until]) =>
          id !== uid && until > now() && online(id) && !busy(id),
      )?.[0];
      if (opponent) matchPlayers(opponent, uid);
    } else if (msg.type === "queue_cancel") {
      queue.delete(uid);
    } else if (msg.type === "invite_send") {
      const to = msg.targetId;
      if (to === uid || !own(state.users, to))
        G.fail("Выберите другого игрока.");
      if (!online(to) || busy(to) || ownerRoom(to) || busy(uid))
        G.fail("Игрок не в сети или уже занят.", 409);
      if ([...invites.values()].some((i) => i.from === uid && i.to === to))
        G.fail("Приглашение уже отправлено.", 409);
      if ([...invites.values()].filter((i) => i.from === uid).length >= 3)
        G.fail("Дождитесь ответа на предыдущие приглашения.", 429);
      queue.delete(uid);
      closeRooms(uid);
      const id = randomUUID();
      invites.set(id, {
        id,
        from: uid,
        to,
        fromNick: state.users[uid].nickname,
        toNick: state.users[to].nickname,
        expires: now() + config.inviteMs,
      });
    } else if (msg.type === "invite_cancel") {
      const i = invites.get(msg.inviteId);
      if (!i || i.from !== uid) G.fail("Приглашение не найдено.", 404);
      invites.delete(i.id);
    } else if (msg.type === "invite_respond") {
      const i = invites.get(msg.inviteId);
      if (!i || i.to !== uid || i.expires < now())
        G.fail("Приглашение истекло или отменено.", 409);
      if (typeof msg.accept !== "boolean") G.fail("Некорректное решение.");
      invites.delete(i.id);
      if (msg.accept) matchPlayers(i.from, uid);
    } else if (msg.type === "answer") {
      const m = findMatch(uid, msg);
      G.answer(m, uid, msg.value, msg.round, now(), config);
    } else if (msg.type === "ready") {
      const m = findMatch(uid, msg);
      if (m.phase !== "result" || m.round !== msg.round)
        G.fail("Дождитесь результата текущего раунда.", 409);
      if (!m.ready.includes(uid)) m.ready.push(uid);
      if (
        m.players.every((id) => m.ready.includes(id)) &&
        m.players.every(online)
      )
        G.startRound(m, now(), config);
    } else if (msg.type === "leave") {
      const m = findMatch(uid, msg);
      if (m.phase !== "finished") {
        const other = m.players.find((id) => id !== uid);
        G.finishMatch(m, other, "leave", now());
      }
      m.dismissed.push(uid);
    } else if (msg.type === "dismiss") {
      const m = findMatch(uid, msg);
      if (m.phase !== "finished") G.fail("Сначала завершите матч.", 409);
      if (!m.dismissed.includes(uid)) m.dismissed.push(uid);
    } else G.fail("Неизвестная команда.");
    return { ok: true };
  }
  wss.on("connection", (ws) => {
    ws.alive = true;
    ws.messageTimes = [];
    sockets.add(ws);
    ws.on("pong", () => (ws.alive = true));
    ws.on("error", (e) => console.warn("WebSocket:", e.message));
    tx(() => {
      const m = active(ws.uid);
      if (m) {
        delete m.offline[ws.uid];
        if (
          m.phase === "result" &&
          m.players.every((id) => m.ready.includes(id)) &&
          m.players.every(online)
        )
          G.startRound(m, now(), config);
      }
    }).catch(() =>
      send(ws, {
        type: "error",
        error: "Не удалось восстановить состояние. Переподключитесь.",
      }),
    );
    ws.on("message", async (data) => {
      if (shuttingDown) return;
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return send(ws, { type: "error", error: "Некорректный JSON." });
      }
      const reqId =
        typeof msg?.requestId === "string" && msg.requestId.length <= 80
          ? msg.requestId
          : null;
      try {
        if (
          !state.sessions[ws.sessionKey] ||
          state.sessions[ws.sessionKey].expires <= now()
        ) {
          ws.close(4001, "Session expired");
          return;
        }
        ws.messageTimes = ws.messageTimes.filter((t) => t > now() - 10000);
        if (ws.messageTimes.length >= 60)
          G.fail("Слишком много действий. Подождите.", 429);
        ws.messageTimes.push(now());
        if (msg?.type === "sync") {
          await chain;
          send(ws, snapshot(ws.uid));
          send(ws, { type: "ack", requestId: reqId, ok: true });
          return;
        }
        if(msg?.type==='courier_voice'){
          await chain;const r=C.get(state,msg.code,ws.uid);
          if(r.botId||r.players.length!==2||r.phase==='finished')C.fail('Голос доступен только в комнате двух людей.',403);
          if(!['ready','stop','offer','answer','ice'].includes(msg.kind))C.fail('Некорректный сигнал.',400);
          if(['offer','answer'].includes(msg.kind)&&(typeof msg.data!=='string'||msg.data.length>12000))C.fail('Некорректный SDP.',400);
          if(msg.kind==='ice'&&(typeof msg.data!=='object'||!msg.data||JSON.stringify(msg.data).length>2000))C.fail('Некорректный ICE.',400);
          ws.voiceCode??=null;
          if(msg.kind==='ready')ws.voiceCode=r.code;
          else if(msg.kind==='stop')ws.voiceCode=null;
          else if(ws.voiceCode!==r.code)C.fail('Сначала включите микрофон.',403);
          for(const peer of sockets)if(peer.uid!==ws.uid&&r.players.includes(peer.uid)){
            if(['ready','stop'].includes(msg.kind)||peer.voiceCode===r.code)send(peer,{type:'courier_voice',code:r.code,from:ws.uid,kind:msg.kind,data:msg.data});
            if(msg.kind==='ready'&&peer.voiceCode===r.code)send(ws,{type:'courier_voice',code:r.code,from:peer.uid,kind:'ready'});
          }
          send(ws,{type:'ack',requestId:reqId,ok:true});return;
        }
        if (msg?.type === "courier_loaded" || msg?.type === "courier_unloaded" || msg?.type === "courier_camera") {
          await chain;
          const r = C.get(state, msg.code, ws.uid);
          C.expect(r, msg);
          if (!r.roles[ws.uid] || r.phase === "finished") C.fail("Просмотр сейчас недоступен.");
          if (msg.type === "courier_loaded" || msg.type === "courier_unloaded") {
            if (msg.type === "courier_loaded") courierLoaded.set(loadedKey(r, ws.uid), r.revision);
            else courierLoaded.delete(loadedKey(r, ws.uid));
            for (const peer of sockets) if (r.players.includes(peer.uid))
              send(peer, {type: "courier_state", courier: courierView(r, peer.uid)});
          } else {
            if (r.roles[ws.uid] !== "courier" || r.phase !== "playing") C.fail("Видом управляет только Курьер.", 403);
            if (!isCourierLoaded(r, ws.uid)) C.fail("Дождитесь загрузки панорамы.");
            if (ws.lastCameraAt && now() - ws.lastCameraAt < 300) C.fail("Слишком частая синхронизация камеры.", 429);
            const camera = C.camera(msg.camera);
            if (!camera) C.fail("Некорректное направление камеры.", 400);
            ws.lastCameraAt = now();
            const frame = {...camera, revision:r.revision, sceneId:r.nodeId};
            courierCameras.set(r.code, frame);
            for (const peer of sockets) if (r.players.includes(peer.uid) && peer.uid !== ws.uid)
              send(peer, {type:"courier_camera", code:r.code, ...frame});
          }
          send(ws, {type:"ack", requestId:reqId, ok:true});
          return;
        }
        const answer = await tx(() => command(ws.uid, msg));
        send(ws, { type: "ack", requestId: reqId, ...answer });
      } catch (e) {
        send(ws, {
          type: "ack",
          requestId: reqId,
          ok: false,
          error: e.status
            ? e.message
            : "Сервер временно недоступен. Повторите действие.",
        });
      }
    });
    ws.on("close", () => {
      sockets.delete(ws);
      if (shuttingDown) return;
      tx(() => {
        if (!online(ws.uid)) {
          queue.delete(ws.uid);
          removeInvites(ws.uid);
          const cr = C.current(state, ws.uid);
          if(cr)for(const peer of sockets)if(peer.uid!==ws.uid&&cr.players.includes(peer.uid))send(peer,{type:"courier_voice",code:cr.code,from:ws.uid,kind:"stop"});
          if (cr) courierLoaded.delete(loadedKey(cr, ws.uid));
          const m = active(ws.uid);
          if (m) m.offline[ws.uid] = now() + config.reconnectMs;
        }
      }).catch(() => {});
    });
  });
  async function tick() {
    const t = now();
    let needed =
      t - lastGC > 3600000 ||
      Object.values(state.rooms).some((r) => r.expires <= t) ||
      Object.values(state.courierRooms).some(r => C.expired(r, t)) ||
      Object.values(state.worldRooms).some(r => W.needsTick(r,t));
    if (
      [...queue.values()].some((x) => x <= t) ||
      [...invites.values()].some((i) => i.expires <= t)
    )
      needed = true;
    if (
      Object.values(state.matches).some(
        (m) =>
          m.phase !== "finished" &&
          ((m.phase === "round" && m.deadline <= t) ||
            (m.phase === "result" && m.resultAt + config.resultIdleMs <= t) ||
            Object.values(m.offline).some((x) => x <= t)),
      )
    )
      needed = true;
    if (!needed) return;
    await tx(() => {
      C.tick(state, t);
      W.tick(state,t,online);
      for (const code of courierCameras.keys()) if (!state.courierRooms[code] || state.courierRooms[code].phase === "finished") courierCameras.delete(code);
      for (const key of courierLoaded.keys()) if (!state.courierRooms[key.split(":")[0]]) courierLoaded.delete(key);
      for (const [code, r] of Object.entries(state.rooms))
        if (r.expires <= t) delete state.rooms[code];
      for (const [id, until] of queue) if (until <= t) queue.delete(id);
      for (const [id, i] of invites) if (i.expires <= t) invites.delete(id);
      for (const m of Object.values(state.matches)) {
        if (m.phase === "finished") continue;
        const expired = m.players.filter(
          (id) => m.offline[id] && m.offline[id] <= t && !online(id),
        );
        if (expired.length) {
          const connected = m.players.filter(online);
          G.finishMatch(
            m,
            connected.length === 1 ? connected[0] : null,
            "disconnect",
            t,
          );
          continue;
        }
        if (m.phase === "round" && m.deadline <= t) G.finishRound(m, t, config);
        if (m.phase === "result" && m.resultAt + config.resultIdleMs <= t) {
          const readyOnline = m.ready.filter(online);
          G.finishMatch(
            m,
            readyOnline.length === 1 ? readyOnline[0] : null,
            "idle",
            t,
          );
        }
      }
      if (t - lastGC > 3600000) {
        for (const [k, s] of Object.entries(state.sessions))
          if (s.expires < t) delete state.sessions[k];
        for (const [id, m] of Object.entries(state.matches))
          if (m.finishedAt && m.finishedAt < t - 86400000)
            delete state.matches[id];
        for (const [id, q] of Object.entries(state.solo))
          if (q.expires < t - 86400000) delete state.solo[id];
        lastGC = t;
      }
    });
  }
  const ticker = setInterval(() => tick().catch(() => {}), 250);
  ticker.unref();
  const heartbeat = setInterval(() => {
    for (const s of sockets) {
      if (
        !state.sessions[s.sessionKey] ||
        state.sessions[s.sessionKey].expires <= now()
      ) {
        s.close(4001, "Session expired");
        continue;
      }
      if (!s.alive) {
        s.terminate();
        continue;
      }
      s.alive = false;
      s.ping();
    }
  }, 20000);
  heartbeat.unref();
  async function listen(
    port = Number(process.env.PORT) || 3000,
    host = "0.0.0.0",
  ) {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, resolve);
    });
    return server.address();
  }
  async function close() {
    shuttingDown = true;
    clearInterval(ticker);
    clearInterval(heartbeat);
    for (const s of sockets) s.terminate();
    await new Promise((resolve) => server.close(resolve));
    await chain;
    await store.close();
  }
  return { app, server, listen, close, config, storage: store.kind };
}
if (require.main === module) {
  let service, closing = false;
  async function shutdown() {
    if (closing) return;
    closing = true;
    const timeout = setTimeout(() => process.exit(1), 15000);
    timeout.unref();
    try { if (service) await service.close(); process.exit(0); }
    catch { console.error("Shutdown failed."); process.exit(1); }
  }
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, shutdown);
  (async () => {
    if (process.env.RENDER_PG_HANDOFF === "true" || (process.env.RENDER === "true" && process.env.DATABASE_URL && process.env.RENDER_PG_HANDOFF !== "false")) {
      if (!process.env.DATABASE_URL) throw new Error("RENDER_PG_HANDOFF requires PostgreSQL DATABASE_URL.");
      const { startHandoff } = require("./lib/render-handoff");
      service = await startHandoff({ createApplication });
      if (closing) { await service.close(); return; }
      await service.ready;
    } else {
      service = await createApplication();
      if (closing) { await service.close(); return; }
      const addr = await service.listen();
      console.log(`Сравни города v3.5.0: port ${addr.port}, storage ${service.storage}`);
    }
  })().catch(async (e) => {
    if (closing) return;
    // Do not log credentials or a connection URL from upstream driver errors.
    const code = typeof e.code === "string" && /^[A-Z0-9_]+$/.test(e.code) ? e.code : "STARTUP_ERROR";
    console.error(code === "SG_STORE_BUSY" ? "Startup failed: Another game server owns this database. Run ONE instance." : `Startup failed (${code}). Check database connectivity and deployment configuration.`);
    if (service) await service.close().catch(() => {});
    process.exit(1);
  });
}
module.exports = { createApplication };
