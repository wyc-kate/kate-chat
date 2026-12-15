/* 凯特 · 免服务器版数据层
 * 用公共消息通道（MQTT over WSS）+ 本地存储实现：注册、登录、加好友、实时聊天
 * 不依赖任何自建服务器或账号
 */
(function () {
  'use strict';

  var NS = 'kate/v1';
  var CFG = window.KATE_CONFIG || {};
  var BROKERS = CFG.brokers || [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://test.mosquitto.org:8081/mqtt'
  ];
  var PALETTE = ['#5b8cff', '#7a5cff', '#f06595', '#20c997', '#fd7e14', '#4dabf7', '#845ef7', '#e8590c'];

  var LS_SESSION = 'kate.session';
  var LS_FRIENDS = 'kate.friends';
  var LS_REQS = 'kate.reqs';
  var LS_MSGS = 'kate.msgs.';

  /* ---------------- 基础工具 ---------------- */
  var now = function () { return Date.now(); };
  function randHex(n) {
    var a = new Uint8Array(n);
    (window.crypto || window.msCrypto).getRandomValues(a);
    var s = '';
    for (var i = 0; i < n; i++) s += ('0' + a[i].toString(16)).slice(-2);
    return s;
  }
  var uuid = function () { return randHex(16); };

  function lsGet(k, d) {
    try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; }
  }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  function colorOf(name) {
    var h = 0;
    for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 99991;
    return PALETTE[h % PALETTE.length];
  }

  /* ---------------- SHA-256（纯 JS，WebView 里也能跑） ---------------- */
  var K256 = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  function sha256(str) {
    var bytes = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) { bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63)); }
      else if (c < 0x10000) { bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
      else { bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
    }
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    bytes.push(0, 0, 0, 0);
    bytes.push((bitLen >>> 24) & 255, (bitLen >>> 16) & 255, (bitLen >>> 8) & 255, bitLen & 255);

    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Array(64);
    for (var off = 0; off < bytes.length; off += 64) {
      for (var t = 0; t < 16; t++) {
        w[t] = (bytes[off + t * 4] << 24) | (bytes[off + t * 4 + 1] << 16) | (bytes[off + t * 4 + 2] << 8) | bytes[off + t * 4 + 3];
      }
      for (t = 16; t < 64; t++) {
        var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      var a = H[0], b = H[1], c2 = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K256[t] + w[t]) | 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c2) ^ (b & c2);
        var t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c2; c2 = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c2) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    var out = '';
    for (i = 0; i < 8; i++) {
      var x = H[i] >>> 0;
      out += ('00000000' + x.toString(16)).slice(-8);
    }
    return out;
  }
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  function derive(password, salt) {
    var h = sha256(salt + '|' + password);
    for (var i = 0; i < 1200; i++) h = sha256(h + '|' + salt);
    return h;
  }

  /* ---------------- 状态 ---------------- */
  var me = null;          // {id, username, nickname, avatarColor}
  var mq = null;
  var connecting = null;
  var listeners = {};
  var onlineMap = {};
  var seenMsg = {};
  var reqs = { in: [], out: [] };

  function emit(ev, data) {
    var arr = listeners[ev] || [];
    for (var i = 0; i < arr.length; i++) { try { arr[i](data); } catch (e) {} }
  }
  function on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); }
  function topic(p) { return NS + '/' + p; }

  /* ---------------- 好友 / 消息本地存储 ---------------- */
  function friends() { return lsGet(LS_FRIENDS, []); }
  function saveFriends(list) { lsSet(LS_FRIENDS, list); }
  function hasFriend(id) {
    var list = friends();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return true;
    return false;
  }
  function addFriend(user) {
    if (!user || !user.id || user.id === me.id) return false;
    var list = friends();
    if (hasFriend(user.id)) return false;
    list.push({
      id: user.id,
      username: user.username || user.id,
      nickname: user.nickname || user.username || user.id,
      avatarColor: user.avatarColor || colorOf(user.id)
    });
    saveFriends(list);
    return true;
  }
  function removeFriend(id) {
    var list = friends().filter(function (f) { return f.id !== id; });
    saveFriends(list);
  }
  function msgsOf(peerId) { return lsGet(LS_MSGS + peerId, []); }
  function saveMsgs(peerId, list) { lsSet(LS_MSGS + peerId, list.slice(-300)); }

  function pushMessage(m) {
    var peerId = m.from === me.id ? m.to : m.from;
    var list = msgsOf(peerId);
    for (var i = 0; i < list.length; i++) if (list[i].id === m.id) return false;
    list.push(m);
    saveMsgs(peerId, list);
    return true;
  }

  function friendCard(f) {
    return {
      id: f.id,
      username: f.username,
      nickname: f.nickname,
      avatarColor: f.avatarColor,
      online: !!onlineMap[f.id],
      unread: 0,
      lastMessage: null
    };
  }
  function decorate(f) {
    var card = friendCard(f);
    var list = msgsOf(f.id);
    var last = list[list.length - 1];
    if (last) card.lastMessage = { text: last.text, ts: last.ts, fromMe: last.from === me.id, read: !!last.read };
    var unread = 0;
    for (var i = 0; i < list.length; i++) {
      if (list[i].from === f.id && !list[i].read) unread++;
    }
    card.unread = unread;
    return card;
  }

  /* ---------------- MQTT 连接 ---------------- */
  function openMqtt() {
    if (mq && mq.connected) return Promise.resolve(mq);
    if (connecting) return connecting;
    connecting = new Promise(function (resolve, reject) {
      var idx = 0;
      var settled = false;
      function attempt() {
        if (settled) return;
        if (idx >= BROKERS.length) { reject(new Error('聊天通道连接失败，请检查网络后重试')); return; }
        var url = BROKERS[idx++];
        var client;
        try {
          client = window.mqtt.connect(url, {
            clientId: 'kate_' + randHex(7),
            clean: true,
            keepalive: 30,
            reconnectPeriod: 4000,
            connectTimeout: 12000,
            will: { topic: topic('p/' + me.id), payload: '0', qos: 1, retain: true }
          });
        } catch (e) { setTimeout(attempt, 200); return; }

        var done = false;
        client.once('connect', function () {
          done = true; settled = true; mq = client; bind(client);
          resolve(client);
        });
        client.once('error', function () {
          if (!done) { try { client.end(true); } catch (e) {} setTimeout(attempt, 200); }
        });
        setTimeout(function () {
          if (!done && !settled) { try { client.end(true); } catch (e) {} setTimeout(attempt, 200); }
        }, 13000);
      }
      attempt();
    });
    connecting.catch(function () { connecting = null; });
    return connecting;
  }

  function bind(client) {
    client.on('message', function (t, payload) { route(t, payload.toString()); });
    client.on('close', function () { emit('disconnect'); });
    client.on('reconnect', function () { emit('connect'); resubscribe(); });
    client.on('connect', function () { emit('connect'); resubscribe(); });
  }

  function resubscribe() {
    if (!mq || !me) return;
    var base = ['m/' + me.id, 'q/' + me.id + '/#', 'fr/' + me.id + '/#', 'frr/' + me.id + '/#', 'fl/' + me.id + '/#', 'r/' + me.id, 't/' + me.id];
    var fs = friends().map(function (f) { return 'p/' + f.id; });
    mq.subscribe(base.concat(fs).map(topic), { qos: 1 });
  }

  function route(t, body) {
    if (!me) return;
    var idPrefixQ = topic('q/' + me.id + '/');
    try {
      if (t === topic('m/' + me.id)) { incomingMsg(JSON.parse(body), false, t); return; }
      if (t.indexOf(idPrefixQ) === 0) { incomingMsg(JSON.parse(body), true, t); return; }
      if (t.indexOf(topic('fr/' + me.id + '/')) === 0) { incomingReq(JSON.parse(body), t); return; }
      if (t.indexOf(topic('frr/' + me.id + '/')) === 0) { incomingResp(JSON.parse(body), t); return; }
      if (t.indexOf(topic('fl/' + me.id + '/')) === 0) { incomingFriendRecord(JSON.parse(body)); return; }
      if (t === topic('r/' + me.id)) { incomingRead(JSON.parse(body)); return; }
      if (t === topic('t/' + me.id)) { incomingTyping(JSON.parse(body)); return; }
      if (t.indexOf(topic('p/')) === 0) {
        var userId = t.slice(topic('p/').length);
        onlineMap[userId] = body === '1';
        emit('presence', { userId: userId, online: onlineMap[userId] });
        return;
      }
    } catch (e) { /* 忽略坏包 */ }
  }

  function clearRetained(t) { try { mq.publish(t, '', { qos: 1, retain: true }); } catch (e) {} }

  function incomingMsg(m, isOffline, t) {
    if (!m || !m.id || !m.from) return;
    if (isOffline) clearRetained(t);
    if (m.from === me.id) return;
    var fresh = pushMessage(m);
    if (fresh) {
      emit('message:new', {
        message: m,
        peer: { id: m.from, username: m.from, nickname: m.fromName || m.from, avatarColor: colorOf(m.from) }
      });
    }
  }

  function incomingReq(r, t) {
    if (!r || !r.from) return;
    clearRetained(t);
    var list = reqs.in.filter(function (x) { return x.id !== r.id; });
    list.push({ id: r.id, createdAt: r.ts || now(), incoming: true, user: { id: r.from, username: r.from, nickname: r.fromNick || r.from, avatarColor: colorOf(r.from) } });
    reqs.in = list;
    lsSet(LS_REQS, reqs);
    emit('friend:request', { id: r.id, createdAt: r.ts || now(), incoming: true, user: { id: r.from, username: r.from, nickname: r.fromNick || r.from, avatarColor: colorOf(r.from) } });
  }

  function incomingResp(r, t) {
    if (!r || !r.by) return;
    clearRetained(t);
    if (r.action === 'accept') {
      var added = addFriend(r.by);
      reqs.out = reqs.out.filter(function (x) { return x.id !== r.id; });
      lsSet(LS_REQS, reqs);
      if (added) {
        resubscribe();
        emit('friend:added', { user: { id: r.by.id, username: r.by.id, nickname: r.by.nickname || r.by.id, avatarColor: colorOf(r.by.id) }, online: !!onlineMap[r.by.id] });
      }
    } else {
      reqs.out = reqs.out.filter(function (x) { return x.id !== r.id; });
      lsSet(LS_REQS, reqs);
      emit('friend:rejected', { user: { id: r.by.id, username: r.by.id, nickname: r.by.nickname || r.by.id } });
    }
  }

  function incomingFriendRecord(rec) {
    if (!rec || !rec.id || rec.id === me.id) return;
    if (hasFriend(rec.id)) return;
    var user = { id: rec.id, username: rec.id, nickname: rec.nick || rec.id, avatarColor: colorOf(rec.id) };
    addFriend(user);
    resubscribe();
    emit('friend:added', { user: user, online: !!onlineMap[rec.id] });
  }

  function incomingRead(r) {
    if (!r || !r.by) return;
    var list = msgsOf(r.by);
    var changed = false;
    for (var i = 0; i < list.length; i++) {
      if (list[i].from === me.id && !list[i].read) { list[i].read = true; changed = true; }
    }
    if (changed) saveMsgs(r.by, list);
    emit('messages:read', { by: r.by, peerId: r.by });
  }

  function incomingTyping(r) {
    if (!r || !r.from) return;
    emit('typing', { from: r.from, typing: !!r.typing });
  }

  /* ---------------- 注册 / 登录 ---------------- */
  function fetchProfile(username, timeoutMs) {
    return new Promise(function (resolve) {
      var client, done = false;
      var t = topic('u/' + username);
      var bi = 0;
      function dial() {
        if (done) return;
        if (bi >= BROKERS.length) { resolve(null); return; }
        try {
          client = window.mqtt.connect(BROKERS[bi++], {
            clientId: 'kateq_' + randHex(6), clean: true, keepalive: 20,
            reconnectPeriod: 0, connectTimeout: 8000
          });
        } catch (e) { setTimeout(dial, 100); return; }
        client.on('error', function () {
          if (done) return;
          try { client.end(true); } catch (e) {}
          setTimeout(dial, 100);
        });
      }
      dial();
      function finish(val) {
        if (done) return; done = true;
        try { client.end(true); } catch (e) {}
        resolve(val);
      }
      client.on('connect', function () { client.subscribe(t, { qos: 1 }); });
      client.on('message', function (tt, payload) {
        if (tt !== t) return;
        try { finish(JSON.parse(payload.toString())); } catch (e) { finish(null); }
      });
      client.on('error', function () { finish(null); });
      setTimeout(function () { finish(null); }, timeoutMs || 6000);
    });
  }

  function publishRetained(t, obj) {
    return new Promise(function (resolve, reject) {
      if (mq && mq.connected) {
        mq.publish(topic(t), JSON.stringify(obj), { qos: 1, retain: true }, function (err) { err ? reject(err) : resolve(); });
        return;
      }
      var c = window.mqtt.connect(BROKERS[0], { clientId: 'katep_' + randHex(6), clean: true, reconnectPeriod: 0, connectTimeout: 10000 });
      var done = false;
      c.on('connect', function () {
        c.publish(topic(t), JSON.stringify(obj), { qos: 1, retain: true }, function (err) {
          done = true; try { c.end(true); } catch (e) {}
          err ? reject(err) : resolve();
        });
      });
      c.on('error', function () { if (!done) { try { c.end(true); } catch (e) {} reject(new Error('网络异常，请重试')); } });
      setTimeout(function () { if (!done) { try { c.end(true); } catch (e) {} reject(new Error('网络超时，请重试')); } }, 12000);
    });
  }

  function checkName(name) {
    if (!/^[a-zA-Z0-9_]{3,16}$/.test(name)) throw new Error('账号需为 3-16 位字母、数字或下划线');
  }

  async function register(username, password, nickname) {
    var name = String(username || '').trim().toLowerCase();
    checkName(name);
    if (!password || password.length < 6) throw new Error('密码至少 6 位');
    var exist = await fetchProfile(name);
    if (exist) throw new Error('这个账号已经有人用了，换一个');
    var salt = randHex(8);
    var rec = {
      v: 1, salt: salt, hash: derive(password, salt),
      nick: (nickname || username || name).slice(0, 20), at: now()
    };
    await publishRetained('u/' + name, rec);
    me = { id: name, username: name, nickname: rec.nick, avatarColor: colorOf(name) };
    lsSet(LS_SESSION, { username: name, nick: rec.nick });
    return { token: name, user: me };
  }

  async function login(username, password) {
    var name = String(username || '').trim().toLowerCase();
    checkName(name);
    var rec = await fetchProfile(name);
    if (!rec) throw new Error('账号不存在，先注册一个');
    if (derive(password, rec.salt) !== rec.hash) throw new Error('密码不对');
    me = { id: name, username: name, nickname: rec.nick || name, avatarColor: colorOf(name) };
    lsSet(LS_SESSION, { username: name, nick: me.nickname });
    return { token: name, user: me };
  }

  function restore() {
    var s = lsGet(LS_SESSION, null);
    if (s && s.username) {
      me = { id: s.username, username: s.username, nickname: s.nick || s.username, avatarColor: colorOf(s.username) };
      return s.username;
    }
    return '';
  }

  function dropFriend(peerId) {
    removeFriend(peerId);
    try {
      if (mq && mq.connected) {
        mq.publish(topic('fl/' + me.id + '/' + peerId), '', { qos: 1, retain: true });
      }
    } catch (e) {}
    return { ok: true };
  }

  function logout() {
    try { if (mq) { mq.publish(topic('p/' + me.id), '0', { qos: 1, retain: true }); mq.end(true); } } catch (e) {}
    mq = null; me = null;
    localStorage.removeItem(LS_SESSION);
  }

  function sendMessage(to, text, clientId) {
    if (!mq || !mq.connected) return Promise.reject(new Error('还没连上聊天通道，稍等再发'));
    var msg = { id: clientId || uuid(), from: me.id, fromName: me.nickname, to: to, text: String(text).slice(0, 2000), ts: now(), read: false };
    pushMessage(msg);
    return new Promise(function (resolve) {
      var payload = JSON.stringify(msg);
      if (!onlineMap[to]) {
        // 对方不在线：留一条 retained，上线即取；对方收到后会清掉
        mq.publish(topic('q/' + to + '/' + msg.id), payload, { qos: 1, retain: true });
      }
      mq.publish(topic('m/' + to), payload, { qos: 1 });
      setTimeout(function () { resolve({ ok: true, message: msg }); }, 60);
    });
  }

  function sendRequest(username) {
    var target = String(username || '').trim().toLowerCase();
    if (target === me.id) return Promise.reject(new Error('不能加自己为好友'));
    if (hasFriend(target)) return Promise.reject(new Error('你们已经是好友了'));
    return fetchProfile(target).then(function (rec) {
      if (!rec) throw new Error('没找到这个账号，检查一下拼写');
      var id = uuid();
      var req = { id: id, from: me.id, fromNick: me.nickname, ts: now() };
      reqs.out.push({ id: id, createdAt: req.ts, incoming: false, user: { id: target, username: target, nickname: rec.nick || target, avatarColor: colorOf(target) } });
      lsSet(LS_REQS, reqs);
      return publishRetained('fr/' + target + '/' + id, req).then(function () {
        return { ok: true, request: { id: id, status: 'pending' } };
      });
    });
  }

  function respondRequest(requestId, action) {
    var item = null;
    for (var i = 0; i < reqs.in.length; i++) if (reqs.in[i].id === requestId) item = reqs.in[i];
    if (!item) return Promise.reject(new Error('申请不存在'));
    reqs.in = reqs.in.filter(function (x) { return x.id !== requestId; });
    lsSet(LS_REQS, reqs);
    var accept = action === 'accept';
    if (accept) addFriend(item.user);
    var by = { id: me.id, nickname: me.nickname };
    return publishRetained('frr/' + item.user.id + '/' + requestId, { id: requestId, action: accept ? 'accept' : 'reject', by: by, ts: now() })
      .then(function () {
        if (!accept) return null;
        // 双方各存一份好友记录，换手机登录后能自动恢复好友名单
        return publishRetained('fl/' + me.id + '/' + item.user.id, { id: item.user.id, nick: item.user.nickname, ts: now() })
          .then(function () {
            return publishRetained('fl/' + item.user.id + '/' + me.id, { id: me.id, nick: me.nickname, ts: now() });
          });
      })
      .then(function () {
        if (accept) resubscribe();
        return { ok: true, accepted: accept, friend: accept ? item.user : null };
      });
  }

  function markRead(peerId) {
    if (!mq || !mq.connected) return;
    var list = msgsOf(peerId);
    var changed = false;
    for (var i = 0; i < list.length; i++) if (list[i].from === peerId && !list[i].read) { list[i].read = true; changed = true; }
    if (changed) saveMsgs(peerId, list);
    mq.publish(topic('r/' + peerId), JSON.stringify({ by: me.id, ts: now() }), { qos: 1 });
  }

  function sendTyping(peerId, typing) {
    if (!mq || !mq.connected) return;
    mq.publish(topic('t/' + peerId), JSON.stringify({ from: me.id, typing: !!typing }), { qos: 1 });
  }

  function bootstrap() {
    var fs = friends().map(decorate);
    fs.sort(function (a, b) { return (b.lastMessage ? b.lastMessage.ts : 0) - (a.lastMessage ? a.lastMessage.ts : 0); });
    return {
      user: me,
      friends: fs,
      requests: reqs.in.map(function (r) { return { id: r.id, createdAt: r.createdAt, incoming: true, user: r.user }; })
        .concat(reqs.out.map(function (r) { return { id: r.id, createdAt: r.createdAt, incoming: false, user: r.user }; }))
    };
  }

  /* ---------------- HTTP 风格路由（给 app.js 用） ---------------- */
  async function request(pathname, options) {
    options = options || {};
    var body = {};
    if (options.body) { try { body = JSON.parse(options.body); } catch (e) {} }
    var method = (options.method || 'GET').toUpperCase();
    var qs = '';
    var qIndex = pathname.indexOf('?');
    if (qIndex >= 0) { qs = pathname.slice(qIndex + 1); pathname = pathname.slice(0, qIndex); }

    if (pathname === '/api/register') return register(body.username, body.password, body.nickname);
    if (pathname === '/api/login') return login(body.username, body.password);
    if (pathname === '/api/logout') { logout(); return { ok: true }; }
    if (pathname === '/api/bootstrap') { if (!me) throw new Error('需要登录'); return bootstrap(); }
    if (pathname === '/api/me') return { user: me };
    if (pathname === '/api/users/search') {
      var q = '';
      qs.split('&').forEach(function (kv) { var p = kv.split('='); if (p[0] === 'q') q = decodeURIComponent(p[1] || ''); });
      q = q.trim().toLowerCase();
      if (!q) return { users: [] };
      var rec = await fetchProfile(q);
      if (!rec) return { users: [] };
      return {
        users: [{
          id: q, username: q, nickname: rec.nick || q, avatarColor: colorOf(q),
          isFriend: hasFriend(q),
          pendingOut: reqs.out.some(function (r) { return r.user.id === q; }),
          pendingIn: reqs.in.some(function (r) { return r.user.id === q; })
        }]
      };
    }
    if (pathname === '/api/friends/request') return sendRequest(body.username || body.userId);
    if (pathname === '/api/friends/respond') return respondRequest(body.requestId, body.action);
    if (pathname === '/api/friends/remove') return dropFriend(body.friendId);
    if (pathname.indexOf('/api/messages/') === 0) {
      var peerId = decodeURIComponent(pathname.slice('/api/messages/'.length));
      var list = msgsOf(peerId);
      var limit = 60;
      qs.split('&').forEach(function (kv) { var p = kv.split('='); if (p[0] === 'limit') limit = Number(p[1]) || 60; });
      var f = friends().filter(function (x) { return x.id === peerId; })[0] || { id: peerId, username: peerId, nickname: peerId, avatarColor: colorOf(peerId) };
      return {
        messages: list.slice(Math.max(0, list.length - limit)),
        peer: { id: f.id, username: f.username, nickname: f.nickname, avatarColor: f.avatarColor },
        hasMore: false
      };
    }
    if (pathname === '/api/messages' && method === 'POST') return sendMessage(body.to, body.text, body.clientId);
    if (pathname === '/api/lan') return { port: 0, publicUrl: null, local: '', urls: [] };
    throw new Error('不支持的操作');
  }

  /* ---------------- 类 socket.io 的连接对象 ---------------- */
  function connect() {
    var handlers = {};
    if (!me) { me = null; }
    var api = {
      connected: false,
      on: function (ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return api; },
      emit: function (ev, payload, ack) {
        if (ev === 'message:send') {
          sendMessage(payload.to, payload.text, payload.clientId).then(function (r) { ack && ack(r); })
            .catch(function (e) { ack && ack({ error: e.message }); });
          return;
        }
        if (ev === 'typing') { sendTyping(payload.to, payload.typing); return; }
        if (ev === 'messages:read') { markRead(payload.peerId); return; }
      },
      disconnect: function () { try { if (mq) mq.end(true); } catch (e) {} mq = null; api.connected = false; }
    };

    function fire(ev, data) { (handlers[ev] || []).forEach(function (fn) { try { fn(data); } catch (e) {} }); }

    ['connect', 'disconnect', 'presence', 'presence:list', 'message:new', 'friend:request', 'friend:added', 'friend:rejected', 'typing', 'messages:read'].forEach(function (ev) {
      on(ev, function (data) { fire(ev, data); });
    });

    openMqtt().then(function (client) {
      api.connected = true;
      resubscribe();
      client.publish(topic('p/' + me.id), '1', { qos: 1, retain: true });
      var ids = Object.keys(onlineMap).filter(function (k) { return onlineMap[k]; });
      fire('connect');
      fire('presence:list', { userIds: ids });
      emit('presence:list', { userIds: ids });
    }).catch(function (e) {
      api.connected = false;
      if (window.__kateToast) window.__kateToast(e.message);
    });

    return api;
  }

  /* ---------------- 导出 ---------------- */
  window.Net = {
    request: request,
    connect: connect,
    restore: restore,
    logout: logout,
    currentUser: function () { return me; },
    deferOffline: function () {}
  };
})();
