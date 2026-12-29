"use strict";
/* Lightweight local UI feedback. Never controls a server clock, score or phase. */
window.UX = (() => {
  const paths = {
    globe:
      '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18M5 6.5h14M5 17.5h14"/>',
    compare: '<path d="M4 7h15m-4-4 4 4-4 4M20 17H5m4-4-4 4 4 4"/>',
    play: '<path d="m9 5 11 7-11 7z"/>',
    users:
      '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6m3 10v-3a6 6 0 0 0-2-4"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
    moon: '<path d="M20.5 13A9 9 0 0 1 11 3.5 9 9 0 1 0 20.5 13Z"/>',
    sound:
      '<path d="M11 4 6 8H3v8h3l5 4ZM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
    mute: '<path d="M11 4 6 8H3v8h3l5 4ZM16 9l6 6m0-6-6 6"/>',
    settings:
      '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
    arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
    pin: '<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2.5"/>',
    trophy:
      '<path d="M8 3h8v6a4 4 0 0 1-8 0ZM8 5H4v3a4 4 0 0 0 5 4m7-7h4v3a4 4 0 0 1-5 4M12 13v7m-4 1h8"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
    compass:
      '<circle cx="12" cy="12" r="9"/><path d="m16 8-2.5 5.5L8 16l2.5-5.5Z"/>',
    metric: '<path d="M4 20V10m8 10V4m8 16v-7M2 20h20"/>',
    landmark: '<path d="m3 8 9-5 9 5ZM5 10v8m7-8v8m7-8v8M3 21h18"/>',
    leaf: '<path d="M20 3c-9-1-16 3-16 10a7 7 0 0 0 7 7c7 0 10-8 9-17ZM4 21 16 9"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    shuffle:
      '<path d="M3 6h3c5 0 7 12 12 12h3m-4-4 4 4-4 4M3 18h3c2 0 3-2 5-5m2-2c2-3 3-5 5-5h3m-4-4 4 4-4 4"/>',
    link: '<path d="m10 14 4-4m-5 7-2 2a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m0 8a4 4 0 0 0 6 0l5-5a4 4 0 0 0-6-6l-2 2"/>',
    map: '<path d="m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16m6-14v16"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  };
  const icon = (n) =>
    `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[n] || paths.compass}</svg>`;
  const ownerKey = "sg.audioOwner.v3",
    tabId = String(Date.now()) + "-" + Math.random().toString(36).slice(2);
  function claimAudio() {
    if (document.hidden || !document.hasFocus()) return;
    try {
      localStorage.setItem(ownerKey, JSON.stringify({ id: tabId }));
    } catch {}
  }
  function ownsAudio() {
    try {
      const v = JSON.parse(localStorage.getItem(ownerKey) || "null");
      return !v || v.id === tabId;
    } catch {
      return true;
    }
  }
  const key = "sg.preferences.v3.1";
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(key) || "{}");
  } catch {}
  let previousPrefs = {};
  try {
    previousPrefs = JSON.parse(
      localStorage.getItem("sg.preferences.v3") || "{}",
    );
  } catch {}
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) saved = {};
  if (
    !previousPrefs ||
    typeof previousPrefs !== "object" ||
    Array.isArray(previousPrefs)
  )
    previousPrefs = {};
  if (!Number.isFinite(saved.volume) && Number.isFinite(previousPrefs.volume))
    saved.volume = previousPrefs.volume;
  if (saved.motion === undefined && previousPrefs.motion)
    saved.motion = previousPrefs.motion;
  const prefs = {
    theme: ["light", "dark", "system"].includes(saved.theme)
      ? saved.theme
      : "dark",
    sound: saved.sound !== false,
    volume: Number.isFinite(saved.volume)
      ? Math.max(0, Math.min(0.65, saved.volume))
      : 0.25,
    motion: saved.motion === "reduced" ? "reduced" : "system",
  };
  const darkQuery = matchMedia("(prefers-color-scheme: dark)"),
    motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
  let audio,
    unlocked = false,
    previous = null,
    pending = null,
    startPending = null,
    restoreAt = 0,
    lastInvite = new Set(),
    voiceCount = 0;
  const activeVoices = new Set();
  const played = new Set(),
    animated = new Set();
  function storageSave() {
    try {
      localStorage.setItem(key, JSON.stringify(prefs));
    } catch {}
  }
  function apply() {
    const dark =
      prefs.theme === "dark" || (prefs.theme === "system" && darkQuery.matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.documentElement.dataset.motion = reduced() ? "reduced" : "full";
    document
      .querySelector("meta[name=theme-color]")
      ?.setAttribute("content", dark ? "#101521" : "#f5f6fa");
    const t = document.getElementById("themeBtn");
    if (t) {
      t.innerHTML = icon(dark ? "sun" : "moon");
      t.setAttribute(
        "aria-label",
        dark ? "Включить светлую тему" : "Включить тёмную тему",
      );
      t.title = t.getAttribute("aria-label");
      t.setAttribute("aria-pressed", String(dark));
    }
    const b = document.getElementById("soundBtn");
    if (b) {
      b.innerHTML = icon(prefs.sound ? "sound" : "mute");
      b.setAttribute(
        "aria-label",
        prefs.sound ? "Выключить звук" : "Включить звук",
      );
      b.title = b.getAttribute("aria-label");
      b.setAttribute("aria-pressed", String(prefs.sound));
    }
    if (!prefs.sound) stopAudio();
  }
  function reduced() {
    return prefs.motion === "reduced" || motionQuery.matches;
  }
  function set(name, value) {
    if (name === "volume")
      value = Math.max(0, Math.min(0.65, Number(value) || 0));
    prefs[name] = value;
    storageSave();
    apply();
  }
  function stopAudio() {
    for (const osc of activeVoices) {
      try {
        osc.stop();
      } catch {}
    }
    activeVoices.clear();
    if (audio && audio.state === "running") audio.suspend().catch(() => {});
  }
  function unlock(event) {
    if (event || !unlocked) claimAudio();
    unlocked = true;
    if (prefs.sound) {
      try {
        audio =
          audio || new (window.AudioContext || window.webkitAudioContext)();
        if (audio.state === "suspended") audio.resume().catch(() => {});
      } catch {}
    }
  }
  function audible() {
    return (
      prefs.sound &&
      prefs.volume > 0 &&
      unlocked &&
      !document.hidden &&
      document.hasFocus() &&
      ownsAudio()
    );
  }
  const notes = {
    found: [
      [392, 0, 0.09],
      [523, 0.11, 0.16],
    ],
    start: [[523, 0, 0.11]],
    accept: [[740, 0, 0.055]],
    tick: [[440, 0, 0.045]],
    win: [
      [523, 0, 0.12],
      [659, 0.07, 0.15],
      [784, 0.15, 0.2],
    ],
    lose: [
      [330, 0, 0.13],
      [294, 0.13, 0.16],
    ],
    draw: [
      [392, 0, 0.1],
      [392, 0.14, 0.12],
    ],
    final: [
      [392, 0, 0.13],
      [523, 0.13, 0.15],
      [659, 0.26, 0.18],
      [784, 0.42, 0.42],
    ],
    invite: [
      [587, 0, 0.1],
      [740, 0.15, 0.15],
    ],
  };
  function play(name) {
    if (!audible()) return false;
    unlock();
    if (!audio || audio.state !== "running" || voiceCount > 12) return false;
    const now = audio.currentTime;
    for (const [f, delay, duration] of notes[name] || notes.accept) {
      const osc = audio.createOscillator(),
        gain = audio.createGain();
      osc.type = "sine";
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0, now + delay);
      gain.gain.linearRampToValueAtTime(
        prefs.volume * 0.24,
        now + delay + 0.012,
      );
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + duration);
      osc.connect(gain);
      gain.connect(audio.destination);
      osc.start(now + delay);
      osc.stop(now + delay + duration + 0.02);
      voiceCount++;
      activeVoices.add(osc);
      osc.onended = () => {
        activeVoices.delete(osc);
        voiceCount = Math.max(0, voiceCount - 1);
        osc.disconnect();
        gain.disconnect();
      };
    }
    return true;
  }
  let detentBuffer = null,
    lastDetent = -Infinity;
  function detent(direction = 1) {
    const time = performance.now();
    if (!audible() || time - lastDetent < 55) return false;
    unlock();
    if (!audio || audio.state !== "running") return false;
    if (!detentBuffer) {
      detentBuffer = audio.createBuffer(
        1,
        Math.ceil(audio.sampleRate * 0.012),
        audio.sampleRate,
      );
      const channel = detentBuffer.getChannelData(0);
      for (let i = 0; i < channel.length; i++)
        channel[i] = (Math.random() * 2 - 1) * (1 - i / channel.length);
    }
    const src = audio.createBufferSource(),
      filter = audio.createBiquadFilter(),
      gain = audio.createGain(),
      t = audio.currentTime;
    src.buffer = detentBuffer;
    src.playbackRate.value = direction < 0 ? 0.94 : 1.06;
    filter.type = "bandpass";
    filter.frequency.value = 1700;
    filter.Q.value = 0.75;
    gain.gain.setValueAtTime(prefs.volume * 0.18, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.017);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(audio.destination);
    src.start(t);
    src.stop(t + 0.02);
    activeVoices.add(src);
    src.onended = () => {
      activeVoices.delete(src);
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
    lastDetent = time;
    return true;
  }
  function once(k, sound) {
    if (played.has(k)) return;
    played.add(k);
    if (played.size > 500) {
      const first = played.values().next().value;
      played.delete(first);
    }
    play(sound);
  }
  function sync(m, uid, restored = false) {
    if (restored) {
      pending = null;
      startPending = null;
      restoreAt = Date.now();
    }
    if (!m) {
      previous = null;
      pending = null;
      return;
    }
    const v = {
      id: m.id,
      round: m.round,
      phase: m.phase,
      myAnswer: m.myAnswer,
    };
    if (!restored) {
      if (!previous || previous.id !== m.id) {
        once(m.id + ":found", "found");
        startPending = m.id;
      } else if (m.round !== previous.round) {
        startPending = m.id + ":" + m.round;
      }
      if (previous?.id === m.id && previous.round === m.round) {
        if (
          previous.myAnswer == null &&
          m.myAnswer != null &&
          m.phase === "round"
        )
          once(m.id + ":" + m.round + ":answer", "accept");
        if (previous.phase === "round" && m.phase !== "round") {
          pending = m.id + ":" + m.round;
          const winner =
            m.phase === "finished" ? m.winnerId : m.result?.winnerId;
          once(
            pending + ":result",
            winner === uid
              ? m.phase === "finished"
                ? "final"
                : "win"
              : winner
                ? "lose"
                : "draw",
          );
        }
      }
    }
    previous = v;
  }
  function invites(list, restored) {
    const ids = new Set(list.map((i) => i.id));
    if (!restored && [...ids].some((id) => !lastInvite.has(id))) play("invite");
    lastInvite = ids;
  }
  function decorate(m, uid) {
    if (!m) return;
    const k = m.id + ":" + m.round;
    if (pending === k && !animated.has(k)) {
      animated.add(k);
      pending = null;
      const box = document.querySelector(".result-box");
      if (box && !reduced()) {
        box.classList.add("result-enter");
        document.querySelector(".result-scale")?.classList.add("reveal-scale");
        if (m.result?.winnerId) {
          const score = document.getElementById(
            m.result.winnerId === uid ? "myScore" : "oppScore",
          );
          score?.classList.add("score-bump");
          const point = document.createElement("span");
          point.className = "point-flight";
          point.textContent = "+1";
          point.setAttribute("aria-hidden", "true");
          const start = box.getBoundingClientRect(),
            target = score?.getBoundingClientRect();
          const x = start.left + start.width / 2,
            y = start.top + 50,
            visible = target && target.top >= 0 && target.bottom <= innerHeight;
          point.style.setProperty("--x", x + "px");
          point.style.setProperty("--y", y + "px");
          point.style.setProperty(
            "--dx",
            visible ? target.left + target.width / 2 - x + "px" : "0px",
          );
          point.style.setProperty(
            "--dy",
            visible ? target.top + target.height / 2 - y + "px" : "-65px",
          );
          document.body.append(point);
          setTimeout(() => point.remove(), 1200);
        }
        if (m.phase === "finished" && m.winnerId === uid) {
          const parts = document.createElement("div");
          parts.className = "celebration";
          parts.setAttribute("aria-hidden", "true");
          for (let i = 0; i < 14; i++) {
            const p = document.createElement("i");
            p.style.setProperty("--i", i);
            parts.append(p);
          }
          box.append(parts);
          setTimeout(() => parts.remove(), 1800);
        }
      }
    }
    if (startPending && !animated.has(startPending + ":intro")) {
      animated.add(startPending + ":intro");
      if (!reduced())
        document.querySelector(".scoreboard")?.classList.add("match-intro");
      startPending = null;
    }
  }
  function tick(m, clock, connected = true) {
    if (!m || m.phase !== "round" || !connected || document.hidden) return;
    const pre = clock < m.startAt,
      left = Math.ceil((m.deadline - clock) / 1000),
      k = m.id + ":" + m.round;
    if (!pre && clock - m.startAt < 1000 && Date.now() - restoreAt > 1200)
      once(k + ":start", "start");
    if (!pre && left > 0 && left <= 3 && m.myAnswer == null)
      once(k + ":tick:" + left, "tick");
  }
  function settings() {
    return `<div class="preferences"><p class="muted">Настройте атмосферу под себя. Выбор сохраняется на этом устройстве.</p><fieldset><legend>Оформление</legend><div class="theme-choices">${[
      ["light", "Светлая", "sun"],
      ["dark", "Тёмная", "moon"],
      ["system", "Как в системе", "settings"],
    ]
      .map(
        ([v, t, i]) =>
          `<label class="theme-choice">${icon(i)}<input type="radio" name="themeChoice" value="${v}" ${prefs.theme === v ? "checked" : ""}>${t}</label>`,
      )
      .join(
        "",
      )}</div></fieldset><label class="setting-row" for="soundEnabled"><span><b>Звуки игры</b><small>Короткие сигналы, без фоновой музыки. Только в активной вкладке.</small></span><input id="soundEnabled" type="checkbox" ${prefs.sound ? "checked" : ""}></label><label class="field" for="soundVolume">Громкость · <output id="volumeValue">${Math.round((prefs.volume / 0.65) * 100)}%</output><input id="soundVolume" type="range" min="0" max="65" step="1" value="${Math.round(prefs.volume * 100)}"></label><button class="btn secondary" data-action="sound-preview" ${prefs.sound ? "" : "disabled"}>Послушать сигнал</button><label class="setting-row spaced" for="reduceMotion"><span><b>Меньше движения</b><small>Отключает декоративные анимации. Системная настройка также учитывается.</small></span><input id="reduceMotion" type="checkbox" ${prefs.motion === "reduced" ? "checked" : ""}></label><div class="notice">Звук необязателен: ответы, счёт и все события всегда видны на экране.</div></div>`;
  }
  document.addEventListener("pointerdown", unlock, { passive: true });
  document.addEventListener("keydown", unlock);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopAudio();
      pending = null;
    } else if (prefs.sound && unlocked) unlock();
  });
  window.addEventListener("blur", stopAudio);
  window.addEventListener("focus", () => {
    claimAudio();
    if (unlocked && prefs.sound) unlock();
  });
  window.addEventListener("storage", (e) => {
    if (e.key === ownerKey && !ownsAudio()) stopAudio();
    if (e.key === key) {
      try {
        const p = JSON.parse(e.newValue || "{}");
        for (const k of ["theme", "sound", "volume", "motion"])
          if (k in p) prefs[k] = p[k];
        apply();
      } catch {}
    }
  });
  darkQuery.addEventListener("change", apply);
  motionQuery.addEventListener("change", apply);
  document.addEventListener("change", (e) => {
    if (e.target.name === "themeChoice") set("theme", e.target.value);
    if (e.target.id === "soundEnabled") {
      set("sound", e.target.checked);
      unlock();
      const b = document.querySelector("[data-action=sound-preview]");
      if (b) b.disabled = !prefs.sound;
    }
    if (e.target.id === "reduceMotion")
      set("motion", e.target.checked ? "reduced" : "system");
  });
  document.addEventListener("input", (e) => {
    if (e.target.id === "soundVolume") {
      set("volume", Number(e.target.value) / 100);
      document.getElementById("volumeValue").textContent =
        Math.round((prefs.volume / 0.65) * 100) + "%";
    }
  });
  claimAudio();
  apply();
  return {
    icon,
    prefs,
    set,
    apply,
    play,
    detent,
    unlock,
    reduced,
    sync,
    invites,
    decorate,
    tick,
    settings,
    toggleTheme: () =>
      set(
        "theme",
        document.documentElement.dataset.theme === "dark" ? "light" : "dark",
      ),
    toggleSound: () => {
      set("sound", !prefs.sound);
      unlock();
      if (prefs.sound) play("accept");
    },
  };
})();
