"use strict";
const { randomUUID, randomInt } = require("node:crypto");
const categories = require("../public/categories.json");
const dataset = require("../public/cities.json");
require("../scripts/validate-data").validate(dataset);
const cities = dataset.cities;
const cityMap = new Map(cities.map((c) => [c.id, c]));
function fail(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  throw e;
}
function hasVal(c, key) {
  return (
    c.stats[key] != null && Number.isFinite(c.stats[key]) && c.stats[key] >= 0
  );
}
function metricMax(cat) {
  const max = Math.max(
    ...cities.filter((c) => hasVal(c, cat.key)).map((c) => c.stats[cat.key]),
    1,
  );
  return cat.key === "parkShare"
    ? 100
    : Math.ceil(max * 1.1 * (cat.decimals ? 10 : 1)) / (cat.decimals ? 10 : 1);
}
const ranges = Object.fromEntries(categories.map((c) => [c.key, metricMax(c)]));
function settingsFor(
  m,
  config = { roundMs: 25000, targetScore: 10, maxRounds: 30 },
) {
  return (
    m.settings || {
      categories: categories.map((c) => c.key),
      regions: [...new Set(cities.map((c) => c.region))].sort(),
      roundSec: config.roundMs / 1000,
      targetScore: config.targetScore,
      maxRounds: config.maxRounds || 30,
    }
  );
}
function matchConfig(m, config) {
  const s = settingsFor(m, config);
  return {
    ...config,
    roundMs: s.roundSec * 1000,
    targetScore: s.targetScore,
    maxRounds: s.maxRounds,
  };
}
function question(settings) {
  const pool = settings
    ? categories.filter((c) => settings.categories.includes(c.key))
    : categories;
  const cat = pool[randomInt(pool.length)];
  const eligible = cities.filter(
    (c) =>
      hasVal(c, cat.key) && (!settings || settings.regions.includes(c.region)),
  );
  if (!eligible.length) fail("Нет данных для этой категории.", 503);
  const city = eligible[randomInt(eligible.length)];
  return {
    cityId: city.id,
    catKey: cat.key,
    realVal: city.stats[cat.key],
    min: 0,
    max: ranges[cat.key],
    step: cat.decimals ? 0.1 : 1,
  };
}
function startRound(m, now, config) {
  config = matchConfig(m, config);
  m.round += 1;
  m.phase = "round";
  m.answers = {};
  m.ready = [];
  m.result = null;
  m.question = question(m.settings);
  m.startAt = now + config.countdownMs;
  m.deadline = m.startAt + config.roundMs;
}
function newMatch(ids, now, config, options = {}) {
  if (ids[0] === ids[1]) fail("Нельзя играть против себя.");
  const m = {
    id: randomUUID(),
    players: ids,
    scores: Object.fromEntries(ids.map((id) => [id, 0])),
    round: 0,
    createdAt: now,
    offline: {},
    dismissed: [],
    datasetVersion: dataset.version,
  };
  m.settings = structuredClone(options.settings || settingsFor(m, config));
  m.source = options.source || "standard";
  startRound(m, now, config);
  return m;
}
function finishRound(m, now, config) {
  config = matchConfig(m, config);
  if (m.phase !== "round") return false;
  const [a, b] = m.players,
    va = m.answers[a] ?? null,
    vb = m.answers[b] ?? null;
  let winnerId = null;
  if (va !== null && vb !== null) {
    const da = Math.abs(va - m.question.realVal),
      db = Math.abs(vb - m.question.realVal);
    if (Math.abs(da - db) > 1e-9) winnerId = da < db ? a : b;
  } else if (va !== null) winnerId = a;
  else if (vb !== null) winnerId = b;
  if (winnerId) m.scores[winnerId]++;
  m.phase = "result";
  m.resultAt = now;
  m.result = {
    round: m.round,
    realVal: m.question.realVal,
    answers: { [a]: va, [b]: vb },
    winnerId,
    scores: { ...m.scores },
    reason: "round",
    gameOver: false,
  };
  if (winnerId && m.scores[winnerId] >= config.targetScore)
    finishMatch(m, winnerId, "score", now);
  else if (m.round >= (config.maxRounds || 30))
    finishMatch(
      m,
      m.scores[a] === m.scores[b] ? null : m.scores[a] > m.scores[b] ? a : b,
      "round_limit",
      now,
    );
  return true;
}
function finishMatch(m, winnerId, reason, now) {
  if (m.phase === "finished") return;
  m.phase = "finished";
  m.finishedAt = now;
  m.winnerId = winnerId;
  m.endReason = reason;
  if (!m.result || m.result.round !== m.round)
    m.result = {
      round: m.round,
      answers: {},
      realVal: null,
      scores: { ...m.scores },
    };
  m.result.gameOver = true;
  m.result.matchWinnerId = winnerId;
  m.result.endReason = reason;
}
function answer(m, uid, value, round, now, config) {
  if (!m.players.includes(uid)) fail("Вы не участник этого матча.", 403);
  if (m.phase !== "round" || round !== m.round)
    fail("Раунд уже завершён или изменился.", 409);
  if (now < m.startAt) fail("Дождитесь начала раунда.", 409);
  if (now >= m.deadline) fail("Время ответа истекло.", 409);
  if (Object.hasOwn(m.answers, uid)) fail("Ответ уже принят.", 409);
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < m.question.min ||
    value > m.question.max
  )
    fail("Ответ вне допустимой шкалы.");
  const precision = 1 / m.question.step;
  if (Math.abs(value * precision - Math.round(value * precision)) > 1e-7)
    fail("Недопустимая точность ответа.");
  m.answers[uid] = value;
  if (m.players.every((id) => Object.hasOwn(m.answers, id)))
    finishRound(m, now, config);
}
function view(m, uid, users, config) {
  const city = cityMap.get(m.question.cityId),
    cat = categories.find((c) => c.key === m.question.catKey);
  const settings = settingsFor(m, config);
  return {
    id: m.id,
    phase: m.phase,
    round: m.round,
    targetScore: settings.targetScore,
    roundSec: settings.roundSec,
    maxRounds: settings.maxRounds,
    settings,
    source: m.source || "standard",
    players: m.players.map((id) => ({
      id,
      nickname: users[id]?.nickname || "Игрок",
    })),
    scores: m.scores,
    question: {
      city: { id: city.id, city: city.city, country: city.country },
      category: cat,
      min: m.question.min,
      max: m.question.max,
      step: m.question.step,
    },
    startAt: m.startAt,
    deadline: m.deadline,
    myAnswer: m.answers[uid] ?? null,
    opponentSubmitted: m.players.some(
      (id) => id !== uid && Object.hasOwn(m.answers, id),
    ),
    ready: m.ready,
    offline: m.offline,
    result: m.result,
    winnerId: m.winnerId || null,
    endReason: m.endReason || null,
    datasetVersion: m.datasetVersion,
  };
}
function soloQuestion(previous, now) {
  const available = categories.filter(
    (cat) =>
      new Set(
        cities.filter((c) => hasVal(c, cat.key)).map((c) => c.stats[cat.key]),
      ).size > 1,
  );
  const cat = available[randomInt(available.length)],
    eligible = cities.filter((c) => hasVal(c, cat.key));
  const a = eligible[randomInt(eligible.length)],
    other = eligible.filter(
      (c) => c.id !== a.id && c.stats[cat.key] !== a.stats[cat.key],
    );
  const b = other[randomInt(other.length)];
  return {
    id: randomUUID(),
    pair: [a.id, b.id],
    catKey: cat.key,
    streak: previous?.answered && previous?.correct ? previous.streak : 0,
    answered: false,
    createdAt: now,
    expires: now + 300000,
  };
}
function soloView(q) {
  return {
    id: q.id,
    pair: q.pair.map((id) => {
      const c = cityMap.get(id);
      return { id: c.id, city: c.city, country: c.country };
    }),
    category: categories.find((c) => c.key === q.catKey),
    streak: q.streak,
    answered: q.answered,
    result: q.result || null,
  };
}
module.exports = {
  settingsFor,
  matchConfig,
  fail,
  hasVal,
  categories,
  dataset,
  cities,
  cityMap,
  ranges,
  question,
  newMatch,
  startRound,
  finishRound,
  finishMatch,
  answer,
  view,
  soloQuestion,
  soloView,
};
