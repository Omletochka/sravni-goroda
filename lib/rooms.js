"use strict";
const G = require("./game");
const regions = [...new Set(G.cities.map((c) => c.region))].sort();
const categoryKeys = G.categories.map((c) => c.key);
const choices = Object.freeze({
  roundSec: [15, 25, 40],
  targetScore: [5, 10, 15],
});
function validateSettings(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    G.fail("Выберите настройки комнаты.");
  if (
    Object.keys(value).some(
      (k) => !["categories", "regions", "roundSec", "targetScore"].includes(k),
    )
  )
    G.fail("Неизвестная настройка комнаты.");
  function selection(key, allowed) {
    const items = value[key];
    if (
      !Array.isArray(items) ||
      items.length < 1 ||
      items.length > allowed.length ||
      items.some((k) => typeof k !== "string" || !allowed.includes(k)) ||
      new Set(items).size !== items.length
    )
      G.fail(
        key === "categories"
          ? "Выберите хотя бы одну доступную категорию без повторов."
          : "Выберите хотя бы один доступный регион без повторов.",
      );
    return allowed.filter((k) => items.includes(k));
  }
  const categories = selection("categories", categoryKeys),
    selectedRegions = selection("regions", regions);
  if (!choices.roundSec.includes(value.roundSec))
    G.fail("Время раунда: 15, 25 или 40 секунд.");
  if (!choices.targetScore.includes(value.targetScore))
    G.fail("Матч до 5, 10 или 15 очков.");
  for (const key of categories)
    if (
      !G.cities.some(
        (c) => selectedRegions.includes(c.region) && G.hasVal(c, key),
      )
    )
      G.fail("Для выбранных категорий и регионов недостаточно данных.");
  return {
    categories,
    regions: selectedRegions,
    roundSec: value.roundSec,
    targetScore: value.targetScore,
    maxRounds: 30,
  };
}
function archiveMatch(state, m) {
  if (m.phase !== "finished" || m.historyRecorded) return;
  for (const uid of m.players) {
    const u = state.users[uid];
    if (!u) continue;
    u.matchHistory ??= [];
    if (u.matchHistory.some((h) => h.id === m.id)) continue;
    const opponent = m.players.find((id) => id !== uid);
    u.matchHistory.push({
      id: m.id,
      finishedAt: m.finishedAt,
      startedAt: m.createdAt,
      opponent: {
        id: opponent,
        nickname: state.users[opponent]?.nickname || "Игрок",
      },
      myScore: m.scores[uid] || 0,
      opponentScore: m.scores[opponent] || 0,
      outcome: !m.winnerId ? "draw" : m.winnerId === uid ? "win" : "loss",
      reason: m.endReason,
      rounds: m.round,
      source: m.source || "standard",
      settings: structuredClone(G.settingsFor(m)),
    });
    u.matchHistory.sort(
      (a, b) => b.finishedAt - a.finishedAt || b.id.localeCompare(a.id),
    );
    u.matchHistory = u.matchHistory.slice(0, 50);
  }
  m.historyRecorded = true;
}
module.exports = {
  regions,
  categoryKeys,
  choices,
  validateSettings,
  archiveMatch,
};
