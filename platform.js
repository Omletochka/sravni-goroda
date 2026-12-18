(function() {
  var STORAGE_KEY = 'sravni_platform_v1';
  var SESSION_KEY = 'sravni_session_uid_v1';
  var LEGACY_BEST_KEY = 'sravni_best_streak';

  var FORBIDDEN_WORDS = [
    'admin', 'moderator', 'root', 'хуй', 'пизд', 'ебан', 'бля', 'сука', 'мудак',
    'долбо', 'гандон', 'шлюх', 'наци', 'фаши', 'гитлер', 'слово_запрет'
  ];

  var CATEGORY_PROMPTS = {
    avgLevels: 'Введите среднюю этажность зданий в этом городе',
    foodPlaces: 'Введите число кафе и ресторанов в этом городе',
    worship: 'Введите число церквей и других храмов в этом городе',
    monuments: 'Введите число памятников и мемориалов в этом городе',
    museums: 'Введите число музеев в этом городе',
    galleries: 'Введите число галерей в этом городе',
    theatres: 'Введите число театров в этом городе',
    libraries: 'Введите число библиотек в этом городе',
    parkShare: 'Введите долю парков и садов (%) в этом городе',
    lakes: 'Введите число озёр в этом городе',
    ponds: 'Введите число прудов в этом городе',
    pools: 'Введите число бассейнов в этом городе',
    bridges: 'Введите число мостов в этом городе',
    beachKm: 'Введите протяжённость пляжей (км) в этом городе',
    cycleKm: 'Введите протяженность велодорожек (км)',
    universities: 'Введите число университетов в этом городе'
  };

  var CATEGORY_SCALES = {"avgLevels": 100, "foodPlaces": 300, "worship": 120, "monuments": 170, "museums": 100, "galleries": 100, "theatres": 100, "libraries": 100, "parkShare": 100, "lakes": 100, "ponds": 100, "pools": 120, "bridges": 350, "beachKm": 100, "cycleKm": 260, "universities": 100};

  function hashStr(s) {
    var str = String(s || '');
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'h_' + (h >>> 0).toString(16);
  }

  function seedState() {
    var legacyBest = 0;
    try { legacyBest = Number(window.localStorage.getItem(LEGACY_BEST_KEY) || 0) || 0; } catch (e) {}

    return {
      users: [],
      legacyBestDuel: legacyBest
    };
  }

  function loadState() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) { var f = seedState(); saveState(f); return f; }
      var p = JSON.parse(raw);
      if (!p || !Array.isArray(p.users)) { var f2 = seedState(); saveState(f2); return f2; }
      // Remove legacy demonstration profiles: leaderboard and friend search contain real registrations only.
      var demoIds = ['u_roma','u_masha','u_atlas','u_compass','u_meridian','u_delta'];
      var before = p.users.length;
      p.users = p.users.filter(function(u) { return demoIds.indexOf(u.id) === -1 && u.provider !== 'google'; });
      // Deduplicate by lowercase nickname, keeping highest streak
      var seenNick = {};
      var deduped = [];
      for (var di = 0; di < p.users.length; di++) {
        var du = p.users[di];
        var dk = String(du.nickname || '').trim().toLowerCase();
        if (!dk) continue;
        if (seenNick[dk] === undefined) {
          seenNick[dk] = deduped.length;
          deduped.push(du);
        } else {
          var prev = deduped[seenNick[dk]];
          if ((du.bestDuelStreak || 0) > (prev.bestDuelStreak || 0)) {
            deduped[seenNick[dk]] = du;
          }
        }
      }
      if (deduped.length !== p.users.length) { p.users = deduped; saveState(p); }
      if (p.users.length !== before) saveState(p);
      return p;
    } catch (e) { return seedState(); }
  }

  function saveState(state) {
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
  }

  function getSessionUid() {
    try { return window.localStorage.getItem(SESSION_KEY) || ''; } catch (e) { return ''; }
  }

  function setSessionUid(uid) {
    try {
      if (uid) window.localStorage.setItem(SESSION_KEY, uid);
      else window.localStorage.removeItem(SESSION_KEY);
    } catch (e) {}
  }

  function getCurrentUser() {
    var uid = getSessionUid();
    if (!uid) return null;
    var st = loadState();
    for (var i = 0; i < st.users.length; i++) if (st.users[i].id === uid) return st.users[i];
    return null;
  }

  function validateNickname(nick, ignoreUserId) {
    var clean = String(nick || '').trim();
    if (clean.length < 3 || clean.length > 20) return { ok: false, error: 'Ник должен быть от 3 до 20 символов.' };
    if (!/^[a-zA-Zа-яА-ЯёЁ0-9_-]+$/.test(clean)) return { ok: false, error: 'Разрешены только буквы, цифры, «_» и «-».' };
    var low = clean.toLowerCase();
    for (var i = 0; i < FORBIDDEN_WORDS.length; i++) {
      if (low.indexOf(FORBIDDEN_WORDS[i]) !== -1) return { ok: false, error: 'Ник содержит запрещённое слово.' };
    }
    var st = loadState();
    for (var j = 0; j < st.users.length; j++) {
      var u = st.users[j];
      if (ignoreUserId && u.id === ignoreUserId) continue;
      if (String(u.nickname || '').toLowerCase() === low) return { ok: false, error: 'Этот ник уже занят другим игроком.' };
    }
    return { ok: true, value: clean };
  }

  function registerAccount(login, password, nickname) {
    var cleanLogin = String(login || '').trim().toLowerCase();
    var pass = String(password || '');
    if (cleanLogin.length < 3 || !/^[a-zA-Z0-9_.-]+$/.test(cleanLogin)) return { ok: false, error: 'Логин должен быть от 3 символов.' };
    if (pass.length < 4) return { ok: false, error: 'Пароль должен быть не короче 4 символов.' };
    var nickCheck = validateNickname(nickname, null);
    if (!nickCheck.ok) return nickCheck;
    var st = loadState();
    for (var i = 0; i < st.users.length; i++) {
      if (st.users[i].login.toLowerCase() === cleanLogin) return { ok: false, error: 'Такой логин уже зарегистрирован.' };
    }
    var legacyBest = 0;
    try { legacyBest = Number(window.localStorage.getItem(LEGACY_BEST_KEY) || 0) || 0; } catch (e) {}
    var newUser = {
      id: 'u_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      login: cleanLogin,
      passHash: hashStr(pass),
      nickname: nickCheck.value,
      provider: 'local',
      bestDuelStreak: 0,
      friends: [],
      incomingRequests: [],
      outgoingRequests: [],
      onlineSearchingCoop: false,
      coopInvite: null
    };
    st.users.push(newUser);
    saveState(st);
    setSessionUid(newUser.id);
    sendNet({ type: 'auth_register', login: cleanLogin, password: pass, nickname: nickCheck.value });
    return { ok: true, user: newUser };
  }

  function loginAccount(login, password) {
    var cleanLogin = String(login || '').trim().toLowerCase();
    var passHash = hashStr(password || '');
    var st = loadState();
    for (var i = 0; i < st.users.length; i++) {
      var u = st.users[i];
      if (u.login.toLowerCase() === cleanLogin && u.passHash === passHash) {
        setSessionUid(u.id);
        sendNet({ type: 'auth_login', login: cleanLogin, password: password || '' });
        return { ok: true, user: u };
      }
    }
    return { ok: false, error: 'Неверный логин или пароль.' };
  }

  function logoutAccount() {
    var st = loadState();
    var uid = getSessionUid();
    for (var i = 0; i < st.users.length; i++) if (st.users[i].id === uid) st.users[i].onlineSearchingCoop = false;
    saveState(st);
    setSessionUid('');
  }

  function updateProfile(newNick, newLogin, newPassword) {
    var user = getCurrentUser();
    if (!user) return { ok: false, error: 'Войдите в аккаунт.' };
    var nickCheck = validateNickname(newNick, user.id);
    if (!nickCheck.ok) return nickCheck;
    var cleanLogin = String(newLogin || user.login).trim().toLowerCase();
    if (cleanLogin.length < 3 || !/^[a-zA-Z0-9_.-]+$/.test(cleanLogin)) return { ok: false, error: 'Некорректный логин.' };
    var st = loadState();
    for (var i = 0; i < st.users.length; i++) {
      if (st.users[i].id !== user.id && st.users[i].login.toLowerCase() === cleanLogin) return { ok: false, error: 'Этот логин уже используется.' };
    }
    for (var j = 0; j < st.users.length; j++) {
      if (st.users[j].id === user.id) {
        st.users[j].nickname = nickCheck.value;
        st.users[j].login = cleanLogin;
        
        break;
      }
    }
    saveState(st);
    sendNet({ type: 'profile_update', nickname: nickCheck.value, login: cleanLogin, password: newPassword || '' });
    return { ok: true };
  }

  function searchUsersByNick(query) {
    var q = String(query || '').trim().toLowerCase();
    var cur = getCurrentUser();
    var st = loadState();
    var out = [];
    for (var i = 0; i < st.users.length; i++) {
      var u = st.users[i];
      if (cur && u.id === cur.id) continue;
      if (!q || String(u.nickname || '').toLowerCase().indexOf(q) !== -1) {
        out.push({ id: u.id, nickname: u.nickname, bestDuelStreak: u.bestDuelStreak || 0 });
      }
    }
    sendNet({ type: 'friend_search', query: q });
    return out.slice(0, 12);
  }

  function sendFriendRequest(targetUserId) {
    var cur = getCurrentUser();
    if (!cur) return { ok: false, error: 'Нужен аккаунт.' };
    if (cur.id === targetUserId) return { ok: false, error: 'Нельзя добавить себя.' };
    sendNet({ type: 'friend_request', targetId: targetUserId });
    var st = loadState();
    var me = null, them = null;
    for (var i = 0; i < st.users.length; i++) {
      if (st.users[i].id === cur.id) me = st.users[i];
      if (st.users[i].id === targetUserId) them = st.users[i];
    }
    if (!me || !them) return { ok: false, error: 'Игрок не найден.' };
    if (me.friends.indexOf(them.id) !== -1) return { ok: false, error: 'Уже в друзьях.' };
    if (them.incomingRequests.indexOf(me.id) !== -1) return { ok: false, error: 'Запрос уже отправлен.' };
    them.incomingRequests.push(me.id);
    if (me.outgoingRequests.indexOf(them.id) === -1) me.outgoingRequests.push(them.id);
    saveState(st);
    return { ok: true };
  }

  function respondFriendRequest(requesterId, accept) {
    var cur = getCurrentUser();
    if (!cur) return { ok: false, error: 'Нужен аккаунт.' };
    var st = loadState();
    var me = null, them = null;
    for (var i = 0; i < st.users.length; i++) {
      if (st.users[i].id === cur.id) me = st.users[i];
      if (st.users[i].id === requesterId) them = st.users[i];
    }
    if (!me || !them) return { ok: false, error: 'Пользователь не найден.' };
    me.incomingRequests = me.incomingRequests.filter(function(id) { return id !== requesterId; });
    them.outgoingRequests = them.outgoingRequests.filter(function(id) { return id !== me.id; });
    if (accept) {
      if (me.friends.indexOf(them.id) === -1) me.friends.push(them.id);
      if (them.friends.indexOf(me.id) === -1) them.friends.push(me.id);
    }
    saveState(st);
    sendNet({ type: 'friend_respond', requesterId: requesterId, accept: !!accept });
    return { ok: true };
  }

  function getUserById(uid) {
    var st = loadState();
    for (var i = 0; i < st.users.length; i++) if (st.users[i].id === uid) return st.users[i];
    return null;
  }

  function recordDuelStreak(currentStreak) {
    var val = Number(currentStreak || 0) || 0;
    var st = loadState();
    
    var cur = getCurrentUser();
    if (cur) {
      for (var i = 0; i < st.users.length; i++) {
        if (st.users[i].id === cur.id && val > (st.users[i].bestDuelStreak || 0)) {
          st.users[i].bestDuelStreak = val;
        }
      }
    }
    saveState(st);
    sendNet({ type: 'duel_streak', streak: val });
  }

  function getLeaderboardTop10() {
    var st = loadState();
    var byNick = {};
    for (var i = 0; i < st.users.length; i++) {
      var u = st.users[i];
      if (!u || !u.nickname) continue;
      var k = String(u.nickname).trim().toLowerCase();
      if (!byNick[k] || (u.bestDuelStreak || 0) > (byNick[k].bestDuelStreak || 0)) {
        byNick[k] = u;
      }
    }
    return Object.keys(byNick).map(function(k) { return byNick[k]; })
      .sort(function(a, b) { return (b.bestDuelStreak || 0) - (a.bestDuelStreak || 0); })
      .slice(0, 10);
  }

  function setSearchingCoop(flag) {
    var cur = getCurrentUser();
    if (!cur) return;
    var st = loadState();
    for (var i = 0; i < st.users.length; i++) if (st.users[i].id === cur.id) st.users[i].onlineSearchingCoop = !!flag;
    saveState(st);
  }

  function findRandomCoopOpponent() {
    var cur = getCurrentUser();
    if (!cur) return null;
    var st = loadState();
    for (var i = 0; i < st.users.length; i++) {
      var u = st.users[i];
      if (u.id !== cur.id && u.onlineSearchingCoop) return { id: u.id, nickname: u.nickname, isBot: false };
    }
    return null;
  }

  function sendCoopInvite(friendId) {
    var cur = getCurrentUser();
    if (!cur) return { ok: false, error: 'Войдите в аккаунт.' };
    var st = loadState();
    var target = null;
    for (var i = 0; i < st.users.length; i++) if (st.users[i].id === friendId) target = st.users[i];
    if (!target) return { ok: false, error: 'Друг не найден.' };
    target.coopInvite = { fromId: cur.id, fromNick: cur.nickname, createdAt: Date.now() };
    saveState(st);
    return { ok: true, target: target };
  }

  function clearCoopInvite() {
    var cur = getCurrentUser();
    if (!cur) return;
    var st = loadState();
    for (var i = 0; i < st.users.length; i++) if (st.users[i].id === cur.id) st.users[i].coopInvite = null;
    saveState(st);
  }

  function getCategoryPrompt(catObj) {
    if (catObj && catObj.key && CATEGORY_PROMPTS[catObj.key]) return CATEGORY_PROMPTS[catObj.key];
    return 'Введите значение показателя «' + (catObj ? catObj.label : '') + '»';
  }

  function getCategoryMaxScale(catKey) {
    return CATEGORY_SCALES[catKey] || 100;
  }

  
  var ws = null;
  var wsConnected = false;
  var listeners = {};
  var onlineUsersCache = [];

  function onNet(ev, fn) {
    if (!listeners[ev]) listeners[ev] = [];
    listeners[ev].push(fn);
  }
  function emitNet(ev, data) {
    var arr = listeners[ev] || [];
    for (var i = 0; i < arr.length; i++) arr[i](data);
  }

  function connectRealtime() {
    if (typeof window === 'undefined' || !window.location) return;
    var proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    if (!window.location.host || window.location.protocol === 'file:') return;
    try {
      ws = new WebSocket(proto + '//' + window.location.host);
      ws.onopen = function() {
        wsConnected = true;
        var cur = getCurrentUser();
        if (cur) ws.send(JSON.stringify({ type: 'auth_resume', userId: cur.id }));
        emitNet('connected', true);
      };
      ws.onmessage = function(e) {
        var msg = null;
        try { msg = JSON.parse(e.data); } catch (err) { return; }
        if (!msg || !msg.type) return;
        if (msg.type === 'auth_ok' && msg.user) {
          var st = loadState();
          var found = false;
          for (var i = 0; i < st.users.length; i++) {
            if (st.users[i].id === msg.user.id) { st.users[i] = msg.user; found = true; break; }
          }
          if (!found) st.users.push(msg.user);
          saveState(st);
          setSessionUid(msg.user.id);
        }
        if (msg.type === 'leaderboard' && Array.isArray(msg.rows)) {
          var stLb = loadState();
          msg.rows.forEach(function(r) {
            var idx = stLb.users.findIndex(function(u) { return u.id === r.id; });
            if (idx === -1) {
              stLb.users.push({ id: r.id, login: r.nickname, passHash: '', nickname: r.nickname, provider: 'local', bestDuelStreak: r.bestDuelStreak || 0, friends: [], incomingRequests: [], outgoingRequests: [] });
            } else {
              stLb.users[idx].nickname = r.nickname;
              stLb.users[idx].bestDuelStreak = r.bestDuelStreak || 0;
            }
          });
          saveState(stLb);
        }
        if (msg.type === 'friend_search_result' && Array.isArray(msg.users)) {
          var stFr = loadState();
          msg.users.forEach(function(r) {
            var idx = stFr.users.findIndex(function(u) { return u.id === r.id; });
            if (idx === -1) {
              stFr.users.push({ id: r.id, login: r.nickname, passHash: '', nickname: r.nickname, provider: 'local', bestDuelStreak: r.bestDuelStreak || 0, friends: [], incomingRequests: [], outgoingRequests: [] });
            } else {
              stFr.users[idx].nickname = r.nickname;
              stFr.users[idx].bestDuelStreak = r.bestDuelStreak || 0;
            }
          });
          saveState(stFr);
        }
        if (msg.type === 'online_users' && Array.isArray(msg.users)) {
          onlineUsersCache = msg.users;
        }
        if (msg.type === 'auth_ok' && Array.isArray(msg.onlineUsers)) {
          onlineUsersCache = msg.onlineUsers;
        }
        emitNet(msg.type, msg);
      };
      ws.onclose = function() {
        wsConnected = false;
        emitNet('connected', false);
        setTimeout(connectRealtime, 3000);
      };
    } catch (e) {}
  }

  function sendNet(obj) {
    if (ws && wsConnected && ws.readyState === 1) {
      ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  connectRealtime();

  window.PlatformAuth = {
    isRealtimeConnected: function() { return wsConnected; },
    onNet: onNet,
    sendNet: sendNet,
    getOnlineUsers: function() { return onlineUsersCache.slice(); },
    loadState: loadState, saveState: saveState, getCurrentUser: getCurrentUser,
    validateNickname: validateNickname, registerAccount: registerAccount,
    loginAccount: loginAccount, logoutAccount: logoutAccount,
    updateProfile: updateProfile, searchUsersByNick: searchUsersByNick,
    sendFriendRequest: sendFriendRequest, respondFriendRequest: respondFriendRequest,
    getUserById: getUserById, recordDuelStreak: recordDuelStreak,
    getLeaderboardTop10: getLeaderboardTop10, setSearchingCoop: setSearchingCoop,
    findRandomCoopOpponent: findRandomCoopOpponent, sendCoopInvite: sendCoopInvite,
    clearCoopInvite: clearCoopInvite, getCategoryPrompt: getCategoryPrompt,
    getCategoryMaxScale: getCategoryMaxScale
  };
})();
