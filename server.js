'use strict';

/**
 * 在线聊天软件 —— 后端服务
 * 技术栈：Node.js + Express + Socket.IO
 * 功能：注册/登录、按账号搜索添加好友、好友申请与同意、实时私聊、聊天记录、在线状态、未读与已读
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const Store = require('./lib/store');
const { lanAddresses } = require('./lib/lan');

const PORT = process.env.PORT || 3000;
const DISCOVERY_PORT = Number(process.env.DISCOVERY_PORT || 41234);
// 部署到公网后填上访问地址（如 https://kate.example.com），二维码和日志会优先用它
const PUBLIC_URL = String(process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'chat-data.json');

const store = new Store(DATA_FILE);
const db = store.data;

const app = express();
app.use(express.json({ limit: '256kb' }));

// 允许其他域名（比如单独部署的网页、手机 App）跨域调用接口
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.header('Vary', 'Origin');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  maxHttpBufferSize: 1e6,
  cors: { origin: true, credentials: true },
});

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

const uid = () => crypto.randomUUID();

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (expected.length !== candidate.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

const AVATAR_COLORS = ['#5B8DEF', '#7C6BF5', '#EF6B8B', '#F09A4B', '#38B2A0', '#3FA9D9', '#9B7BE0', '#E0684B'];

function avatarColorOf(id) {
  let sum = 0;
  for (const ch of id) sum = (sum + ch.charCodeAt(0)) % 997;
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}

const publicUser = (u) => ({
  id: u.id,
  username: u.username,
  nickname: u.nickname,
  avatarColor: u.avatarColor,
  signature: u.signature || '',
});

function findUserById(id) {
  return db.users.find((u) => u.id === id);
}
function findUserByUsername(username) {
  const key = String(username || '').trim().toLowerCase();
  return db.users.find((u) => u.username.toLowerCase() === key);
}

const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const areFriends = (a, b) => db.friends.some((f) => f.a === pairKey(a, b));

function friendIdsOf(userId) {
  const ids = [];
  for (const f of db.friends) {
    const [a, b] = f.a.split('|');
    if (a === userId) ids.push(b);
    else if (b === userId) ids.push(a);
  }
  return ids;
}

function lastMessageBetween(a, b) {
  for (let i = db.messages.length - 1; i >= 0; i--) {
    const m = db.messages[i];
    if ((m.from === a && m.to === b) || (m.from === b && m.to === a)) return m;
  }
  return null;
}

function unreadFrom(userId, peerId) {
  let n = 0;
  for (const m of db.messages) {
    if (m.to === userId && m.from === peerId && !m.read) n++;
  }
  return n;
}

function createSession(userId) {
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = { userId, createdAt: Date.now() };
  store.save();
  return token;
}

function userFromToken(token) {
  if (!token) return null;
  const session = db.sessions[token];
  if (!session) return null;
  return findUserById(session.userId) || null;
}

function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
  const user = userFromToken(token);
  if (!user) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
  req.user = user;
  req.token = token;
  next();
}

/* ------------------------------------------------------------------ */
/* 认证接口                                                            */
/* ------------------------------------------------------------------ */

app.post('/api/register', (req, res) => {
  const username = String(req.body.username || '').trim();
  const nickname = String(req.body.nickname || '').trim();
  const password = String(req.body.password || '');

  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
    return res.status(400).json({ error: '账号需为 3-20 位字母、数字或下划线' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: '密码至少 6 位' });
  }
  if (findUserByUsername(username)) {
    return res.status(409).json({ error: '该账号已被注册' });
  }

  const user = {
    id: uid(),
    username,
    nickname: nickname.slice(0, 20) || username,
    password: hashPassword(password),
    avatarColor: null,
    signature: '',
    createdAt: Date.now(),
  };
  user.avatarColor = avatarColorOf(user.id);
  db.users.push(user);
  const token = createSession(user.id);
  store.save();
  res.json({ token, user: publicUser(user) });
});

app.post('/api/login', (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const user = findUserByUsername(username);
  if (!user || !verifyPassword(password, user.password)) {
    return res.status(401).json({ error: '账号或密码不正确' });
  }
  const token = createSession(user.id);
  res.json({ token, user: publicUser(user) });
});

app.post('/api/logout', auth, (req, res) => {
  delete db.sessions[req.token];
  store.save();
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

app.post('/api/me', auth, (req, res) => {
  const nickname = String(req.body.nickname || '').trim();
  const signature = String(req.body.signature || '').trim();
  if (nickname) req.user.nickname = nickname.slice(0, 20);
  req.user.signature = signature.slice(0, 60);
  store.save();
  res.json({ user: publicUser(req.user) });
});

/* ------------------------------------------------------------------ */
/* 好友接口                                                            */
/* ------------------------------------------------------------------ */

/** 首页/登录后一次性拉取：我的信息、好友列表、申请、在线状态 */
app.get('/api/bootstrap', auth, (req, res) => {
  const me = req.user;
  const friends = friendIdsOf(me.id)
    .map((fid) => findUserById(fid))
    .filter(Boolean)
    .map((f) => {
      const last = lastMessageBetween(me.id, f.id);
      return {
        ...publicUser(f),
        online: onlineUsers.has(f.id),
        unread: unreadFrom(me.id, f.id),
        lastMessage: last
          ? { text: last.text, ts: last.ts, fromMe: last.from === me.id, read: last.read }
          : null,
      };
    })
    .sort((a, b) => (b.lastMessage?.ts || 0) - (a.lastMessage?.ts || 0));

  const requests = db.requests
    .filter((r) => r.status === 'pending' && (r.to === me.id || r.from === me.id))
    .map((r) => {
      const incoming = r.to === me.id;
      return {
        id: r.id,
        createdAt: r.createdAt,
        incoming,
        user: publicUser(findUserById(incoming ? r.from : r.to) || {}),
      };
    })
    .filter((r) => r.user.id);

  res.json({ user: publicUser(me), friends, requests });
});

/** 按账号搜索用户，用于加好友 */
app.get('/api/users/search', auth, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (!q) return res.json({ users: [] });
  const result = db.users
    .filter((u) => u.id !== req.user.id && (u.username.toLowerCase().includes(q) || u.nickname.toLowerCase().includes(q)))
    .slice(0, 10)
    .map((u) => ({
      ...publicUser(u),
      isFriend: areFriends(req.user.id, u.id),
      pendingOut: db.requests.some((r) => r.status === 'pending' && r.from === req.user.id && r.to === u.id),
      pendingIn: db.requests.some((r) => r.status === 'pending' && r.from === u.id && r.to === req.user.id),
    }));
  res.json({ users: result });
});

/** 发送好友申请 */
app.post('/api/friends/request', auth, (req, res) => {
  const target = findUserByUsername(req.body.username) || findUserById(String(req.body.userId || ''));
  if (!target) return res.status(404).json({ error: '用户不存在' });
  if (target.id === req.user.id) return res.status(400).json({ error: '不能添加自己为好友' });
  if (areFriends(req.user.id, target.id)) return res.status(409).json({ error: '你们已经是好友了' });

  // 对方已经申请过我：直接成为好友
  const reverse = db.requests.find(
    (r) => r.status === 'pending' && r.from === target.id && r.to === req.user.id
  );
  if (reverse) {
    reverse.status = 'accepted';
    reverse.handledAt = Date.now();
    db.friends.push({ a: pairKey(req.user.id, target.id), since: Date.now() });
    store.save();
    notifyFriendAdded(req.user, target);
    return res.json({ ok: true, autoAccepted: true, friend: publicUser(target) });
  }

  const existing = db.requests.find(
    (r) => r.status === 'pending' && r.from === req.user.id && r.to === target.id
  );
  if (existing) return res.status(409).json({ error: '已发送申请，等待对方同意' });

  const request = {
    id: uid(),
    from: req.user.id,
    to: target.id,
    status: 'pending',
    createdAt: Date.now(),
    handledAt: null,
  };
  db.requests.push(request);
  store.save();

  io.to(`u:${target.id}`).emit('friend:request', {
    id: request.id,
    createdAt: request.createdAt,
    incoming: true,
    user: publicUser(req.user),
  });

  res.json({ ok: true, request: { id: request.id, status: request.status } });
});

/** 同意 / 拒绝好友申请 */
app.post('/api/friends/respond', auth, (req, res) => {
  const request = db.requests.find((r) => r.id === req.body.requestId);
  if (!request || request.to !== req.user.id || request.status !== 'pending') {
    return res.status(404).json({ error: '申请不存在或已处理' });
  }
  const from = findUserById(request.from);
  if (!from) return res.status(404).json({ error: '用户不存在' });

  const accept = req.body.action === 'accept';
  request.status = accept ? 'accepted' : 'rejected';
  request.handledAt = Date.now();
  if (accept && !areFriends(from.id, req.user.id)) {
    db.friends.push({ a: pairKey(from.id, req.user.id), since: Date.now() });
  }
  store.save();
  if (accept) notifyFriendAdded(from, req.user);
  else io.to(`u:${from.id}`).emit('friend:rejected', { user: publicUser(req.user) });

  res.json({ ok: true, accepted: accept, friend: accept ? publicUser(from) : null });
});

/** 删除好友 */
app.delete('/api/friends/:peerId', auth, (req, res) => {
  const key = pairKey(req.user.id, req.params.peerId);
  const before = db.friends.length;
  db.friends = db.friends.filter((f) => f.a !== key);
  store.save();
  res.json({ ok: db.friends.length < before });
});

/** 历史消息（按时间正序返回最近 limit 条，可选 before 游标用于上翻） */
app.get('/api/messages/:peerId', auth, (req, res) => {
  const peer = findUserById(req.params.peerId);
  if (!peer) return res.status(404).json({ error: '用户不存在' });
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const before = Number(req.query.before) || Infinity;

  const list = db.messages.filter(
    (m) =>
      m.ts < before &&
      ((m.from === req.user.id && m.to === peer.id) || (m.from === peer.id && m.to === req.user.id))
  );
  const slice = list.slice(Math.max(0, list.length - limit));
  res.json({ messages: slice, peer: publicUser(peer), hasMore: list.length > slice.length });
});

/** HTTP 兜底发消息（Socket 未连接时可用），逻辑与 Socket 一致 */
app.post('/api/messages', auth, (req, res) => {
  const peer = findUserById(String(req.body.to || ''));
  if (!peer) return res.status(404).json({ error: '用户不存在' });
  const message = saveMessage(req.user, peer, req.body.text, req.body.clientId);
  if (message.error) return res.status(400).json({ error: message.error });
  deliverMessage(message, req.user, peer);
  res.json({ message });
});

app.get('/api/health', (req, res) => res.json({ ok: true, users: db.users.length, messages: db.messages.length }));

/** 手机连接用：返回本机在局域网里的所有可访问地址 */
app.get('/api/lan', auth, (req, res) => {
  const urls = lanAddresses().map((item) => ({
    name: item.name,
    address: item.address,
    url: `http://${item.address}:${PORT}`,
  }));
  if (PUBLIC_URL) urls.unshift({ name: '公网', address: '', url: PUBLIC_URL });
  res.json({ port: PORT, publicUrl: PUBLIC_URL || null, local: `http://localhost:${PORT}`, urls });
});

/** 生成二维码图片：手机相机 / 微信扫一扫直接打开手机版 */
app.get('/api/lan/qr', auth, async (req, res) => {
  const target = String(req.query.url || '');
  const host = target.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  const allowedHosts = new Set(['localhost', '127.0.0.1', ...lanAddresses().map((i) => i.address)]);
  if (PUBLIC_URL) {
    const pubHost = PUBLIC_URL.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
    allowedHosts.add(pubHost);
  }
  if (!target || !allowedHosts.has(host)) return res.status(400).json({ error: '二维码地址不合法' });
  try {
    const png = await QRCode.toBuffer(target, {
      margin: 1,
      width: 520,
      errorCorrectionLevel: 'M',
      color: { dark: '#1d2330', light: '#ffffff' },
    });
    res.type('png').send(png);
  } catch (err) {
    res.status(500).json({ error: '二维码生成失败' });
  }
});

/* ------------------------------------------------------------------ */
/* 在线状态与 Socket                                                   */
/* ------------------------------------------------------------------ */

const onlineUsers = new Map(); // userId -> Set<socketId>

function onlineIds() {
  return [...onlineUsers.keys()];
}

function notifyFriendAdded(a, b) {
  io.to(`u:${a.id}`).emit('friend:added', { user: publicUser(b), online: onlineUsers.has(b.id) });
  io.to(`u:${b.id}`).emit('friend:added', { user: publicUser(a), online: onlineUsers.has(a.id) });
}

function saveMessage(from, to, rawText, clientId) {
  if (!areFriends(from.id, to.id)) return { error: '你们还不是好友' };
  const text = String(rawText || '').slice(0, 2000).trim();
  if (!text) return { error: '消息不能为空' };
  const message = {
    id: uid(),
    from: from.id,
    to: to.id,
    text,
    ts: Date.now(),
    read: false,
    clientId: clientId || null,
  };
  db.messages.push(message);
  store.save();
  return message;
}

function deliverMessage(message, from, to) {
  // 收消息的一方看到的是「发消息的人」，发消息的一方看到的是「收消息的人」
  io.to(`u:${to.id}`).emit('message:new', { message, peer: publicUser(from) });
  io.to(`u:${from.id}`).emit('message:new', { message, peer: publicUser(to) });
}

io.use((socket, next) => {
  const token = socket.handshake.auth && socket.handshake.auth.token;
  const user = userFromToken(token);
  if (!user) return next(new Error('unauthorized'));
  socket.userId = user.id;
  next();
});

io.on('connection', (socket) => {
  const userId = socket.userId;
  const user = findUserById(userId);
  if (!user) return socket.disconnect(true);

  socket.join(`u:${userId}`);
  const set = onlineUsers.get(userId) || new Set();
  const firstConnection = set.size === 0;
  set.add(socket.id);
  onlineUsers.set(userId, set);
  if (firstConnection) io.emit('presence', { userId, online: true });

  socket.emit('presence:list', { userIds: onlineIds() });

  socket.on('message:send', (payload, ack) => {
    try {
      const peer = findUserById(String(payload && payload.to));
      if (!peer) return ack && ack({ error: '用户不存在' });
      const message = saveMessage(user, peer, payload.text, payload.clientId);
      if (message.error) return ack && ack({ error: message.error });
      deliverMessage(message, user, peer);
      ack && ack({ ok: true, message });
    } catch (err) {
      ack && ack({ error: '发送失败，请重试' });
    }
  });

  socket.on('typing', (payload) => {
    const peerId = String(payload && payload.to);
    if (!peerId || !areFriends(userId, peerId)) return;
    io.to(`u:${peerId}`).emit('typing', { from: userId, typing: !!payload.typing });
  });

  socket.on('messages:read', (payload) => {
    const peerId = String(payload && payload.peerId);
    let changed = false;
    for (const m of db.messages) {
      if (m.from === peerId && m.to === userId && !m.read) {
        m.read = true;
        changed = true;
      }
    }
    if (changed) {
      store.save();
      io.to(`u:${peerId}`).emit('messages:read', { by: userId, peerId: userId });
    }
  });

  socket.on('disconnect', () => {
    const sockets = onlineUsers.get(userId);
    if (!sockets) return;
    sockets.delete(socket.id);
    if (sockets.size === 0) {
      onlineUsers.delete(userId);
      io.emit('presence', { userId, online: false });
    }
  });
});

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });

/**
 * 手机 App 自动发现：手机连上同一个 Wi-Fi 后向局域网广播询问，
 * 这台电脑回一条带端口和地址的应答，手机就不用手输 IP 了。
 */
function startDiscovery() {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('error', (err) => console.error('  [发现服务] 启动失败：', err.message));
  sock.on('message', (msg, rinfo) => {
    if (!msg.toString().trim().startsWith('KATE_DISCOVER')) return;
    const reply = Buffer.from(
      JSON.stringify({
        service: 'kate-chat',
        port: PORT,
        hostname: os.hostname(),
        addresses: lanAddresses().map((i) => i.address),
      })
    );
    sock.send(reply, rinfo.port, rinfo.address);
  });
  sock.bind(DISCOVERY_PORT, () => {
    try {
      sock.setBroadcast(true);
    } catch (_) {}
  });
}

httpServer.listen(PORT, () => {
  console.log(`\n  电脑上访问： http://localhost:${PORT}`);
  if (PUBLIC_URL) console.log(`  公网访问：   ${PUBLIC_URL}   (手机在任何网络下都能用)`);
  const urls = lanAddresses();
  if (urls.length) {
    urls.forEach((item) => console.log(`  手机同 Wi-Fi 访问： http://${item.address}:${PORT}   (${item.name})`));
  } else {
    console.log('  未检测到局域网地址，请确认电脑已连上 Wi-Fi 或有线网');
  }
  console.log(`  数据文件： ${DATA_FILE}`);
  console.log('  手机 App 会自动搜索这台电脑，无需手动输入地址\n');
  startDiscovery();
});

function shutdown() {
  store.flush();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
