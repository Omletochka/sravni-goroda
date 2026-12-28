"use strict";
const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const S = {
  user: null,
  config: null,
  dataset: null,
  categories: [],
  cities: [],
  leaderboard: [],
  online: [],
  match: null,
  queued: false,
  incoming: [],
  outgoing: [],
  net: "loading",
  ws: null,
  offset: 0,
  solo: null,
  bot: null,
  route: "home",
  compare: null,
  compareTab: "cards",
  region: "",
  category: "",
  draft: {},
  pending: new Map(),
  searchGeneration: 0,
  uxRestore: true,
};
let retryTimer,
  toastTimer,
  mapInstance,
  lastFocus,
  authTab = "login",
  accountTab = "profile",
  reconnectAttempt = 0;
const serverNow = () => Date.now() + S.offset;
const valueKnown = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const fmt = (v, cat) =>
  v === null || v === undefined
    ? "Нет данных"
    : Number(v).toLocaleString("ru-RU", {
        maximumFractionDigits: cat?.decimals || 0,
      });
const metric = (v, cat) =>
  `${fmt(v, cat)}${valueKnown(v) ? " " + cat.unit : ""}`;
const label = (c) => `${c.city}, ${c.country}`;
function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 4500);
}
async function api(url, method = "GET", body) {
  let r;
  try {
    r = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new Error(
      "Нет ответа сервера. Проверьте соединение и повторите действие.",
    );
  }
  let data;
  try {
    data = await r.json();
  } catch {
    throw new Error(
      "Сервер запускается или временно недоступен. Повторите через минуту.",
    );
  }
  if (!r.ok) {
    if (r.status === 401 && S.user) {
      S.user = null;
      S.match = null;
      disconnect();
      header();
    }
    throw new Error(data.error || "Не удалось выполнить запрос.");
  }
  return data;
}
function header() {
  const btn = $("accountBtn");
  btn.textContent = S.user ? S.user.nickname : "Войти ↗";
  btn.setAttribute(
    "aria-label",
    S.user
      ? "Открыть профиль " + S.user.nickname
      : "Войти или зарегистрироваться",
  );
  const conn = $("connection");
  conn.className =
    "connection " +
    (!S.user
      ? ""
      : S.net === "connected"
        ? "ok"
        : S.net === "offline"
          ? "bad"
          : "");
  conn.textContent = !S.user
    ? "Гостевой режим"
    : S.net === "connected"
      ? "В сети"
      : S.net === "connecting"
        ? "Соединяем…"
        : "Восстановление связи";
  document.querySelectorAll("[data-nav]").forEach((el) => {
    el.classList.toggle("active", el.dataset.nav === S.route);
    if (el.dataset.nav === S.route) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  });
  $("globalInvite").innerHTML =
    S.route !== "online" && S.match && S.match.phase !== "finished"
      ? `<div class="invite-card"><b>Ваш матч продолжается.</b> <button class="btn small" data-action="go-online">Вернуться к заданию →</button></div>`
      : S.route !== "online" && S.incoming.length
        ? `<div class="invite-card"><b>${esc(S.incoming[0].fromNick)}</b> приглашает вас в матч. <button class="btn small" data-action="go-online">Открыть приглашение →</button></div>`
        : "";
}
function disconnect() {
  clearTimeout(retryTimer);
  if (S.ws) {
    const ws = S.ws;
    S.ws = null;
    ws.close();
  }
  for (const p of S.pending.values())
    p.reject(
      new Error(
        "Связь прервана. После восстановления проверьте состояние действия.",
      ),
    );
  S.pending.clear();
  S.net = "offline";
}
function connect() {
  clearTimeout(retryTimer);
  if (
    !S.user ||
    S.ws?.readyState === WebSocket.OPEN ||
    S.ws?.readyState === WebSocket.CONNECTING
  )
    return;
  S.uxRestore = true;
  S.net = "connecting";
  header();
  const ws = new WebSocket(
    `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`,
  );
  S.ws = ws;
  ws.onopen = () => {
    if (S.ws !== ws) return;
    S.net = "connected";
    reconnectAttempt = 0;
    header();
    send("sync").catch(() => {});
  };
  ws.onmessage = (e) => {
    if (S.ws !== ws) return;
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    if (Number.isFinite(m.serverNow)) S.offset = m.serverNow - Date.now();
    if (m.type === "ack") {
      const p = S.pending.get(m.requestId);
      if (p) {
        clearTimeout(p.timer);
        if (p.type === "sync" && m.serverNow)
          S.offset = m.serverNow - (p.sent + Date.now()) / 2;
        S.pending.delete(m.requestId);
        m.ok
          ? p.resolve(m)
          : p.reject(new Error(m.error || "Не удалось выполнить действие."));
      }
      return;
    }
    if (m.type === "error") {
      toast(m.error);
      return;
    }
    if (m.type === "state") {
      const oldRound = S.match ? S.match.id + ":" + S.match.round : null,
        oldQueue = S.queued;
      const oldFriends = JSON.stringify([
        S.user?.friends,
        S.user?.incomingRequests,
        S.user?.outgoingRequests,
      ]);
      S.user = m.user;
      S.online = m.onlineUsers;
      S.leaderboard = m.leaderboard;
      S.match = m.match;
      S.queued = m.queued;
      S.queueUntil = m.queueUntil;
      S.incoming = m.incomingInvites;
      S.outgoing = m.outgoingInvites;
      UX.sync(S.match, S.user.id, S.uxRestore);
      UX.invites(S.incoming, S.uxRestore);
      S.uxRestore = false;
      if (S.match && S.bot) {
        S.bot = null;
        toast("Начался онлайн-матч. Тренировка остановлена.");
      }
      const newRound = S.match ? S.match.id + ":" + S.match.round : null;
      if (newRound && newRound !== oldRound) S.draft = {};
      header();
      if (S.route === "online" && onlineSignature() !== S.lastOnlineSignature)
        render();
      if (S.route === "home") renderLeaderboard();
      if (
        $("modal").open &&
        $("friendSearch") &&
        oldFriends !==
          JSON.stringify([
            S.user?.friends,
            S.user?.incomingRequests,
            S.user?.outgoingRequests,
          ])
      ) {
        const text = $("friendSearch").value;
        friends();
        $("friendSearch").value = text;
        if (text) searchFriends();
      }
      if (oldQueue && !S.queued && !S.match)
        toast("Поиск завершён. Можно повторить или пригласить друга.");
    }
  };
  ws.onclose = async (e) => {
    if (S.ws !== ws) return;
    S.ws = null;
    S.net = "offline";
    for (const p of S.pending.values()) {
      clearTimeout(p.timer);
      p.reject(
        new Error("Связь прервана. Проверьте состояние после переподключения."),
      );
    }
    S.pending.clear();
    header();
    if (S.route === "online") render();
    if (e.code === 4001) {
      try {
        S.user = (await api("/api/me")).user;
      } catch {}
      if (!S.user) {
        S.match = null;
        S.incoming = [];
        S.outgoing = [];
        S.queued = false;
        header();
        render();
        toast("Сессия завершена. Войдите снова.");
        return;
      }
    }
    if (S.user)
      retryTimer = setTimeout(
        connect,
        Math.min(10000, 700 * 2 ** reconnectAttempt++) + Math.random() * 400,
      );
  };
  ws.onerror = () => {};
}
function send(type, data = {}) {
  return new Promise((resolve, reject) => {
    if (!S.ws || S.ws.readyState !== WebSocket.OPEN)
      return reject(
        new Error(
          "Нет соединения с игровым сервером. Дождитесь восстановления.",
        ),
      );
    const requestId = crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`;
    const timer = setTimeout(() => {
      S.pending.delete(requestId);
      reject(
        new Error(
          "Подтверждение задерживается. Обновите состояние, прежде чем повторять действие.",
        ),
      );
      sendSync();
    }, 12000);
    S.pending.set(requestId, {
      resolve,
      reject,
      timer,
      type,
      sent: Date.now(),
    });
    S.ws.send(JSON.stringify({ type, requestId, ...data }));
  });
}
function sendSync() {
  if (S.ws?.readyState === 1) send("sync").catch(() => {});
}
function pageHead(title, sub, tag = "") {
  return `<a class="breadcrumb" href="#home">← Все режимы</a><div class="page-heading"><div><h1>${title}</h1><p>${sub}</p></div>${tag ? `<span class="tag">${tag}</span>` : ""}</div>`;
}
function dataNotice() {
  const verified = S.config.dataset.status === "verified";
  return `<div class="data-note">${UX.icon(verified ? "check" : "compass")}<span>${verified ? "Данные: " + esc(S.config.dataset.source) : "Учебные данные · Не официальный справочник"}</span><button class="link-btn" data-action="about">Об источнике ${UX.icon("arrow")}</button></div>`;
}

function onlineSignature() {
  return JSON.stringify([
    S.net,
    S.match,
    S.bot,
    S.online,
    S.queued,
    S.incoming,
    S.outgoing,
    S.user,
  ]);
}
function render() {
  if (!S.config) return;
  const active = document.activeElement?.closest("main")
    ? document.activeElement
    : null;
  const focusId = active?.id;
  let selection;
  try {
    selection = [active?.selectionStart, active?.selectionEnd];
  } catch {}
  if (mapInstance) {
    mapInstance.remove();
    mapInstance = null;
  }
  const previousRoute = S.route;
  const route = location.hash.slice(1).split("?")[0] || "home";
  document.body.dataset.route = route;
  S.route = ["home", "compare", "solo", "online"].includes(route)
    ? route
    : "home";
  $("main").innerHTML =
    S.route === "home"
      ? home()
      : S.route === "compare"
        ? compare()
        : S.route === "solo"
          ? solo()
          : online();
  $("main").classList.toggle(
    "route-enter",
    previousRoute !== S.route && !UX.reduced(),
  );
  if (S.route === "online") S.lastOnlineSignature = onlineSignature();
  header();
  if (S.route === "home") renderLeaderboard();
  if (S.route === "compare" && S.compareTab === "map" && S.compare)
    setTimeout(renderMap, 0);
  if (focusId && $(focusId)) {
    try {
      $(focusId).focus({ preventScroll: true });
      if (selection?.[0] != null) $(focusId).setSelectionRange(...selection);
    } catch {}
  }
  UX.decorate(S.bot || S.match, S.bot ? "me" : S.user?.id);
  tick();
}
function home() {
  const samples = [
    ["Москва", "Токио"],
    ["Париж", "Рим"],
    ["Лондон", "Берлин"],
  ]
    .map((pair) => pair.map((name) => S.cities.find((c) => c.city === name)))
    .filter((pair) => pair.every(Boolean));
  return `<section class="hero"><div class="hero-copy"><div class="eyebrow"><span class="live-dot"></span> Весь мир — повод для любопытства</div><h1>Города разные.<br>А что <span class="hero-accent">между ними?</span></h1><p>Сравнивай неожиданное. Доверяй интуиции.<br class="desktop-break"> Узнавай мир — сам или вместе с друзьями.</p><div class="hero-actions"><a class="btn" href="#compare">Сравнить города ${UX.icon("arrow")}</a><a class="btn secondary" href="#online">${UX.icon("users")} Играть с другом</a></div><div class="hero-stat"><span><b>${S.cities.length}</b> городов</span><span><b>${S.categories.length}</b> показателей</span><span><b>1×1</b> онлайн</span></div></div><div class="atlas-art" aria-hidden="true"><div class="atlas-caption">ТВОЙ МАЛЕНЬКИЙ БОЛЬШОЙ МИР</div><img src="/atlas.svg" width="640" height="600" alt=""><div class="atlas-card atlas-card-a"><span class="city-dot"></span><div>Москва<small>55.75° N · 37.62° E</small></div><span class="atlas-card-mark">A</span></div><div class="atlas-card atlas-card-b"><span class="city-dot second"></span><div>Токио<small>35.68° N · 139.69° E</small></div><span class="atlas-card-mark">B</span></div><div class="atlas-stamp">${UX.icon("compass")} За горизонтом привычного</div></div></section><section class="modes" aria-label="Режимы игры"><a class="mode-card" href="#compare"><div class="mode-top"><span class="mode-icon">${UX.icon("globe")}</span><span class="mode-number">01 / ИССЛЕДУЙ</span></div><h2>Два города. <br>Разные истории.</h2><p>Музеи, парки, велодорожки. Смотри на знакомые места с новой стороны.</p><span class="mode-bottom">Сравнить города ${UX.icon("arrow")}</span></a><a class="mode-card" href="#solo"><div class="mode-top"><span class="mode-icon">${UX.icon("compass")}</span><span class="mode-number">02 / УГАДЫВАЙ</span></div><h2>А интуиция <br>не подведёт?</h2><p>Два города, один показатель. Выбери, где больше, и собери свою серию.</p><span class="mode-bottom">Где больше? ${UX.icon("arrow")}</span></a><a class="mode-card mode-online" href="#online"><div class="mode-top"><span class="mode-icon">${UX.icon("users")}</span><span class="mode-number">03 / СОРЕВНУЙСЯ</span></div><h2>Друг против друга. <br>На одной волне.</h2><p>Общее задание, ${S.config.roundSec} секунд. Кто окажется ближе к ответу?</p><span class="mode-bottom">Встретиться в игре ${UX.icon("arrow")}</span></a></section><section class="discovery-strip"><div><span class="eyebrow">Не знаешь, с чего начать?</span><h2>Мир любит неожиданные пары.</h2></div><div class="sample-pairs">${samples.map(([a, b]) => `<a href="#compare?${new URLSearchParams({ a: a.id, b: b.id })}">${esc(a.city)} <span>×</span> ${esc(b.city)} ${UX.icon("arrow")}</a>`).join("")}</div></section><section class="panel leaderboard-panel"><div class="section-title"><div><span class="eyebrow">Ещё один повод попробовать</span><h2>Любопытство бьёт рекорды.</h2></div><a class="link-btn" href="#solo">Начать свою серию ${UX.icon("arrow")}</a></div><div id="leaderboard"></div></section>${dataNotice()}`;
}

function renderLeaderboard() {
  const el = $("leaderboard");
  if (!el) return;
  el.innerHTML = S.leaderboard.length
    ? `<table class="leaderboard"><thead><tr><th scope="col">Место</th><th scope="col">Игрок</th><th scope="col">Серия</th></tr></thead><tbody>${S.leaderboard.map((u, i) => `<tr><td>${i + 1}</td><td>${esc(u.nickname)}</td><td>🔥 ${u.bestDuelStreak}</td></tr>`).join("")}</tbody></table>`
    : `<div class="empty">Первый рекорд ещё впереди.<br>Войдите и соберите серию в режиме «Где больше?».</div>`;
}
function lookup(text) {
  return S.cities.find(
    (c) =>
      label(c).toLocaleLowerCase() === text.trim().toLocaleLowerCase() ||
      c.id === text,
  );
}
function compare() {
  if (!S.compare) {
    const params = new URLSearchParams(location.hash.split("?")[1] || "");
    const a =
        S.cities.find((c) => c.id === params.get("a")) ||
        S.cities.find((c) => c.city === "Москва") ||
        S.cities[0],
      b =
        S.cities.find((c) => c.id === params.get("b")) ||
        S.cities.find((c) => c.city === "Санкт-Петербург") ||
        S.cities[1];
    S.compare = [a, b];
  }
  const [a, b] = S.compare;
  const shown = S.cities.filter((c) => !S.region || c.region === S.region);
  const cats = S.categories.filter((c) => !S.category || c.key === S.category);
  return `${pageHead("Города в деталях", "Не выбираем «лучший» город — замечаем различия. Большее значение не всегда означает лучшее качество жизни.")}<section class="panel compare-controls"><div class="filters"><label class="muted small-text" for="region">Города в подсказках:</label><select class="filter" id="region"><option value="">Все регионы</option>${[
    ...new Set(S.cities.map((c) => c.region)),
  ]
    .sort()
    .map(
      (r) => `<option ${S.region === r ? "selected" : ""}>${esc(r)}</option>`,
    )
    .join(
      "",
    )}</select></div><form id="compareForm"><div class="compare-pickers"><label class="field" for="cityA">Первый город<input list="cityList" id="cityA" value="${esc(label(a))}" required autocomplete="off"></label><button class="swap-btn" type="button" data-action="swap-cities" aria-label="Поменять города местами">${UX.icon("compare")}</button><label class="field" for="cityB">Второй город<input list="cityList" id="cityB" value="${esc(label(b))}" required autocomplete="off"></label></div><datalist id="cityList">${shown.map((c) => `<option value="${esc(label(c))}"></option>`).join("")}</datalist><div class="actions spaced"><button class="btn" type="submit">Сравнить показатели →</button><button class="btn secondary" type="button" data-action="random-pair">${UX.icon("shuffle")} Случайная пара</button><button class="link-btn" type="button" data-action="share">${UX.icon("link")} Ссылка на пару</button></div><div class="error" id="compareError" role="alert"></div></form></section><div class="result-header"><div><h2>${esc(a.city)} <span class="muted">и</span> ${esc(b.city)}</h2><span class="small-text muted">Абсолютные значения · ${S.categories.length} показателей</span></div><div class="tabs" role="tablist" aria-label="Вид сравнения">${[
    ["cards", "Карточки"],
    ["chart", "Графики"],
    ["map", "Карта"],
  ]
    .map(
      ([k, t]) =>
        `<button id="tab-${k}" role="tab" tabindex="${S.compareTab === k ? 0 : -1}" aria-selected="${S.compareTab === k}" aria-controls="compareContent" class="${S.compareTab === k ? "active" : ""}" data-action="compare-tab" data-tab="${k}">${UX.icon(k === "cards" ? "grid" : k === "chart" ? "metric" : "map")} ${t}</button>`,
    )
    .join(
      "",
    )}</div></div><div class="filters"><label class="small-text muted" for="category">Показатели:</label><select class="filter" id="category"><option value="">Все показатели</option>${S.categories.map((c) => `<option value="${c.key}" ${S.category === c.key ? "selected" : ""}>${esc(c.label)}</option>`).join("")}</select></div><section id="compareContent" role="tabpanel" aria-labelledby="tab-${S.compareTab}">${S.compareTab === "cards" ? metricGroups(a, b, cats) : S.compareTab === "chart" ? chart(a, b, cats) : `<div class="panel map-panel"><div class="map-toolbar"><span>${UX.icon("map")} Два города на карте мира</span><button class="link-btn" data-action="map-expand">Развернуть карту</button></div><div id="map" role="region" aria-label="Расположение выбранных городов"></div><p class="map-fallback muted">Фон карты загружается с OpenStreetMap и требует доступа к сети. Координаты: ${esc(a.city)} ${a.lat}, ${a.lon}; ${esc(b.city)} ${b.lat}, ${b.lon}.</p></div>`}</section>${dataNotice()}`;
}
function metricGroups(a, b, cats) {
  const groups = [
    ["Городская жизнь", ["avgLevels", "foodPlaces"]],
    [
      "Культура и образование",
      [
        "worship",
        "monuments",
        "museums",
        "galleries",
        "theatres",
        "libraries",
        "universities",
      ],
    ],
    ["Природа и вода", ["parkShare", "lakes", "ponds", "beachKm"]],
    ["Движение и отдых", ["pools", "bridges", "cycleKm"]],
  ];
  return groups
    .map(([title, keys]) => {
      const rows = cats.filter((c) => keys.includes(c.key));
      return rows.length
        ? `<section class="metric-group" aria-label="${title}"><h3 class="metric-group-title">${title}<span>${rows.length} ${rows.length === 1 ? "показатель" : rows.length < 5 ? "показателя" : "показателей"}</span></h3><div class="metric-grid">${rows.map((cat) => metricCard(a, b, cat)).join("")}</div></section>`
        : "";
    })
    .join("");
}
function categoryIcon(cat) {
  return UX.icon(
    ["parkShare", "lakes", "ponds", "beachKm"].includes(cat.key)
      ? "leaf"
      : [
            "museums",
            "galleries",
            "theatres",
            "worship",
            "monuments",
            "libraries",
            "universities",
          ].includes(cat.key)
        ? "landmark"
        : "metric",
  );
}
function metricCard(a, b, cat) {
  const vals = [a.stats[cat.key], b.stats[cat.key]],
    max = Math.max(...vals.filter(valueKnown), 1);
  return `<article class="metric"><div class="metric-heading"><span class="metric-icon">${categoryIcon(cat)}</span><h3>${esc(cat.label)}</h3><span class="metric-unit">${esc(cat.unit)}</span></div><div class="metric-values">${[a, b].map((c, i) => `<div class="metric-val ${i ? "b" : ""}"><div class="metric-value-line"><small>${esc(c.city)}</small><strong>${fmt(vals[i], cat)} <span>${valueKnown(vals[i]) ? esc(cat.unit) : ""}</span></strong></div><div class="metric-track" aria-hidden="true"><span style="width:${valueKnown(vals[i]) ? (vals[i] / max) * 100 : 0}%"></span></div></div>`).join("")}</div></article>`;
}

function chart(a, b, cats) {
  return `<div class="panel"><p class="small-text muted">Каждая пара полос имеет свою шкалу: большее значение пары = 100%. Разные единицы не смешиваются; подписи показывают исходные значения.</p><div class="chart-rows">${cats
    .map((cat) => {
      const vals = [a.stats[cat.key], b.stats[cat.key]],
        max = Math.max(...vals.filter(valueKnown), 1);
      return `<div class="chart-row"><h3>${categoryIcon(cat)} ${esc(cat.label)}</h3>${[a, b].map((c, i) => `<div class="bar-line"><span class="bar-label" title="${esc(c.city)}">${esc(c.city)}</span><div class="bar-track" aria-hidden="true"><div class="bar-fill ${i ? "b" : ""}" style="width:${valueKnown(vals[i]) ? (vals[i] / max) * 100 : 0}%"></div></div><strong>${metric(vals[i], cat)}</strong></div>`).join("")}</div>`;
    })
    .join("")}</div></div>`;
}
function renderMap() {
  if (!$("map") || !S.compare) return;
  const fallback = () => {
    const el = $("map");
    if (!el || !mapInstance) return;
    mapInstance.eachLayer((layer) => {
      if (layer instanceof L.TileLayer) mapInstance.removeLayer(layer);
    });
    el.classList.add("tiles-unavailable");
    let note = el.parentElement.querySelector(".map-status");
    if (!note) {
      note = document.createElement("p");
      note.className = "map-status notice";
      note.setAttribute("role", "status");
      note.textContent =
        "Фон карты недоступен. Положение городов и координаты сохранены. Открыть подробную карту можно по ссылкам ниже.";
      el.after(note);
    }
  };
  if (!window.L) {
    $("map").textContent =
      "Карта недоступна. Координаты и ссылки городов доступны ниже.";
    return;
  }
  try {
    mapInstance = L.map("map", { scrollWheelZoom: false });
    // Fetch checks the HTTP status before decoding: a valid PNG saying '403 Access blocked'
    // must not be mistaken for a successfully loaded geographical tile. Browser cache is retained.
    const StatusTileLayer = L.TileLayer.extend({
      createTile(coords, done) {
        const img = document.createElement("img");
        img.alt = "";
        img.setAttribute("role", "presentation");
        const controller = new AbortController();
        img._sgAbort = controller;
        let timeout = setTimeout(() => controller.abort(), 12000);
        fetch(this.getTileUrl(coords), {
          mode: "cors",
          credentials: "omit",
          referrerPolicy: "strict-origin-when-cross-origin",
          signal: controller.signal,
        })
          .then((r) => {
            if (!r.ok) throw new Error("Map HTTP " + r.status);
            return r.blob();
          })
          .then((blob) => {
            if (controller.signal.aborted) return;
            const url = URL.createObjectURL(blob);
            img._sgUrl = url;
            img.onload = () => {
              clearTimeout(timeout);
              URL.revokeObjectURL(url);
              img._sgUrl = null;
              done(null, img);
            };
            img.onerror = () => {
              clearTimeout(timeout);
              URL.revokeObjectURL(url);
              img._sgUrl = null;
              done(new Error("Tile image unavailable"), img);
            };
            img.src = url;
          })
          .catch((e) => {
            clearTimeout(timeout);
            if (!img._sgDisposed) done(e, img);
          });
        return img;
      },
    });
    const layer = new StatusTileLayer(
      "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      {
        maxZoom: 19,
        referrerPolicy: "strict-origin-when-cross-origin",
        attribution:
          '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>',
      },
    ).addTo(mapInstance);
    layer.on("tileunload", (e) => {
      e.tile._sgDisposed = true;
      e.tile._sgAbort?.abort();
      if (e.tile._sgUrl) URL.revokeObjectURL(e.tile._sgUrl);
    });
    layer.on("tileerror", fallback);
    const points = [];
    S.compare.forEach((c, i) => {
      L.circleMarker([c.lat, c.lon], {
        color: i ? "#087f8c" : "#6746e8",
        fillColor: i ? "#087f8c" : "#6746e8",
        fillOpacity: 0.9,
        radius: 9,
        weight: 3,
      })
        .addTo(mapInstance)
        .bindPopup(esc(label(c)));
      points.push([c.lat, c.lon]);
    });
    mapInstance.fitBounds(points, { padding: [35, 35], maxZoom: 7 });
    const p = document.querySelector(".map-fallback");
    if (p)
      p.innerHTML = S.compare
        .map(
          (c) =>
            `<a href="https://www.openstreetmap.org/?mlat=${Number(c.lat)}&mlon=${Number(c.lon)}#map=10/${Number(c.lat)}/${Number(c.lon)}" target="_blank" rel="noopener">${UX.icon("pin")} ${esc(c.city)} · ${Number(c.lat).toFixed(3)}, ${Number(c.lon).toFixed(3)} ↗</a>`,
        )
        .join("");
  } catch {
    if ($("map"))
      $("map").textContent =
        "Не удалось отобразить карту. Координаты доступны ниже.";
  }
}

function newLocalSolo() {
  const cats = S.categories.filter(
    (cat) =>
      new Set(
        S.cities
          .filter((c) => valueKnown(c.stats[cat.key]))
          .map((c) => c.stats[cat.key]),
      ).size > 1,
  );
  const cat = cats[Math.floor(Math.random() * cats.length)],
    eligible = S.cities.filter((c) => valueKnown(c.stats[cat.key]));
  const a = eligible[Math.floor(Math.random() * eligible.length)],
    other = eligible.filter(
      (c) => c.id !== a.id && c.stats[cat.key] !== a.stats[cat.key],
    ),
    b = other[Math.floor(Math.random() * other.length)];
  S.solo = {
    id: "local",
    pair: [a, b],
    category: cat,
    streak: S.solo?.result?.correct ? S.solo.streak : 0,
    answered: false,
    guest: true,
  };
}
function randomPair() {
  const a = Math.floor(Math.random() * S.cities.length);
  let b = Math.floor(Math.random() * (S.cities.length - 1));
  if (b >= a) b++;
  return [S.cities[a], S.cities[b]];
}
async function loadSolo(skip = false) {
  if (!S.user) {
    newLocalSolo();
    render();
    return;
  }
  try {
    S.solo = {
      ...(await api("/api/solo/new", "POST", { skip })),
      guest: false,
    };
    if (S.route === "solo") render();
  } catch (e) {
    toast(e.message);
  }
}
function solo() {
  const q = S.solo;
  return `${pageHead("Где больше?", "Один показатель, два города. Нажмите на город, где значение больше.", "Одиночная игра")}<div class="game-shell">${!S.user ? `<div class="notice">Гостевая тренировка — без общего рейтинга. <button class="link-btn" data-action="account">Войти и сохранять рекорды ↗</button></div>` : ""}${!q ? `<div class="panel empty">Начните с первой пары городов.<br><button class="btn spaced" data-action="solo-next">Начать игру →</button></div>` : `<div class="badge-line"><span class="tag">🔥 Серия: ${q.streak}</span>${S.user ? `<span class="tag">🏆 Рекорд: ${S.user.bestDuelStreak}</span>` : ""}</div><div class="question-card spaced"><div class="eyebrow">${categoryIcon(q.category)} Проверим интуицию</div><p class="question-prompt">Где больше: ${esc(q.category.label.toLocaleLowerCase())}?</p></div><div class="solo-pair">${q.pair.map((c, i) => `${i ? '<div class="vs">VS</div>' : ""}<button class="solo-city ${q.result?.winner === i ? "winner" : ""}" data-action="solo-answer" data-choice="${i}" ${q.answered ? "disabled" : ""}><span>${esc(c.city)}</span><small>${esc(c.country)}</small>${q.result ? `<strong>${metric(q.result.values[i], q.category)}</strong>` : ""}</button>`).join("")}</div>${q.result ? `<div class="solo-feedback" role="status">${q.result.correct ? "🎉 Верно! Серия продолжается." : "Ничего страшного — теперь вы знаете больше!"} Серия: <b>${q.streak}</b>.</div>` : ""}<div class="actions"><button class="btn" data-action="solo-next" ${q.answered ? "" : 'title="Пропуск сбросит текущую серию"'}>${q.answered ? "Следующая пара →" : "Пропустить пару"}</button><button class="btn secondary" data-action="solo-compare">Сравнить эту пару</button></div>`}${dataNotice()}</div>`;
}
async function soloAnswer(choice) {
  const q = S.solo;
  if (!q || q.answered) return;
  try {
    let result;
    if (q.guest) {
      const values = q.pair.map((c) => c.stats[q.category.key]),
        winner = values[0] > values[1] ? 0 : 1;
      const correct = winner === choice;
      result = { values, winner, correct, streak: correct ? q.streak + 1 : 0 };
    } else
      result = await api("/api/solo/answer", "POST", {
        questionId: q.id,
        choice,
      });
    UX.play(result.correct ? "win" : "lose");
    q.answered = true;
    q.result = result;
    q.streak = result.streak;
    if (S.user)
      S.user.bestDuelStreak = Math.max(S.user.bestDuelStreak, q.streak);
    render();
  } catch (e) {
    toast(e.message);
  }
}
function person(u, action = "invite") {
  return `<div class="player-row"><div class="player-name"><span class="avatar" aria-hidden="true">${esc(u.nickname.slice(0, 1).toLocaleUpperCase())}</span><div><b>${esc(u.nickname)}</b><small>${u.busy ? "В матче" : u.online === false ? "Не в сети" : "В сети"}</small></div></div>${action === "invite" ? `<button class="btn secondary small" data-action="invite" data-id="${u.id}" ${u.busy || u.online === false || S.net !== "connected" ? "disabled" : ""}>Пригласить</button>` : action === "friend" ? `<button class="btn secondary small" data-action="friend-request" data-id="${u.id}">Добавить</button>` : ""}</div>`;
}
function online() {
  const m = S.bot || S.match;
  if (m) return game(m, !!S.bot);
  const others = S.online.filter((u) => u.id !== S.user?.id);
  return `${pageHead("Играем вместе", "Угадайте показатель одного и того же города за " + S.config.roundSec + " секунд. Кто ближе — получает очко. Матч до " + S.config.targetScore + " очков; максимум " + (S.config.maxRounds || 30) + " раундов, затем итог по счёту (при равенстве — ничья).", "Настоящий онлайн · 1×1")}${!S.user ? `<div class="panel"><h2>Встретимся в лобби?</h2><p class="muted">Создайте аккаунт или войдите. Друг открывает тот же адрес сайта на своём устройстве — после этого можно отправить приглашение.</p><div class="actions"><button class="btn" data-action="account">Войти / Регистрация →</button><button class="btn secondary" data-action="bot-start">Сначала попробовать с ботом</button></div></div>` : `${S.net !== "connected" ? `<div class="notice warn" role="status">Соединение с игровым сервером восстанавливается. Поиск и приглашения будут доступны после подключения. <button class="link-btn" data-action="reconnect">Повторить сейчас</button></div>` : ""}<div class="lobby-grid"><section class="panel"><span class="mode-icon">${UX.icon("users")}</span><h2 class="spaced">Новый соперник</h2><p class="small-text muted">Подберём другого игрока, который тоже начал поиск. Другой вкладкой того же аккаунта играть против себя нельзя.</p>${S.queued ? `<div class="searching" role="status"><div class="matchmaking-orbit" aria-hidden="true"><i>A</i><span></span><i>B</i></div><p><b>Ищем соперника…</b><br>Осталось <span data-until="${S.queueUntil}"></span> сек.</p><button class="btn secondary" data-action="queue-cancel">Отменить поиск</button></div>` : `<button class="btn full" data-action="queue-join" ${S.net !== "connected" ? "disabled" : ""}>Найти игрока →</button>`}<button class="link-btn spaced" data-action="bot-start">Тренировка с компьютером · без рейтинга</button></section><section class="panel"><div class="section-title" style="margin-top:0"><h2>Игроки онлайн</h2><span class="tag">${others.length}</span></div><div class="players">${others.length ? others.map((u) => person(u)).join("") : `<div class="empty">Пока здесь только вы.<br>Отправьте другу адрес сайта и попросите войти в аккаунт.</div>`}</div><button class="link-btn spaced" data-action="friends">Мои друзья ↗</button></section></div>${S.incoming.map((i) => `<div class="invite-card"><p><b>${esc(i.fromNick)}</b> приглашает вас в матч. Приглашение истечёт через <span data-until="${i.expires}"></span> сек.</p><div class="actions"><button class="btn small" data-action="invite-accept" data-id="${i.id}" ${S.net !== "connected" ? "disabled" : ""}>Принять</button><button class="btn secondary small" data-action="invite-decline" data-id="${i.id}" ${S.net !== "connected" ? "disabled" : ""}>Отклонить</button></div></div>`).join("")}${S.outgoing.map((i) => `<div class="notice"><b>${esc(i.toNick)}</b> получил приглашение. Ждём ответа… <button class="link-btn" data-action="invite-cancel" data-id="${i.id}">Отменить</button></div>`).join("")}`}${dataNotice()}`;
}
function game(m, isBot) {
  const myId = isBot ? "me" : S.user?.id,
    me = m.players.find((p) => p.id === myId),
    opp = m.players.find((p) => p.id !== myId);
  if (!me || !opp) return '<div class="empty">Восстанавливаем матч…</div>';
  const cat = m.question.category;
  const result = m.result;
  const key = m.id + ":" + m.round;
  const draft =
    S.draft[key] ??
    Math.round(m.question.max / 3 / m.question.step) * m.question.step;
  let offline = m.offline?.[opp.id];
  const disconnected = !isBot && S.net !== "connected";
  return `${pageHead(isBot ? "Тренировка с компьютером" : "Онлайн-матч 1×1", isBot ? "Компьютер генерирует свой ответ. Это отдельная локальная тренировка, не PvP." : "Общее задание. Реальные ответы. Один серверный результат.", isBot ? "БОТ · без рейтинга" : "Раунд " + m.round)}<div class="game-shell">${disconnected ? `<div class="notice warn">Связь прервана. Отправка недоступна, матч восстановится после подключения. Действует время на возвращение.</div>` : ""}${offline ? `<div class="notice warn" role="status">${esc(opp.nickname)} потерял соединение. На возвращение осталось <span data-until="${offline}"></span> сек.</div>` : ""}<div class="scoreboard"><div class="score-person"><span class="score-avatar" aria-hidden="true">${esc(me.nickname.slice(0, 1).toLocaleUpperCase())}</span><span>ВЫ · ${esc(me.nickname)}</span><strong id="myScore">${m.scores[myId] || 0}</strong></div><div class="score-center"><small>До ${m.targetScore} очков · раунд ${m.round}</small><div id="gameTimer" class="timer" data-phase="${m.phase}" data-start="${m.startAt}" data-deadline="${m.deadline}"></div><div class="timer-track" aria-hidden="true"><span id="timerProgress"></span></div></div><div class="score-person opponent"><span class="score-avatar" aria-hidden="true">${esc(opp.nickname.slice(0, 1).toLocaleUpperCase())}</span><span>${esc(opp.nickname)}${isBot ? " · БОТ" : ""}</span><strong id="oppScore">${m.scores[opp.id] || 0}</strong></div></div><div class="question-card"><div class="eyebrow">${categoryIcon(cat)} ${esc(cat.label)}</div><h2 class="question-city" id="gameCity">${esc(m.question.city.city)}</h2><p class="question-country">${esc(m.question.city.country)}</p><p class="question-prompt">Какой здесь показатель?</p><div class="question-unit">Введите ${esc(cat.label.toLocaleLowerCase())} · ${cat.unit}</div></div>${m.phase === "round" ? (m.myAnswer !== null ? `<div class="wait-box" role="status">✓ Ваш ответ <b>${metric(m.myAnswer, cat)}</b> принят.<br>${m.opponentSubmitted ? "Считаем результат…" : "Ждём ответ соперника или окончание времени."}</div>` : `<div class="panel"><form id="answerForm" class="answer-box"><label class="small-text muted" for="answerInput">Ваш ответ · от 0 до ${fmt(m.question.max, cat)} ${cat.unit}</label><div class="number-entry"><input id="answerInput" type="number" min="0" max="${m.question.max}" step="${m.question.step}" value="${Number(draft.toFixed(1))}" required inputmode="${cat.decimals ? "decimal" : "numeric"}" ${disconnected ? "disabled" : ""}><span>${cat.unit}</span></div><label class="skip" for="answerSlider">Выбрать ответ ползунком</label><input id="answerSlider" type="range" min="0" max="${m.question.max}" step="${m.question.step}" value="${Number(draft.toFixed(1))}" ${disconnected ? "disabled" : ""}><div class="range-ends"><span>0 ${cat.unit}</span><span>${fmt(m.question.max, cat)} ${cat.unit}</span></div><button id="answerSubmit" class="btn" type="submit" ${disconnected ? "disabled" : ""}>Подтвердить ответ →</button><p class="small-text muted spaced">Один ответ за раунд. После подтверждения изменить его нельзя.</p><div id="answerError" class="error" role="alert"></div></form></div>`) : roundResult(m, myId, opp, isBot)}<div class="game-foot"><span>${isBot ? "Локальная тренировка" : "Синхронизация с сервером"} · ${S.config.roundSec} секунд на раунд</span>${m.phase !== "finished" ? `<button class="link-btn" data-action="leave-match">Выйти из матча</button>` : ""}</div>${dataNotice()}</div>`;
}
function roundResult(m, myId, opp, isBot) {
  const r = m.result,
    cat = m.question.category,
    finished = m.phase === "finished";
  let title, subtitle, won;
  if (finished) {
    won = m.winnerId === myId;
    title = m.winnerId
      ? won
        ? "Вы победили в матче!"
        : `${esc(opp.nickname)} выигрывает матч`
      : "Матч завершён";
    subtitle =
      {
        score: "Достигнут победный счёт.",
        leave: "Один из игроков покинул матч.",
        disconnect: "Время на восстановление соединения истекло.",
        idle: "Время ожидания следующего раунда истекло.",
        round_limit:
          "Достигнут предел раундов. Итог определён по счёту; равный счёт — ничья.",
      }[m.endReason] || "";
  } else {
    won = r?.winnerId === myId;
    title = !r?.winnerId
      ? r?.answers[myId] == null && r?.answers[opp.id] == null
        ? "Никто не ответил — ничья"
        : "Равная точность — ничья"
      : won
        ? "Ваше очко!"
        : "Соперник оказался ближе";
    subtitle = "Результат раунда " + m.round;
  }
  const hasAnswers = r && r.realVal !== null && r.realVal !== undefined;
  return `<section class="result-box ${finished ? "match-final" : ""} ${won ? "win" : r?.winnerId ? "lose" : ""}" aria-live="polite"><div class="result-emoji">${UX.icon(finished ? "trophy" : !r?.winnerId ? "compare" : won ? "check" : "compass")}</div><h2>${title}</h2><p class="small-text muted">${subtitle}</p>${hasAnswers ? `${resultScale(m, myId, opp.id)}<div class="answers-grid"><div class="answer-tile"><small>Ваш ответ</small><strong>${r.answers[myId] == null ? "—" : fmt(r.answers[myId], cat)}</strong></div><div class="answer-tile real"><small>Значение в наборе · ${cat.unit}</small><strong>${fmt(r.realVal, cat)}</strong></div><div class="answer-tile"><small>Ответ ${isBot ? "компьютера" : "соперника"}</small><strong>${r.answers[opp.id] == null ? "—" : fmt(r.answers[opp.id], cat)}</strong></div></div>` : ""}${finished && !isBot && S.incoming.length ? `<div class="rematch-invites">${S.incoming.map((i) => `<div class="invite-card"><p><b>${esc(i.fromNick)}</b> приглашает в новый матч.</p><div class="actions"><button class="btn" data-action="invite-accept" data-id="${i.id}">Принять приглашение</button><button class="btn secondary" data-action="invite-decline" data-id="${i.id}">Отклонить</button></div></div>`).join("")}</div>` : ""}${
    !finished && !isBot
      ? `<div class="ready-status" aria-label="Готовность игроков">${[
          [myId, "Вы"],
          [opp.id, "Соперник"],
        ]
          .map(
            ([id, n]) =>
              `<span class="${m.ready.includes(id) ? "is-ready" : ""}">${n}: ${m.ready.includes(id) ? "готов" : "ожидание"}</span>`,
          )
          .join("")}</div>`
      : ""
  }${finished ? `<div class="final-score" aria-label="Итоговый счёт">${m.scores[myId]}<span>:</span>${m.scores[opp.id]}</div><div class="actions" style="justify-content:center"><button class="btn" data-action="dismiss-match">Вернуться в лобби →</button>${!isBot && S.online.some((u) => u.id === opp.id && !u.busy) ? `<button class="btn secondary" data-action="rematch" data-id="${opp.id}">Предложить реванш</button>` : ""}${!isBot && !S.user?.friends.some((f) => f.id === opp.id) ? `<button class="btn secondary" data-action="friend-request" data-id="${opp.id}">Добавить в друзья</button>` : ""}</div>` : m.ready.includes(myId) ? `<div class="wait-box">Вы готовы. Ждём соперника…</div>` : `<button class="btn" data-action="ready-round" ${!isBot && S.net !== "connected" ? "disabled" : ""}>Готов к следующему раунду →</button><p class="small-text muted spaced">Следующий раунд начнётся, когда готовы оба. Ожидание — до 2 минут.</p>`}</section>`;
}
function resultScale(m, myId, oppId) {
  const r = m.result,
    cat = m.question.category,
    values = [r.realVal, ...Object.values(r.answers).filter((v) => v != null)],
    low = Math.min(...values),
    high = Math.max(...values),
    pad = Math.max((high - low) * 0.16, m.question.step * 2),
    min = Math.max(0, low - pad),
    max = high + pad;
  const pos = (v) => Math.max(3, Math.min(97, ((v - min) / (max - min)) * 100));
  return `<div class="precision-story"><div class="precision-title">${UX.icon("compass")} Кто ближе к значению?</div><div class="result-scale" role="img" aria-label="Положение двух ответов относительно значения в наборе"><div class="scale-line"></div><span class="scale-marker real-marker" style="left:${pos(r.realVal)}%"><span>В наборе</span><i></i></span>${[
    [myId, "you-marker", "Вы"],
    [oppId, "opponent-marker", "Соперник"],
  ]
    .map(([id, cls, name]) =>
      r.answers[id] != null
        ? `<span class="scale-marker ${cls}" style="left:${pos(r.answers[id])}%"><i></i><span>${name}</span></span>`
        : "",
    )
    .join(
      "",
    )}</div><div class="precision-errors"><span>Ваша ошибка: <b>${r.answers[myId] == null ? "Нет ответа" : fmt(Math.abs(r.answers[myId] - r.realVal), cat) + " " + esc(cat.unit)}</b></span><span>Ошибка соперника: <b>${r.answers[oppId] == null ? "Нет ответа" : fmt(Math.abs(r.answers[oppId] - r.realVal), cat) + " " + esc(cat.unit)}</b></span></div></div>`;
}
function botQuestion() {
  const cat = S.categories[Math.floor(Math.random() * S.categories.length)];
  const eligible = S.cities.filter((c) => valueKnown(c.stats[cat.key]));
  const city = eligible[Math.floor(Math.random() * eligible.length)];
  const max =
    cat.key === "parkShare"
      ? 100
      : Math.ceil(
          Math.max(...eligible.map((c) => c.stats[cat.key]), 1) *
            1.1 *
            (cat.decimals ? 10 : 1),
        ) / (cat.decimals ? 10 : 1);
  return { city, category: cat, min: 0, max, step: cat.decimals ? 0.1 : 1 };
}
function botRound() {
  const b = S.bot;
  b.round++;
  b.phase = "round";
  b.question = botQuestion();
  b.answers = {};
  b.myAnswer = null;
  b.ready = [];
  b.result = null;
  b.startAt = Date.now() + 1200;
  b.deadline = b.startAt + S.config.roundSec * 1000;
  b.answerAt = b.startAt + 2000 + Math.random() * 5000;
  S.draft = {};
  UX.sync(b, "me");
  render();
}
async function botStart() {
  if (S.match && S.match.phase !== "finished")
    throw new Error("Сначала завершите онлайн-матч.");
  if (S.queued) await send("queue_cancel");
  for (const i of S.outgoing) await send("invite_cancel", { inviteId: i.id });
  S.bot = {
    id: "bot-" + Date.now(),
    players: [
      { id: "me", nickname: S.user?.nickname || "Вы" },
      { id: "bot", nickname: "Компьютер" },
    ],
    scores: { me: 0, bot: 0 },
    round: 0,
    targetScore: S.config.targetScore,
    offline: {},
  };
  if (S.route !== "online") location.hash = "online";
  botRound();
}
function botFinish() {
  const b = S.bot;
  if (!b || b.phase !== "round") return;
  const real = b.question.city.stats[b.question.category.key],
    a = b.answers.me ?? null,
    v = b.answers.bot ?? null;
  let winnerId = null;
  if (a !== null && v !== null) {
    const da = Math.abs(a - real),
      db = Math.abs(v - real);
    if (Math.abs(da - db) > 1e-9) winnerId = da < db ? "me" : "bot";
  } else if (a !== null) winnerId = "me";
  else if (v !== null) winnerId = "bot";
  if (winnerId) b.scores[winnerId]++;
  b.result = {
    realVal: real,
    answers: { me: a, bot: v },
    winnerId,
    scores: { ...b.scores },
  };
  b.phase = "result";
  if (winnerId && b.scores[winnerId] >= b.targetScore) {
    b.phase = "finished";
    b.winnerId = winnerId;
    b.endReason = "score";
  } else if (b.round >= (S.config.maxRounds || 30)) {
    b.phase = "finished";
    b.winnerId =
      b.scores.me === b.scores.bot
        ? null
        : b.scores.me > b.scores.bot
          ? "me"
          : "bot";
    b.endReason = "round_limit";
  }
  UX.sync(b, "me");
  render();
}
function tick() {
  const t = Date.now(),
    b = S.bot;
  if (b?.phase === "round") {
    if (t >= b.answerAt && !Object.hasOwn(b.answers, "bot")) {
      const real = b.question.city.stats[b.question.category.key],
        step = b.question.step;
      const spread = Math.max(3, b.question.max * 0.12);
      b.answers.bot =
        Math.round(
          Math.max(
            0,
            Math.min(b.question.max, real + (Math.random() * 2 - 1) * spread),
          ) / step,
        ) * step;
    }
    if (
      (Object.hasOwn(b.answers, "me") && Object.hasOwn(b.answers, "bot")) ||
      t >= b.deadline
    ) {
      botFinish();
      return;
    }
  }
  document.querySelectorAll("[data-until]").forEach((el) => {
    el.textContent = String(
      Math.max(0, Math.ceil((Number(el.dataset.until) - serverNow()) / 1000)),
    );
  });
  const timer = $("gameTimer"),
    m = S.bot || S.match;
  if (timer && m) {
    const clock = S.bot ? t : serverNow();
    UX.tick(m, clock, !!S.bot || S.net === "connected");
    const progress = $("timerProgress");
    if (progress)
      progress.style.width =
        (m.phase !== "round"
          ? 0
          : Math.max(
              0,
              Math.min(
                100,
                ((m.deadline - clock) / (m.deadline - m.startAt)) * 100,
              ),
            )) + "%";
    timer.classList.remove("urgent");
    if (m.phase !== "round")
      timer.textContent = m.phase === "finished" ? "Финал" : "Результат";
    else {
      const pre = m.startAt > clock,
        left = Math.max(
          0,
          Math.ceil(((pre ? m.startAt : m.deadline) - clock) / 1000),
        );
      timer.textContent = pre ? "Старт: " + left : left + " сек";
      timer.classList.toggle("urgent", !pre && left <= 5);
      const btn = $("answerSubmit");
      if (btn)
        btn.disabled = pre || left === 0 || (!S.bot && S.net !== "connected");
    }
  }
}
function modal(title, html) {
  const wasOpen = $("modal").open,
    focusId = document.activeElement?.id;
  if (!wasOpen) lastFocus = document.activeElement;
  $("modalTitle").textContent = title;
  $("modalBody").innerHTML = html;
  if (!wasOpen) $("modal").showModal();
  else {
    const target =
      (focusId && $(focusId)) || $("modalBody").querySelector("input,button,a");
    if (target) target.focus({ preventScroll: true });
  }
}
function about() {
  modal(
    "О данных и правилах",
    `<div class="about-copy"><p>«Сравни города» — развлекательное сравнение, не официальный справочник и не рейтинг качества жизни.</p><h3>Откуда цифры?</h3><p>${esc(S.config.dataset.source)} ${S.config.dataset.snapshotDate ? "Срез: " + esc(S.config.dataset.snapshotDate) + "." : "Дата среза неизвестна."} Версия: <code>${esc(S.dataset.version)}</code>. ${S.config.dataset.status === "verified" ? "Методика: " + esc(S.config.dataset.methodology || "См. описание источника.") : "Пока происхождение не подтверждено, набор помечен как учебный."}</p><p>Ноль и отсутствие данных различаются: если значение неизвестно, показываем «Нет данных» и не используем его для вопросов. Абсолютное количество объектов зависит от размера города и полноты данных. Нормировка на население не показана, поскольку надёжного набора населения в проекте нет.</p><h3>Онлайн-матч 1×1</h3><ul><li>Один город и показатель для обоих участников.</li><li>${S.config.roundSec} секунд, один подтверждённый ответ. Дробные значения — с точностью до десятых.</li><li>Очко получает ответ с меньшей абсолютной ошибкой; при равной ошибке ничья.</li><li>Если ответил только один участник, очко получает он. Если никто — ничья.</li><li>Следующий раунд начинается, когда готовы оба. Матч до ${S.config.targetScore} очков.</li><li>После разрыва связи есть ${S.config.reconnectSec} секунд на возвращение. Явный выход завершает матч.</li></ul><h3>Аккаунты и рейтинг</h3><p>Храним логин, ник, защищённый хеш пароля, результаты, дружеские связи и сессии. Пароль нельзя восстановить письмом: email не собирается. Сохраните его в менеджере паролей. Публичный набор подходит для дружеской игры, не для турниров с денежными призами.</p><p>Карта: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>, библиотека Leaflet (BSD-2-Clause). Учётные данные и cookies не публикуйте.</p></div>`,
  );
}
function openAccount(tab) {
  if (tab) accountTab = tab;
  if (!S.user) return auth();
  if (accountTab === "friends") return friends();
  const u = S.user;
  modal(
    "Мой профиль",
    `<div class="auth-tabs"><button class="active" data-action="profile">Профиль</button><button data-action="friends">Друзья (${u.friends.length})</button></div><form id="profileForm"><label class="field" for="profNick">Ник<input id="profNick" name="nickname" value="${esc(u.nickname)}" minlength="3" maxlength="20" required autocomplete="nickname"></label><label class="field" for="profLogin">Логин<input id="profLogin" name="login" value="${esc(u.login)}" pattern="[a-zA-Z0-9_.\\-]{3,32}" required autocomplete="username"></label><label class="field" for="currentPass">Текущий пароль<input id="currentPass" type="password" autocomplete="current-password" maxlength="256"><small>Нужен только для смены логина или пароля.</small></label><label class="field" for="newPass">Новый пароль<input id="newPass" type="password" minlength="10" maxlength="256" autocomplete="new-password"><small>Оставьте пустым, если не меняете.</small></label><div class="actions"><button class="btn" type="submit">Сохранить</button><button class="btn secondary" type="button" data-action="logout">Выйти</button></div><div class="error" id="profileError" role="alert"></div></form><div class="notice">🏆 Лучшая серия: ${u.bestDuelStreak} · Побед онлайн: ${u.onlineWins || 0}</div>`,
  );
}
function auth() {
  modal(
    "Добро пожаловать",
    `<div class="auth-tabs"><button class="${authTab === "login" ? "active" : ""}" data-action="auth-login-tab">Войти</button><button class="${authTab === "register" ? "active" : ""}" data-action="auth-register-tab">Создать аккаунт</button></div><form id="authForm"><label class="field" for="authLogin">Логин<input id="authLogin" autocomplete="username" minlength="3" maxlength="32" pattern="[a-zA-Z0-9_.\\-]{3,32}" required autofocus><small>Латинские буквы, цифры, точка, дефис, подчёркивание.</small></label>${authTab === "register" ? `<label class="field" for="authNick">Ник для других игроков<input id="authNick" autocomplete="nickname" minlength="3" maxlength="20" required></label>` : ""}<label class="field" for="authPass">Пароль<div class="password-row"><input id="authPass" type="password" minlength="10" maxlength="256" autocomplete="${authTab === "register" ? "new-password" : "current-password"}" required><button type="button" data-action="show-pass" aria-label="Показать или скрыть пароль">Показать</button></div><small>От 10 символов. Сохраните пароль: восстановления по email нет.</small></label>${authTab === "register" ? '<p class="legal">Регистрируясь, вы сохраняете на сервере профиль, результаты и связи друзей. Используйте вымышленный ник и отдельный пароль. Не указывайте личную информацию.</p>' : ""}<button class="btn full" type="submit">${authTab === "register" ? "Создать аккаунт →" : "Войти →"}</button><div class="error" id="authError" role="alert"></div></form>`,
  );
}
function friends() {
  if (!S.user) return auth();
  accountTab = "friends";
  const u = S.user;
  modal(
    "Мои друзья",
    `<div class="auth-tabs"><button data-action="profile">Профиль</button><button class="active" data-action="friends">Друзья (${u.friends.length})</button></div><form id="friendSearchForm"><label class="field" for="friendSearch">Найти игрока по нику<input id="friendSearch" autocomplete="off" placeholder="Начните вводить ник…" maxlength="32"></label><button class="btn secondary small" type="submit">Найти</button></form><div id="friendSearchResults" class="players spaced" aria-live="polite"></div><h3 class="spaced">Входящие заявки</h3>${u.incomingRequests.length ? u.incomingRequests.map((f) => `<div class="player-row"><b>${esc(f.nickname)}</b><div class="actions"><button class="btn small" data-action="friend-accept" data-id="${f.id}">Принять</button><button class="btn secondary small" data-action="friend-decline" data-id="${f.id}">Нет</button></div></div>`).join("") : '<div class="empty">Новых заявок нет</div>'}<h3 class="spaced">Друзья</h3><div class="players">${u.friends.length ? u.friends.map((f) => `<div>${person(f)}<button class="link-btn" data-action="friend-remove" data-id="${f.id}">Удалить из друзей</button></div>`).join("") : '<div class="empty">Добавьте первого друга — и играйте вместе.</div>'}</div>${u.outgoingRequests.length ? `<p class="small-text muted spaced">Отправлены заявки: ${u.outgoingRequests.map((f) => esc(f.nickname)).join(", ")}</p>` : ""}`,
  );
}
async function searchFriends() {
  const input = $("friendSearch");
  if (!input) return;
  const generation = ++S.searchGeneration;
  try {
    const r = await api("/api/users?q=" + encodeURIComponent(input.value));
    if (generation !== S.searchGeneration || !$("friendSearchResults")) return;
    $("friendSearchResults").innerHTML = r.users.length
      ? r.users
          .map((u) =>
            S.user.friends.some((f) => f.id === u.id)
              ? person(u, "")
              : person(u, "friend"),
          )
          .join("")
      : '<div class="empty">Игроки не найдены</div>';
  } catch (e) {
    toast(e.message);
  }
}
async function submitForm(form) {
  const buttons = [...form.querySelectorAll("button")];
  buttons.forEach((b) => (b.disabled = true));
  const error = form.querySelector("[role=alert]");
  if (error) error.textContent = "";
  try {
    if (form.id === "authForm") {
      const data = {
        login: $("authLogin").value,
        password: $("authPass").value,
      };
      if (authTab === "register") data.nickname = $("authNick").value;
      const r = await api(
        "/api/auth/" + (authTab === "register" ? "register" : "login"),
        "POST",
        data,
      );
      disconnect();
      S.user = r.user;
      S.solo = null;
      S.match = null;
      S.bot = null;
      $("modal").close();
      connect();
      render();
      toast("Вы вошли как " + S.user.nickname);
    } else if (form.id === "profileForm") {
      S.user = (
        await api("/api/profile", "PATCH", {
          nickname: $("profNick").value,
          login: $("profLogin").value,
          currentPassword: $("currentPass").value,
          newPassword: $("newPass").value,
        })
      ).user;
      openAccount("profile");
      header();
      toast("Профиль сохранён.");
    } else if (form.id === "compareForm") {
      const a = lookup($("cityA").value),
        b = lookup($("cityB").value);
      if (!a || !b) throw new Error("Выберите оба города из подсказок.");
      if (a.id === b.id) throw new Error("Выберите два разных города.");
      S.compare = [a, b];
      render();
    } else if (form.id === "answerForm") {
      const input = $("answerInput");
      const raw = input.value;
      if (!raw.trim()) throw new Error("Введите число.");
      const value = Number(raw),
        m = S.bot || S.match;
      if (!Number.isFinite(value) || value < 0 || value > m.question.max)
        throw new Error("Ответ вне допустимой шкалы.");
      if (S.bot) {
        if (Date.now() < m.startAt || Date.now() >= m.deadline)
          throw new Error("Дождитесь начала или следующего раунда.");
        if (m.myAnswer !== null) throw new Error("Ответ уже принят.");
        m.myAnswer = value;
        m.answers.me = value;
        UX.sync(m, "me");
        if (Object.hasOwn(m.answers, "bot")) botFinish();
        else render();
      } else await send("answer", { matchId: m.id, round: m.round, value });
    } else if (form.id === "friendSearchForm") await searchFriends();
  } catch (e) {
    if (error?.isConnected) error.textContent = e.message;
    else toast(e.message);
  } finally {
    buttons.forEach((b) => {
      if (b.isConnected) b.disabled = false;
    });
    tick();
  }
}
async function action(name, el) {
  if (name === "preferences") {
    modal("Твоя атмосфера", UX.settings());
    return;
  }
  if (name === "sound-preview") {
    UX.unlock();
    UX.play("win");
    return;
  }
  if (name === "swap-cities") {
    S.compare.reverse();
    render();
    return;
  }
  if (name === "map-expand") {
    const panel = document.querySelector(".map-panel");
    const expanded = panel.classList.toggle("map-expanded");
    el.textContent = expanded ? "Свернуть карту" : "Развернуть карту";
    mapInstance?.invalidateSize();
    return;
  }
  if (name === "rematch") {
    const id = S.match?.id;
    if (!id) return;
    await send("dismiss", { matchId: id });
    await send("invite_send", { targetId: el.dataset.id });
    toast("Предложение реванша отправлено. Ждём согласия соперника.");
    return;
  }

  if (name === "account") {
    openAccount();
    return;
  }
  if (name === "about") {
    about();
    return;
  }
  if (name === "go-online") {
    location.hash = "online";
    return;
  }
  if (name === "auth-login-tab") {
    authTab = "login";
    auth();
    return;
  }
  if (name === "auth-register-tab") {
    authTab = "register";
    auth();
    return;
  }
  if (name === "show-pass") {
    const p = $("authPass");
    p.type = p.type === "password" ? "text" : "password";
    el.textContent = p.type === "password" ? "Показать" : "Скрыть";
    return;
  }
  if (name === "profile") {
    openAccount("profile");
    return;
  }
  if (name === "friends") {
    friends();
    return;
  }
  if (name === "logout") {
    if (
      S.match &&
      S.match.phase !== "finished" &&
      !confirm(
        "Выйти из аккаунта? Если не вернуться в матч за 45 секунд, он завершится.",
      )
    )
      return;
    await api("/api/auth/logout", "POST", {});
    disconnect();
    S.user = null;
    S.match = null;
    S.queued = false;
    S.incoming = [];
    S.outgoing = [];
    S.online = [];
    S.solo = null;
    $("modal").close();
    render();
    toast("Вы вышли из аккаунта.");
    return;
  }
  if (name === "reconnect") {
    disconnect();
    connect();
    return;
  }
  if (name === "compare-tab") {
    S.compareTab = el.dataset.tab;
    render();
    return;
  }
  if (name === "random-pair") {
    S.compare = randomPair();
    render();
    return;
  }
  if (name === "share") {
    const [a, b] = S.compare;
    const url =
      location.origin +
      location.pathname +
      "#compare?" +
      new URLSearchParams({ a: a.id, b: b.id });
    try {
      await navigator.clipboard.writeText(url);
      toast("Ссылка на пару скопирована.");
    } catch {
      modal(
        "Ссылка на сравнение",
        `<label class="field" for="shareLink">Скопируйте ссылку<input id="shareLink" readonly value="${esc(url)}"></label>`,
      );
      $("shareLink").select();
    }
    return;
  }
  if (name === "solo-next") {
    await loadSolo(!!S.solo && !S.solo.answered);
    return;
  }
  if (name === "solo-answer") {
    await soloAnswer(Number(el.dataset.choice));
    return;
  }
  if (name === "solo-compare") {
    S.compare = S.solo.pair.map((c) => S.cities.find((x) => x.id === c.id));
    location.hash = "compare";
    return;
  }
  if (name === "queue-join") {
    S.bot = null;
    await send("queue_join");
    return;
  }
  if (name === "queue-cancel") {
    await send("queue_cancel");
    return;
  }
  if (name === "invite") {
    await send("invite_send", { targetId: el.dataset.id });
    if ($("modal").open) $("modal").close();
    location.hash = "online";
    toast("Приглашение отправлено.");
    return;
  }
  if (name === "invite-cancel") {
    await send("invite_cancel", { inviteId: el.dataset.id });
    return;
  }
  if (name === "invite-accept" || name === "invite-decline") {
    S.bot = null;
    await send("invite_respond", {
      inviteId: el.dataset.id,
      accept: name === "invite-accept",
    });
    return;
  }
  if (name === "bot-start") {
    await botStart();
    return;
  }
  if (name === "ready-round") {
    if (S.bot) botRound();
    else await send("ready", { matchId: S.match.id, round: S.match.round });
    return;
  }
  if (name === "dismiss-match") {
    if (S.bot) S.bot = null;
    else await send("dismiss", { matchId: S.match.id });
    render();
    return;
  }
  if (name === "leave-match") {
    if (!confirm("Покинуть матч? Победа будет засчитана сопернику.")) return;
    if (S.bot) {
      S.bot = null;
      render();
      toast("Вы покинули тренировку.");
    } else {
      await send("leave", { matchId: S.match.id });
      toast("Вы покинули матч.");
    }
    return;
  }
  if (name === "friend-request") {
    S.user = (
      await api("/api/friends/request", "POST", { targetId: el.dataset.id })
    ).user;
    toast("Заявка отправлена.");
    return;
  }
  if (name === "friend-accept" || name === "friend-decline") {
    S.user = (
      await api("/api/friends/respond", "POST", {
        requesterId: el.dataset.id,
        accept: name === "friend-accept",
      })
    ).user;
    friends();
    return;
  }
  if (name === "friend-remove") {
    if (!confirm("Удалить игрока из друзей?")) return;
    S.user = (
      await api("/api/friends/" + encodeURIComponent(el.dataset.id), "DELETE")
    ).user;
    friends();
  }
}
document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-action]");
  if (!el || el.disabled) return;
  const name = el.dataset.action;
  const disable = [
    "queue-join",
    "queue-cancel",
    "invite",
    "invite-accept",
    "invite-decline",
    "invite-cancel",
    "friend-request",
    "friend-accept",
    "friend-decline",
    "ready-round",
    "dismiss-match",
    "solo-answer",
    "solo-next",
    "leave-match",
    "bot-start",
  ].includes(name);
  if (disable) el.disabled = true;
  try {
    await action(name, el);
  } catch (err) {
    toast(err.message);
  } finally {
    if (disable && el.isConnected) el.disabled = false;
  }
});
document.addEventListener("submit", (e) => {
  if (
    e.target.matches(
      "#authForm,#profileForm,#compareForm,#answerForm,#friendSearchForm",
    )
  ) {
    e.preventDefault();
    submitForm(e.target);
  }
});
document.addEventListener("keydown", (e) => {
  const tab = e.target.closest("[role=tab]");
  if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
    return;
  e.preventDefault();
  const keys = ["cards", "chart", "map"];
  let i = keys.indexOf(S.compareTab);
  i =
    e.key === "Home"
      ? 0
      : e.key === "End"
        ? 2
        : (i + (e.key === "ArrowRight" ? 1 : 2)) % 3;
  S.compareTab = keys[i];
  render();
  $("tab-" + S.compareTab).focus();
});
let searchTimer;
document.addEventListener("input", (e) => {
  const el = e.target;
  if (el.id === "answerSlider" || el.id === "answerInput") {
    const m = S.bot || S.match;
    if (!m) return;
    S.draft[m.id + ":" + m.round] = el.value === "" ? 0 : Number(el.value);
    const other = $(el.id === "answerSlider" ? "answerInput" : "answerSlider");
    if (other) other.value = el.value;
  }
  if (el.id === "friendSearch") {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(searchFriends, 300);
  }
});
document.addEventListener("change", (e) => {
  if (e.target.id === "region") {
    S.region = e.target.value;
    render();
  }
  if (e.target.id === "category") {
    S.category = e.target.value;
    render();
  }
});
$("themeBtn").addEventListener("click", () => UX.toggleTheme());
$("soundBtn").addEventListener("click", () => {
  UX.toggleSound();
  toast(
    UX.prefs.sound
      ? "Звуки включены · только в активной вкладке"
      : "Звуки выключены",
  );
});
$("preferencesBtn").innerHTML = UX.icon("settings");
$("preferencesBtn").addEventListener("click", () =>
  modal("Твоя атмосфера", UX.settings()),
);
$("accountBtn").addEventListener("click", () => openAccount());
$("aboutBtn").addEventListener("click", about);
$("modalClose").addEventListener("click", () => $("modal").close());
$("modal").addEventListener("click", (e) => {
  if (e.target === $("modal")) {
    const r = $("modal").getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      $("modal").close();
  }
});
$("modal").addEventListener("close", () => {
  if (lastFocus?.isConnected) lastFocus.focus();
});
window.addEventListener("hashchange", () => {
  if (location.hash.startsWith("#compare?")) S.compare = null;
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
});
window.addEventListener("online", () => {
  if (S.user) connect();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    if (S.user) connect();
    sendSync();
    tick();
  }
});
setInterval(tick, 200);
setInterval(() => {
  if (S.user && S.ws?.readyState === 1) sendSync();
}, 20000);
async function boot() {
  try {
    const [config, dataset, categories, me, lb] = await Promise.all([
      api("/api/config"),
      api("/cities.json"),
      api("/categories.json"),
      api("/api/me"),
      api("/api/leaderboard"),
    ]);
    S.config = config;
    S.dataset = dataset;
    S.cities = dataset.cities;
    S.categories = categories;
    S.user = me.user;
    S.leaderboard = lb.rows;
    S.net = "offline";
    render();
    if (S.user) connect();
  } catch (e) {
    $("main").innerHTML =
      `<div class="panel"><h1>Не удалось подключиться</h1><p>${esc(e.message)}</p><p class="muted">Сайт нужно запускать как Node.js Web Service, а не как статическую страницу.</p><button class="btn" id="bootRetry">Повторить →</button></div>`;
    $("bootRetry").addEventListener("click", boot);
  }
}
boot();
