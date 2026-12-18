const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

const FORBIDDEN_WORDS = [
  'admin', 'moderator', 'root', 'хуй', 'пизд', 'ебан', 'бля', 'сука', 'мудак',
  'долбо', 'гандон', 'шлюх', 'наци', 'фаши', 'гитлер', 'слово_запрет'
];

function hashPass(p) {
  return crypto.createHash('sha256').update(String(p || '')).digest('hex');
}

function validateNick(nick) {
  const clean = String(nick || '').trim();
  if (clean.length < 3 || clean.length > 20) return { ok: false, error: 'Ник должен быть от 3 до 20 символов.' };
  if (!/^[a-zA-Zа-яА-ЯёЁ0-9_-]+$/.test(clean)) return { ok: false, error: 'Разрешены буквы, цифры, «_» и «-».' };
  const low = clean.toLowerCase();
  if (FORBIDDEN_WORDS.some(w => low.includes(w))) return { ok: false, error: 'Ник содержит запрещённое слово.' };
  return { ok: true, value: clean };
}

// Persistent state file
const DB_FILE = path.join(ROOT, 'server-db.json');
function loadDB() {
  try {
    if (fs.existsSync(DB_FILE)) return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {}
  return {
    users: []
  };
}
let db = loadDB();
const DEMO_IDS = new Set(['u_roma', 'u_masha', 'u_atlas']);
db.users = (db.users || []).filter(u => !DEMO_IDS.has(u.id) && u.provider !== 'google');
function saveDB() {
  try { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8'); } catch (e) {}
}

// Connected WebSocket clients: clientId -> { socket, userId, nick }
const clients = new Map();
const queueRandom = []; // array of clientId
const matches = new Map(); // matchId -> { id, p1, p2, scores: { [uid]: 0 }, round: 0, timer: null, roundData: null, answers: {} }

function sendWS(client, obj) {
  if (!client || !client.socket || client.socket.destroyed) return;
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  try { client.socket.write(Buffer.concat([header, payload])); } catch (e) {}
}

function decodeFrames(buf) {
  const msgs = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const b0 = buf[offset], b1 = buf[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let pos = offset + 2;
    if (payloadLen === 126) {
      if (pos + 2 > buf.length) break;
      payloadLen = buf.readUInt16BE(pos); pos += 2;
    } else if (payloadLen === 127) {
      if (pos + 8 > buf.length) break;
      payloadLen = Number(buf.readBigUInt64BE(pos)); pos += 8;
    }
    const maskLen = masked ? 4 : 0;
    if (pos + maskLen + payloadLen > buf.length) break;
    let mask = null;
    if (masked) { mask = buf.slice(pos, pos + 4); pos += 4; }
    const data = Buffer.from(buf.slice(pos, pos + payloadLen));
    if (masked) {
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
    }
    offset = pos + payloadLen;
    if (opcode === 0x8) { msgs.push({ close: true }); break; }
    if (opcode === 0x1) {
      try { msgs.push({ json: JSON.parse(data.toString('utf8')) }); } catch (e) {}
    }
  }
  return { msgs, rest: buf.slice(offset) };
}

function findClientByUserId(uid) {
  for (const c of clients.values()) {
    if (c.userId === uid) return c;
  }
  return null;
}

function publicLeaderboard() {
  const byNick = new Map();
  for (const u of db.users) {
    if (!u || !u.nickname) continue;
    const k = String(u.nickname).trim().toLowerCase();
    const prev = byNick.get(k);
    if (!prev || (u.bestDuelStreak || 0) > (prev.bestDuelStreak || 0)) {
      byNick.set(k, u);
    }
  }
  return Array.from(byNick.values())
    .sort((a, b) => (b.bestDuelStreak || 0) - (a.bestDuelStreak || 0))
    .slice(0, 10)
    .map(u => ({ id: u.id, nickname: u.nickname, bestDuelStreak: u.bestDuelStreak || 0 }));
}

function publicUser(u) {
  return {
    id: u.id,
    login: u.login,
    nickname: u.nickname,
    provider: u.provider || 'local',
    bestDuelStreak: u.bestDuelStreak || 0,
    friends: u.friends || [],
    incomingRequests: u.incomingRequests || [],
    outgoingRequests: u.outgoingRequests || []
  };
}

function getOnlineUsers() {
  const seen = new Map();
  for (const c of clients.values()) {
    if (!c.userId) continue;
    const u = db.users.find(x => x.id === c.userId);
    if (!u) continue;
    seen.set(u.id, { id: u.id, nickname: u.nickname, bestDuelStreak: u.bestDuelStreak || 0 });
  }
  return Array.from(seen.values());
}

function broadcastOnlineUsers() {
  const list = getOnlineUsers();
  for (const c of clients.values()) sendWS(c, { type: 'online_users', users: list });
}

function broadcastLeaderboard() {
  const lb = publicLeaderboard();
  for (const c of clients.values()) sendWS(c, { type: 'leaderboard', rows: lb });
}

function startCoopRound(match) {
  if (match.timer) clearTimeout(match.timer);
  match.round += 1;
  match.answers = {};
  const roundPayload = {
    type: 'coop_round',
    matchId: match.id,
    round: match.round,
    durationSec: 25,
    seed: Math.floor(Math.random() * 1e9),
    cityIdx: Math.floor(Math.random() * 255),
    catIdx: Math.floor(Math.random() * 16)
  };
  match.roundData = roundPayload;
  const c1 = findClientByUserId(match.p1.id);
  const c2 = findClientByUserId(match.p2.id);
  sendWS(c1, roundPayload);
  sendWS(c2, roundPayload);
  match.timer = setTimeout(() => finishCoopRound(match), 25500);
}

function finishCoopRound(match) {
  if (!matches.has(match.id)) return;
  if (match.timer) { clearTimeout(match.timer); match.timer = null; }
  const a1 = match.answers[match.p1.id];
  const a2 = match.answers[match.p2.id];
  const realVal = Number(match.roundData && match.roundData.realVal != null ? match.roundData.realVal : 0);
  const v1 = a1 != null ? Number(a1) : null;
  const v2 = a2 != null ? Number(a2) : null;

  let winnerId = null;
  if (v1 != null && v2 != null) {
    const d1 = Math.abs(v1 - realVal);
    const d2 = Math.abs(v2 - realVal);
    if (d1 < d2) winnerId = match.p1.id;
    else if (d2 < d1) winnerId = match.p2.id;
  } else if (v1 != null) {
    winnerId = match.p1.id;
  } else if (v2 != null) {
    winnerId = match.p2.id;
  }

  if (winnerId) match.scores[winnerId] = (match.scores[winnerId] || 0) + 1;

  const resultMsg = {
    type: 'coop_round_result',
    matchId: match.id,
    realVal,
    answers: { [match.p1.id]: v1, [match.p2.id]: v2 },
    scores: match.scores,
    winnerId,
    gameOver: (match.scores[match.p1.id] >= 10 || match.scores[match.p2.id] >= 10)
  };
  const c1 = findClientByUserId(match.p1.id);
  const c2 = findClientByUserId(match.p2.id);
  sendWS(c1, resultMsg);
  sendWS(c2, resultMsg);

  if (resultMsg.gameOver) {
    matches.delete(match.id);
  }
}

function createMatch(p1, p2) {
  const id = 'm_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  const match = {
    id, p1, p2,
    scores: { [p1.id]: 0, [p2.id]: 0 },
    round: 0, timer: null, roundData: null, answers: {}
  };
  matches.set(id, match);
  const c1 = findClientByUserId(p1.id);
  const c2 = findClientByUserId(p2.id);
  sendWS(c1, { type: 'coop_start', matchId: id, opponent: p2 });
  sendWS(c2, { type: 'coop_start', matchId: id, opponent: p1 });
  startCoopRound(match);
}

function handleMessage(client, msg) {
  if (!msg || !msg.type) return;
  if (msg.type === 'auth_register') {
    const login = String(msg.login || '').trim().toLowerCase();
    const pass = String(msg.password || '');
    const nickCheck = validateNick(msg.nickname);
    if (login.length < 3 || pass.length < 4) return sendWS(client, { type: 'auth_err', error: 'Логин от 3 символов, пароль от 4.' });
    if (!nickCheck.ok) return sendWS(client, { type: 'auth_err', error: nickCheck.error });
    if (db.users.some(u => u.login.toLowerCase() === login)) return sendWS(client, { type: 'auth_err', error: 'Логин занят.' });
    if (db.users.some(u => u.nickname.toLowerCase() === nickCheck.value.toLowerCase())) return sendWS(client, { type: 'auth_err', error: 'Ник занят.' });
    const u = { id: 'u_' + Date.now(), login, passHash: hashPass(pass), nickname: nickCheck.value, provider: 'local', bestDuelStreak: 0, friends: [], incomingRequests: [], outgoingRequests: [] };
    db.users.push(u); saveDB();
    client.userId = u.id; client.nick = u.nickname;
    sendWS(client, { type: 'auth_ok', user: publicUser(u), leaderboard: publicLeaderboard(), onlineUsers: getOnlineUsers() });
    broadcastLeaderboard();
    broadcastOnlineUsers();
  } else if (msg.type === 'auth_login') {
    const login = String(msg.login || '').trim().toLowerCase();
    const u = db.users.find(x => x.login.toLowerCase() === login && x.passHash === hashPass(msg.password));
    if (!u) return sendWS(client, { type: 'auth_err', error: 'Неверный логин или пароль.' });
    client.userId = u.id; client.nick = u.nickname;
    sendWS(client, { type: 'auth_ok', user: publicUser(u), leaderboard: publicLeaderboard(), onlineUsers: getOnlineUsers() });
      broadcastOnlineUsers();
  } else if (msg.type === 'auth_resume') {
    const u = db.users.find(x => x.id === msg.userId);
    if (u) {
      client.userId = u.id; client.nick = u.nickname;
      sendWS(client, { type: 'auth_ok', user: publicUser(u), leaderboard: publicLeaderboard(), onlineUsers: getOnlineUsers() });
      broadcastOnlineUsers();
    }
  } else if (msg.type === 'profile_update') {
    const u = db.users.find(x => x.id === client.userId);
    if (!u) return;
    const nickCheck = validateNick(msg.nickname);
    if (!nickCheck.ok) return sendWS(client, { type: 'profile_err', error: nickCheck.error });
    if (db.users.some(x => x.id !== u.id && x.nickname.toLowerCase() === nickCheck.value.toLowerCase())) {
      return sendWS(client, { type: 'profile_err', error: 'Ник занят.' });
    }
    u.nickname = nickCheck.value;
    if (msg.login) u.login = String(msg.login).trim().toLowerCase();
    // Password change disabled per user request
    client.nick = u.nickname;
    saveDB();
    sendWS(client, { type: 'auth_ok', user: publicUser(u), leaderboard: publicLeaderboard(), onlineUsers: getOnlineUsers() });
    broadcastLeaderboard();
    broadcastOnlineUsers();
  } else if (msg.type === 'friend_search') {
    const q = String(msg.query || '').trim().toLowerCase();
    const list = db.users
      .filter(u => u.id !== client.userId && (!q || u.nickname.toLowerCase().includes(q)))
      .slice(0, 12)
      .map(u => ({ id: u.id, nickname: u.nickname, bestDuelStreak: u.bestDuelStreak || 0 }));
    sendWS(client, { type: 'friend_search_result', users: list });
  } else if (msg.type === 'friend_request') {
    const me = db.users.find(u => u.id === client.userId);
    const them = db.users.find(u => u.id === msg.targetId);
    if (!me || !them || me.id === them.id) return;
    if (!them.incomingRequests.includes(me.id)) them.incomingRequests.push(me.id);
    if (!me.outgoingRequests.includes(them.id)) me.outgoingRequests.push(them.id);
    saveDB();
    sendWS(client, { type: 'auth_ok', user: publicUser(me) });
    const tc = findClientByUserId(them.id);
    if (tc) sendWS(tc, { type: 'auth_ok', user: publicUser(them) });
  } else if (msg.type === 'friend_respond') {
    const me = db.users.find(u => u.id === client.userId);
    const them = db.users.find(u => u.id === msg.requesterId);
    if (!me || !them) return;
    me.incomingRequests = me.incomingRequests.filter(id => id !== them.id);
    them.outgoingRequests = them.outgoingRequests.filter(id => id !== me.id);
    if (msg.accept) {
      if (!me.friends.includes(them.id)) me.friends.push(them.id);
      if (!them.friends.includes(me.id)) them.friends.push(me.id);
    }
    saveDB();
    sendWS(client, { type: 'auth_ok', user: publicUser(me) });
    const tc = findClientByUserId(them.id);
    if (tc) sendWS(tc, { type: 'auth_ok', user: publicUser(them) });
  } else if (msg.type === 'duel_streak') {
    const u = db.users.find(x => x.id === client.userId);
    if (!u) return;
    const s = Number(msg.streak || 0) || 0;
    if (s > (u.bestDuelStreak || 0)) {
      u.bestDuelStreak = s;
      saveDB();
      broadcastLeaderboard();
    }
  } else if (msg.type === 'coop_queue_random') {
    const me = db.users.find(x => x.id === client.userId);
    if (!me) return;
    if (!queueRandom.includes(client.id)) queueRandom.push(client.id);
    if (queueRandom.length >= 2) {
      const idA = queueRandom.shift();
      const idB = queueRandom.shift();
      const cA = clients.get(idA), cB = clients.get(idB);
      if (cA && cB && cA.userId && cB.userId) {
        createMatch({ id: cA.userId, nickname: cA.nick }, { id: cB.userId, nickname: cB.nick });
      }
    } else {
      setTimeout(() => {
        const idx = queueRandom.indexOf(client.id);
        if (idx !== -1) {
          queueRandom.splice(idx, 1);
          sendWS(client, { type: 'coop_no_players' });
        }
      }, 15000);
    }
  } else if (msg.type === 'coop_queue_cancel') {
    const qIdx = queueRandom.indexOf(client.id);
    if (qIdx !== -1) queueRandom.splice(qIdx, 1);
  } else if (msg.type === 'coop_invite_cancel') {
    const target = findClientByUserId(msg.friendId);
    if (target) sendWS(target, { type: 'coop_invite_cancelled', fromId: client.userId });
  } else if (msg.type === 'coop_invite') {
    const me = db.users.find(x => x.id === client.userId);
    const target = findClientByUserId(msg.friendId);
    if (!me || !target) return sendWS(client, { type: 'coop_invite_err', error: 'Друг сейчас не в сети.' });
    sendWS(target, { type: 'coop_invite', fromId: me.id, fromNick: me.nickname });
  } else if (msg.type === 'coop_invite_response') {
    const me = db.users.find(x => x.id === client.userId);
    const inviter = findClientByUserId(msg.fromId);
    if (!me || !inviter) return;
    if (msg.accept) {
      createMatch({ id: inviter.userId, nickname: inviter.nick }, { id: me.id, nickname: me.nickname });
    } else {
      sendWS(inviter, { type: 'coop_invite_declined', byNick: me.nickname });
    }
  } else if (msg.type === 'coop_round_meta') {
    const match = matches.get(msg.matchId);
    if (match && match.roundData) {
      match.roundData.realVal = Number(msg.realVal || 0);
    }
  } else if (msg.type === 'coop_answer') {
    const match = matches.get(msg.matchId);
    if (!match || !client.userId) return;
    match.answers[client.userId] = Number(msg.value || 0);
    if (match.answers[match.p1.id] != null && match.answers[match.p2.id] != null) {
      finishCoopRound(match);
    }
  } else if (msg.type === 'coop_next_round') {
    const match = matches.get(msg.matchId);
    if (match && match.round === msg.completedRound) {
      startCoopRound(match);
    }
  }
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/api/leaderboard') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ rows: publicLeaderboard() }));
  }
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const filePath = path.join(ROOT, path.normalize(rel));
  if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath)) {
    res.writeHead(404); return res.end('Not found');
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) return socket.destroy();
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );
  const clientId = 'c_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  const client = { id: clientId, socket, userId: null, nick: 'Гость', buf: Buffer.alloc(0) };
  clients.set(clientId, client);

  socket.on('data', chunk => {
    client.buf = Buffer.concat([client.buf, chunk]);
    const { msgs, rest } = decodeFrames(client.buf);
    client.buf = rest;
    for (const m of msgs) {
      if (m.close) { socket.destroy(); break; }
      if (m.json) handleMessage(client, m.json);
    }
  });

  const onClose = () => {
    clients.delete(clientId);
    broadcastOnlineUsers();
    const qIdx = queueRandom.indexOf(clientId);
    if (qIdx !== -1) queueRandom.splice(qIdx, 1);
    if (client.userId) {
      for (const [mId, match] of matches.entries()) {
        if (match.p1.id === client.userId || match.p2.id === client.userId) {
          const otherId = match.p1.id === client.userId ? match.p2.id : match.p1.id;
          const otherClient = findClientByUserId(otherId);
          sendWS(otherClient, { type: 'coop_opponent_left', nick: client.nick || 'Соперник' });
          if (match.timer) clearTimeout(match.timer);
          matches.delete(mId);
        }
      }
    }
  };
  socket.on('close', onClose);
  socket.on('error', onClose);
});

server.listen(PORT, () => {
  console.log('Sravni Goroda Realtime Server running on http://localhost:' + PORT);
});
