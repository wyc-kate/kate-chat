/* 凯特 · 无服务器数据层 v2
 * 实时通道：MQTT over WSS（公共 broker，只做转发，不做存储）
 * 可靠性：心跳判断在线 + 消息回执 + 发送方本地补发队列
 * 存储：账号会话、好友、聊天记录都在本机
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
  var LS_PENDING = 'kate.pending';
  var LS_GROUPS = 'kate.groups';

  var HEARTBEAT_MS = 6000;   // 心跳间隔
  var ONLINE_WINDOW = 20000; // 20 秒内有心跳算在线
  var RESEND_MS = 6000;      // 补发检查间隔
  var MAX_TRIES = 8;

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
  var me = null;
  var mq = null;
  var connecting = null;
  var listeners = {};
  var beatMap = {};        // userId -> 最后一次心跳时间
  var reqs = { in: [], out: [] };
  var pending = { msgs: {}, reqs: {} };  // 待补发
  var timers = { beat: null, sweep: null };

  function emit(ev, data) { (listeners[ev] || []).forEach(function (fn) { try { fn(data); } catch (e) {} }); }
  function on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); }
  function topic(p) { return NS + '/' + p; }
  function connected() { return !!(mq && mq.connected); }

  function friends() { return lsGet(LS_FRIENDS, []); }
  function saveFriends(list) { lsSet(LS_FRIENDS, list); }
  function hasFriend(id) {
    return friends().some(function (f) { return f.id === id; });
  }
  function addFriend(user) {
    var list = friends();
    if (list.some(function (f) { return f.id === user.id; })) return false;
    list.push({ id: user.id, username: user.username || user.id, nickname: user.nickname || user.id, avatarColor: user.avatarColor || colorOf(user.id), since: now() });
    saveFriends(list);
    // 新好友要马上订阅对方心跳，否则界面一直显示离线
    try { resubscribe(); } catch (e) {}
    if (connected() && mq) {
      try { mq.publish(topic('p/' + me.id), '1', { qos: 0 }); } catch (e) {}
    }
    return true;
  }
  function removeFriend(id) {
    saveFriends(friends().filter(function (f) { return f.id !== id; }));
  }
  function groups() { return lsGet(LS_GROUPS, []); }
  function saveGroups(list) { lsSet(LS_GROUPS, list); }
  function findGroup(gid) {
    var gs = groups();
    for (var i = 0; i < gs.length; i++) if (gs[i].id === gid) return gs[i];
    return null;
  }
  function upsertGroup(g) {
    if (!g || !g.id) return false;
    var gs = groups();
    var i = -1;
    for (var k = 0; k < gs.length; k++) if (gs[k].id === g.id) i = k;
    if (i < 0) { gs.push(g); saveGroups(gs); return true; }
    gs[i] = Object.assign(gs[i], g);
    saveGroups(gs);
    return false;
  }
  function isGroupPeer(id) { return String(id || '').indexOf('g:') === 0; }
  function peerOf(m) {
    if (isGroupPeer(m.to)) return m.to;
    return m.from === me.id ? m.to : m.from;
  }

  function msgsOf(peerId) { return lsGet(LS_MSGS + peerId, []); }
  function saveMsgs(peerId, list) { lsSet(LS_MSGS + peerId, list.slice(-400)); }
  function pushMessage(m) {
    var peerId = peerOf(m);
    var list = msgsOf(peerId);
    for (var i = 0; i < list.length; i++) if (list[i].id === m.id) return false;
    list.push(m);
    saveMsgs(peerId, list);
    return true;
  }
  function isOnline(id) { return !!beatMap[id] && (now() - beatMap[id]) < ONLINE_WINDOW; }

  function decorate(f) {
    var card = {
      id: f.id, username: f.username, nickname: f.nickname, avatarColor: f.avatarColor,
      online: isOnline(f.id), unread: 0, lastMessage: null
    };
    var list = msgsOf(f.id);
    var last = list[list.length - 1];
    if (last) card.lastMessage = { text: last.text, ts: last.ts, fromMe: last.from === me.id, read: !!last.read };
    var unread = 0;
    for (var i = 0; i < list.length; i++) if (list[i].from === f.id && !list[i].read) unread++;
    card.unread = unread;
    return card;
  }

  /* ---------------- 连接 ---------------- */
  function openMqtt() {
    if (connected()) return Promise.resolve(mq);
    if (connecting) return connecting;
    connecting = new Promise(function (resolve, reject) {
      var idx = 0, settled = false;
      function attempt() {
        if (settled) return;
        if (idx >= BROKERS.length) { reject(new Error('网络连不上，请检查网络后重试')); return; }
        var url = BROKERS[idx++];
        var client;
        try {
          client = window.mqtt.connect(url, {
            clientId: 'kate_' + randHex(8),
            clean: true,
            keepalive: 45,
            reconnectPeriod: 1500,
            connectTimeout: 10000,
            will: me ? { topic: topic('p/' + me.id), payload: '0', qos: 0, retain: false } : undefined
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
        }, 11000);
      }
      attempt();
    });
    connecting.catch(function () { connecting = null; });
    return connecting;
  }

  function bind(client) {
    client.on('message', function (t, payload) { route(t, payload.toString()); });
    client.on('close', function () {
      stopHeartbeat();
      emit('disconnect');
      clearTimeout(timers.revive);
      if (window.__kateClosed) return;
      timers.revive = setTimeout(function () {
        if (!connected() && me) openMqtt().catch(function () {});
      }, 5000);
    });
    client.on('connect', function () {
      resubscribe();
      startHeartbeat();
      emit('connect');
      emit('presence:list', { userIds: onlineIds() });
    });
  }

  function onlineIds() { return Object.keys(beatMap).filter(isOnline); }

  function resubscribe() {
    if (!mq || !me) return;
    var list = ['m/' + me.id, 'k/' + me.id + '/#', 'fr/' + me.id, 'frr/' + me.id, 'fl/' + me.id, 'r/' + me.id, 't/' + me.id, 'gi/' + me.id, 'gu/' + me.id];
    friends().forEach(function (f) { list.push('p/' + f.id); });
    groups().forEach(function (g) { list.push('g/' + g.id); });
    mq.subscribe(list.map(topic), { qos: 1 });
  }

  function startHeartbeat() {
    stopHeartbeat();
    function beat() {
      if (!connected() || !me) return;
      try { mq.publish(topic('p/' + me.id), '1', { qos: 0 }); } catch (e) {}
    }
    beat();
    timers.beat = setInterval(beat, HEARTBEAT_MS);
    if (!timers.sweep) {
      timers.sweep = setInterval(function () {
        var changed = false;
        var ids = Object.keys(beatMap);
        for (var k = 0; k < ids.length; k++) {
          var id = ids[k];
          var was = beatMap[id] > 0;
          var on = isOnline(id);
          if (was && !on) { beatMap[id] = 0; changed = true; emit('presence', { userId: id, online: false }); }
        }
        flushPending();
        if (changed) emit('presence:list', { userIds: onlineIds() });
      }, 5000);
    }
  }
  function stopHeartbeat() { if (timers.beat) { clearInterval(timers.beat); timers.beat = null; } }

  /* ---------------- 收包 ---------------- */
  function route(t, body) {
    if (!me) return;
    var p = topic('');
    try {
      if (t === topic('m/' + me.id)) { incomingMsg(JSON.parse(body)); return; }
      if (t.indexOf(topic('k/' + me.id + '/')) === 0) { ackMsg(t.slice(topic('k/' + me.id + '/').length)); return; }
      if (t === topic('fr/' + me.id)) { incomingReq(JSON.parse(body)); return; }
      if (t === topic('frr/' + me.id)) { incomingResp(JSON.parse(body)); return; }
      if (t === topic('fl/' + me.id)) { incomingFriendRecord(JSON.parse(body)); return; }
      if (t === topic('gi/' + me.id)) { incomingGroupInvite(JSON.parse(body)); return; }
      if (t === topic('gu/' + me.id)) { incomingGroupUpdate(JSON.parse(body)); return; }
      if (t.indexOf(p + 'g/') === 0) { incomingGroupMsg(t.slice((p + 'g/').length), JSON.parse(body)); return; }
      if (t === topic('r/' + me.id)) { incomingRead(JSON.parse(body)); return; }
      if (t === topic('t/' + me.id)) { incomingTyping(JSON.parse(body)); return; }
      if (t.indexOf(p + 'p/') === 0) {
        var uid = t.slice((p + 'p/').length);
        if (body === '1') {
          var wasOffline = !isOnline(uid);
          beatMap[uid] = now();
          if (wasOffline) {
            emit('presence', { userId: uid, online: true });
            flushPending();
          }
        } else {
          beatMap[uid] = 0;
          emit('presence', { userId: uid, online: false });
        }
        return;
      }
    } catch (e) { /* 坏包忽略 */ }
  }

  function incomingMsg(m) {
    if (!m || !m.id || !m.from || m.from === me.id) return;
    // 回执：告诉对方已收到
    try { mq.publish(topic('k/' + m.from + '/' + m.id), '1', { qos: 0 }); } catch (e) {}
    var fresh = pushMessage(m);
    if (fresh) {
      emit('message:new', {
        message: m,
        peer: { id: m.from, username: m.from, nickname: m.fromName || m.from, avatarColor: colorOf(m.from) }
      });
      if (!hasFriend(m.from)) {
        // 陌生人发来消息：自动建立好友关系，免得对方看不到你
        addFriend({ id: m.from, username: m.from, nickname: m.fromName || m.from });
        resubscribe();
        emit('friend:added', { user: { id: m.from, username: m.from, nickname: m.fromName || m.from, avatarColor: colorOf(m.from) }, online: true });
      }
    }
  }

  function ackMsg(msgId) {
    if (pending.msgs[msgId]) {
      delete pending.msgs[msgId];
      savePending();
    }
  }

  function incomingGroupMsg(gid, m) {
    if (!m || !m.id || m.from === me.id) return;
    if (!findGroup(gid)) return;
    try { mq.publish(topic('k/' + m.from + '/' + m.id), '1', { qos: 0 }); } catch (e) {}
    var msg = Object.assign({}, m, { to: 'g:' + gid });
    var fresh = pushMessage(msg);
    if (fresh) {
      emit('message:new', {
        message: msg,
        peer: { id: 'g:' + gid, group: true, gid: gid }
      });
    }
  }

  function incomingGroupInvite(g) {
    if (!g || !g.id || !g.name) return;
    var existed = findGroup(g.id);
    upsertGroup({ id: g.id, name: g.name, owner: g.owner, members: g.members || [], color: g.color, joinedAt: now() });
    resubscribe();
    if (g.invId && g.owner) {
      try { mq.publish(topic('k/' + g.owner + '/' + g.invId), '1', { qos: 0 }); } catch (e) {}
    }
    if (!existed) emit('group:added', { group: findGroup(g.id) });
  }

  function incomingGroupUpdate(g) {
    if (!g || !g.id) return;
    var cur = findGroup(g.id);
    if (!cur) return;
    if (g.members && g.members.indexOf(me.id) < 0) {
      saveGroups(groups().filter(function (x) { return x.id !== g.id; }));
      resubscribe();
      emit('group:removed', { group: g });
      return;
    }
    upsertGroup(g);
    emit('group:updated', { group: findGroup(g.id) });
  }

  function incomingReq(r) {
    if (!r || !r.from || r.from === me.id) return;
    var list = reqs.in.filter(function (x) { return x.id !== r.id; });
    list.push({ id: r.id, createdAt: r.ts || now(), incoming: true, user: { id: r.from, username: r.from, nickname: r.fromNick || r.from, avatarColor: colorOf(r.from) } });
    reqs.in = list;
    lsSet(LS_REQS, reqs);
    emit('friend:request', { id: r.id, createdAt: r.ts || now(), incoming: true, user: { id: r.from, username: r.from, nickname: r.fromNick || r.from, avatarColor: colorOf(r.from) } });
    try { mq.publish(topic('k/' + r.from + '/' + r.id), '1', { qos: 0 }); } catch (e) {}
  }

  function incomingResp(r) {
    if (!r || !r.by || !r.by.id) return;
    if (pending.reqs[r.id]) { delete pending.reqs[r.id]; savePending(); }
    reqs.out = reqs.out.filter(function (x) { return x.id !== r.id; });
    lsSet(LS_REQS, reqs);
    if (r.action === 'accept') {
      var added = addFriend(r.by);
      if (added) {
        resubscribe();
        emit('friend:added', { user: { id: r.by.id, username: r.by.id, nickname: r.by.nickname || r.by.id, avatarColor: colorOf(r.by.id) }, online: isOnline(r.by.id) });
      }
    } else {
      emit('friend:rejected', { user: { id: r.by.id, username: r.by.id, nickname: r.by.nickname || r.by.id } });
    }
  }

  function incomingFriendRecord(rec) {
    if (!rec || !rec.id || rec.id === me.id) return;
    if (hasFriend(rec.id)) return;
    var user = { id: rec.id, username: rec.id, nickname: rec.nick || rec.id, avatarColor: colorOf(rec.id) };
    addFriend(user);
    resubscribe();
    emit('friend:added', { user: user, online: isOnline(rec.id) });
  }

  function incomingRead(r) {
    if (!r || !r.by) return;
    var list = msgsOf(r.by);
    var changed = false;
    for (var i = 0; i < list.length; i++) if (list[i].from === me.id && !list[i].read) { list[i].read = true; changed = true; }
    if (changed) saveMsgs(r.by, list);
    emit('messages:read', { by: r.by, peerId: r.by });
  }

  function incomingTyping(r) {
    if (!r || !r.from) return;
    emit('typing', { from: r.from, typing: !!r.typing });
  }

  /* ---------------- 发送 ---------------- */
  function savePending() { lsSet(LS_PENDING, pending); }

  function publishMsg(m) {
    try {
      var target = isGroupPeer(m.to) ? topic('g/' + String(m.to).slice(2)) : topic('m/' + m.to);
      mq.publish(target, JSON.stringify(m), { qos: 1 });
    } catch (e) {}
  }

  function sendMessage(to, text, clientId, extra) {
    if (!me) return Promise.reject(new Error('请先登录'));
    var msg = { id: clientId || uuid(), from: me.id, fromName: me.nickname, to: to, text: String(text || '').slice(0, 2000), ts: now(), read: false };
    if (extra && extra.type) {
      msg.type = extra.type;
      if (extra.dataUrl) msg.dataUrl = extra.dataUrl;
      if (extra.w) msg.w = extra.w;
      if (extra.h) msg.h = extra.h;
      if (extra.emoji) msg.emoji = extra.emoji;
    }
    pushMessage(msg);
    pending.msgs[msg.id] = { kind: 'msg', to: to, tries: 1, at: now(), payload: msg };
    savePending();
    if (!connected()) return Promise.resolve({ ok: true, queued: true });
    publishMsg(msg);
    return Promise.resolve({ ok: true, message: msg });
  }

  function queueGroupInvites(g, targets) {
    (targets || []).forEach(function (uid) {
      var id = 'gi_' + g.id + '_' + uid;
      pending.reqs[id] = {
        kind: 'gi', to: uid, tries: 0, at: 0,
        payload: { id: g.id, name: g.name, owner: g.owner, members: g.members, color: g.color, invId: id }
      };
    });
    savePending();
    flushPending();
  }

  function flushPending() {
    if (!connected()) return;
    var changed = false, id;
    for (id in pending.msgs) {
      var it = pending.msgs[id];
      if (!it) continue;
      if (it.tries >= MAX_TRIES) { delete pending.msgs[id]; changed = true; continue; }
      if (now() - it.at < RESEND_MS) continue;
      if (!isGroupPeer(it.to) && !isOnline(it.to)) continue;   // 对方不在线就先存着
      it.tries++; it.at = now();
      publishMsg(it.payload);
      changed = true;
    }
    for (id in pending.reqs) {
      var r = pending.reqs[id];
      if (!r) continue;
      if (r.tries >= MAX_TRIES) { delete pending.reqs[id]; changed = true; continue; }
      if (r.at && now() - r.at < RESEND_MS) continue;
      // fr/ 与 gi/ 是每人固定订阅的通道，不需要对方先成为好友或已在线
      if (r.kind !== 'gi' && r.kind !== 'gu' && r.kind !== 'req' && !isOnline(r.to)) continue;
      r.tries++; r.at = now();
      var t = r.kind === 'gi' ? 'gi/' + r.to : (r.kind === 'gu' ? 'gu/' + r.to : 'fr/' + r.to);
      try { mq.publish(topic(t), JSON.stringify(r.payload), { qos: 1 }); } catch (e) {}
      changed = true;
    }
    if (changed) savePending();
  }

  function sendRequest(username) {
    var target = String(username || '').trim().toLowerCase();
    if (!me) return Promise.reject(new Error('请先登录'));
    if (target === me.id) return Promise.reject(new Error('不能加自己为好友'));
    if (hasFriend(target)) return Promise.reject(new Error('你们已经是好友了'));
    var id = uuid();
    var req = { id: id, from: me.id, fromNick: me.nickname, ts: now() };
    reqs.out.push({ id: id, createdAt: req.ts, incoming: false, user: { id: target, username: target, nickname: target, avatarColor: colorOf(target) } });
    lsSet(LS_REQS, reqs);
    pending.reqs[id] = { kind: 'req', to: target, tries: 0, at: 0, payload: req };
    savePending();
    if (connected()) {
      try { mq.publish(topic('fr/' + target), JSON.stringify(req), { qos: 1 }); } catch (e) {}
      pending.reqs[id].tries = 1; pending.reqs[id].at = now(); savePending();
    }
    return Promise.resolve({ ok: true, request: { id: id, status: 'pending' }, online: isOnline(target) });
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
    try {
      mq.publish(topic('frr/' + item.user.id), JSON.stringify({ id: requestId, action: accept ? 'accept' : 'reject', by: by, ts: now() }), { qos: 1 });
      if (accept) mq.publish(topic('fl/' + item.user.id), JSON.stringify({ id: me.id, nick: me.nickname, ts: now() }), { qos: 1 });
    } catch (e) {}
    if (accept) resubscribe();
    return Promise.resolve({ ok: true, accepted: accept, friend: accept ? item.user : null });
  }

  function createGroup(name, members) {
    if (!me) return Promise.reject(new Error('请先登录'));
    var nm = String(name || '').trim().slice(0, 20);
    if (!nm) return Promise.reject(new Error('给群聊起个名字'));
    var mem = (members || []).filter(function (x) { return x && x !== me.id; });
    if (!mem.length) return Promise.reject(new Error('至少选一位好友'));
    var gid = randHex(6);
    var g = { id: gid, name: nm, owner: me.id, members: [me.id].concat(mem), color: colorOf(nm), createdAt: now() };
    upsertGroup(g);
    queueGroupInvites(g, mem);
    resubscribe();
    return Promise.resolve({ ok: true, group: g });
  }

  function renameGroup(gid, name) {
    var g = findGroup(gid);
    if (!g) return Promise.reject(new Error('群聊不存在'));
    g.name = String(name || '').trim().slice(0, 20) || g.name;
    upsertGroup(g);
    broadcastGroup(g);
    return Promise.resolve({ ok: true, group: g });
  }

  function inviteToGroup(gid, members) {
    var g = findGroup(gid);
    if (!g) return Promise.reject(new Error('群聊不存在'));
    var add = (members || []).filter(function (x) { return x && g.members.indexOf(x) < 0; });
    if (!add.length) return Promise.reject(new Error('这些人已经在群里了'));
    g.members = g.members.concat(add);
    upsertGroup(g);
    queueGroupInvites(g, add);
    broadcastGroup(g);
    return Promise.resolve({ ok: true, group: g });
  }

  function removeMember(gid, memberId) {
    var g = findGroup(gid);
    if (!g) return Promise.reject(new Error('群聊不存在'));
    if (g.owner !== me.id) return Promise.reject(new Error('只有群主能移除成员'));
    if (memberId === me.id) return Promise.reject(new Error('群主不能移除自己，请直接退出群聊'));
    if (g.members.indexOf(memberId) < 0) return Promise.reject(new Error('这个人不在群里'));
    g.members = g.members.filter(function (x) { return x !== memberId; });
    upsertGroup(g);
    queueGroupUpdate(g, [memberId]);
    broadcastGroup(g);
    return Promise.resolve({ ok: true, group: g });
  }

  function queueGroupUpdate(g, targets) {
    (targets || []).forEach(function (uid) {
      if (!uid || uid === me.id) return;
      var id = 'gu_' + g.id + '_' + uid + '_' + randHex(3);
      pending.reqs[id] = { kind: 'gu', to: uid, tries: 0, at: 0, payload: { id: g.id, name: g.name, owner: g.owner, members: g.members, color: g.color } };
    });
    savePending();
    flushPending();
  }

  function broadcastGroup(g) {
    queueGroupUpdate(g, g.members);
  }

  function leaveGroup(gid) {
    var g = findGroup(gid);
    if (!g) return Promise.reject(new Error('群聊不存在'));
    g.members = g.members.filter(function (x) { return x !== me.id; });
    saveGroups(groups().filter(function (x) { return x.id !== gid; }));
    queueGroupUpdate({ id: gid, name: g.name, owner: g.owner, members: g.members, color: g.color }, g.members);
    return Promise.resolve({ ok: true });
  }

  function dropFriend(peerId) {
    removeFriend(peerId);
    return { ok: true };
  }

  function markRead(peerId) {
    var list = msgsOf(peerId);
    var changed = false;
    for (var i = 0; i < list.length; i++) if (list[i].from === peerId && !list[i].read) { list[i].read = true; changed = true; }
    if (changed) saveMsgs(peerId, list);
    if (connected()) { try { mq.publish(topic('r/' + peerId), JSON.stringify({ by: me.id, ts: now() }), { qos: 0 }); } catch (e) {} }
  }

  function sendTyping(peerId, typing) {
    if (!connected()) return;
    try { mq.publish(topic('t/' + peerId), JSON.stringify({ from: me.id, typing: !!typing }), { qos: 0 }); } catch (e) {}
  }

  /* ---------------- 注册 / 登录 ---------------- */
  function checkName(name) {
    if (!/^[a-zA-Z0-9_]{3,16}$/.test(name)) throw new Error('账号需为 3-16 位字母、数字或下划线');
  }

  function fetchProfile(username, timeoutMs) {
    return new Promise(function (resolve) {
      if (!connected()) { resolve(null); return; }
      var t = topic('u/' + username);
      var done = false;
      function finish(v) { if (done) return; done = true; try { mq.unsubscribe(t); } catch (e) {} resolve(v); }
      try {
        mq.subscribe(t, { qos: 1 });
        var h = function (tt, payload) { if (tt === t) { try { finish(JSON.parse(payload.toString())); } catch (e) { finish(null); } } };
        mq.on('message', h);
        setTimeout(function () { mq.removeListener('message', h); finish(null); }, timeoutMs || 2500);
      } catch (e) { resolve(null); }
    });
  }

  function declareProfile(name, rec) {
    if (!connected()) return;
    try { mq.publish(topic('u/' + name), JSON.stringify(rec), { qos: 1, retain: true }); } catch (e) {}
  }

  async function register(username, password, nickname) {
    var name = String(username || '').trim().toLowerCase();
    checkName(name);
    if (!password || password.length < 6) throw new Error('密码至少 6 位');
    var exist = await fetchProfile(name, 2500);
    if (exist && exist.hash) throw new Error('这个账号已经有人用了，换一个');
    var salt = randHex(8);
    var rec = { v: 1, salt: salt, hash: derive(password, salt), nick: (nickname || username || name).slice(0, 20), at: now() };
    declareProfile(name, rec);
    me = { id: name, username: name, nickname: rec.nick, avatarColor: colorOf(name) };
    lsSet(LS_SESSION, { username: name, nick: rec.nick, hash: rec.hash, salt: salt });
    return { token: name, user: me };
  }

  async function login(username, password) {
    window.__kateClosed = false;
    var name = String(username || '').trim().toLowerCase();
    checkName(name);
    if (!password || password.length < 6) throw new Error('密码至少 6 位');
    var rec = await fetchProfile(name, 2500);
    var local = lsGet(LS_SESSION, null);
    if (rec && rec.hash) {
      if (derive(password, rec.salt) !== rec.hash) throw new Error('密码不对');
    } else if (local && local.username === name && local.hash) {
      if (derive(password, local.salt) !== local.hash) throw new Error('密码不对');
    }
    var nick = (rec && rec.nick) || (local && local.username === name ? local.nick : name) || name;
    me = { id: name, username: name, nickname: nick, avatarColor: colorOf(name) };
    lsSet(LS_SESSION, { username: name, nick: nick, hash: (rec && rec.hash) || (local && local.hash), salt: (rec && rec.salt) || (local && local.salt) });
    return { token: name, user: me };
  }

  function restore() {
    window.__kateClosed = false;
    var s = lsGet(LS_SESSION, null);
    if (s && s.username) {
      me = { id: s.username, username: s.username, nickname: s.nick || s.username, avatarColor: colorOf(s.username) };
      return s.username;
    }
    return '';
  }

  function logout() {
    try {
      if (mq) {
        if (me) mq.publish(topic('p/' + me.id), '0', { qos: 0 });
        mq.end(true);
      }
    } catch (e) {}
    stopHeartbeat();
    mq = null; me = null;
    localStorage.removeItem(LS_SESSION);
  }

  function bootstrap() {
    var fs = friends().map(decorate);
    fs.sort(function (a, b) { return (b.lastMessage ? b.lastMessage.ts : 0) - (a.lastMessage ? a.lastMessage.ts : 0); });
    return {
      user: me,
      groups: groups().map(function (g) {
        var last = msgsOf('g:' + g.id).slice(-1)[0];
        var unread = 0;
        var list = msgsOf('g:' + g.id);
        for (var i = 0; i < list.length; i++) if (list[i].from !== me.id && !list[i].read) unread++;
        return {
          id: g.id, name: g.name, owner: g.owner, members: g.members, color: g.color,
          group: true, unread: unread,
          lastMessage: last ? { text: last.text, ts: last.ts, fromMe: last.from === me.id, fromName: last.fromName, read: !!last.read } : null
        };
      }),
      friends: fs,
      requests: reqs.in.map(function (r) { return { id: r.id, createdAt: r.createdAt, incoming: true, user: r.user }; })
        .concat(reqs.out.map(function (r) { return { id: r.id, createdAt: r.createdAt, incoming: false, user: r.user }; }))
    };
  }

  /* ---------------- HTTP 风格路由 ---------------- */
  async function request(pathname, options) {
    options = options || {};
    var body = {};
    if (options.body) { try { body = JSON.parse(options.body); } catch (e) {} }
    var method = (options.method || 'GET').toUpperCase();
    var qs = '';
    var qi = pathname.indexOf('?');
    if (qi >= 0) { qs = pathname.slice(qi + 1); pathname = pathname.slice(0, qi); }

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
      if (!/^[a-zA-Z0-9_]{3,16}$/.test(q)) return { users: [] };
      if (q === me.id) return { users: [] };
      var rec2 = await fetchProfile(q, 2000);
      return {
        users: [{
          id: q, username: q,
          nickname: (rec2 && rec2.nick) || q,
          avatarColor: colorOf(q),
          isFriend: hasFriend(q),
          pendingOut: reqs.out.some(function (r) { return r.user.id === q; }),
          pendingIn: reqs.in.some(function (r) { return r.user.id === q; }),
          online: isOnline(q),
          verified: !!(rec2 && rec2.hash)
        }]
      };
    }
    if (pathname === '/api/friends/request') return sendRequest(body.username || body.userId);
    if (pathname === '/api/friends/respond') return respondRequest(body.requestId, body.action);
    if (pathname === '/api/friends/remove') return dropFriend(body.friendId);
    if (pathname === '/api/groups') return { groups: groups() };
    if (pathname === '/api/groups/create') return createGroup(body.name, body.members);
    if (pathname === '/api/groups/rename') return renameGroup(body.gid, body.name);
    if (pathname === '/api/groups/invite') return inviteToGroup(body.gid, body.members);
    if (pathname === '/api/groups/leave') return leaveGroup(body.gid);
    if (pathname === '/api/groups/remove') return removeMember(body.gid, body.memberId);
    if (pathname.indexOf('/api/messages/') === 0) {
      var peerId = decodeURIComponent(pathname.slice('/api/messages/'.length));
      var list = msgsOf(peerId);
      var limit = 80;
      qs.split('&').forEach(function (kv) { var p = kv.split('='); if (p[0] === 'limit') limit = Number(p[1]) || 80; });
      var f = friends().filter(function (x) { return x.id === peerId; })[0];
      if (!f && isGroupPeer(peerId)) {
        var g2 = findGroup(peerId.slice(2));
        f = g2 ? { id: peerId, username: g2.name, nickname: g2.name, avatarColor: g2.color || colorOf(g2.name) } : null;
      }
      if (!f) f = { id: peerId, username: peerId, nickname: peerId, avatarColor: colorOf(peerId) };
      return {
        messages: list.slice(Math.max(0, list.length - limit)),
        peer: { id: f.id, username: f.username, nickname: f.nickname, avatarColor: f.avatarColor },
        hasMore: false,
        online: isOnline(peerId)
      };
    }
    if (pathname === '/api/messages' && method === 'POST') {
      return sendMessage(body.to, body.text, body.clientId, body.extra || null);
    }
    if (pathname === '/api/lan') return { port: 0, publicUrl: null, local: '', urls: [] };
    throw new Error('不支持的操作');
  }

  /* ---------------- 连接对象（兼容原来的 socket 用法） ---------------- */
  function connect() {
    var handlers = {};
    var api = {
      connected: false,
      on: function (ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return api; },
      emit: function (ev, payload, ack) {
        if (ev === 'message:send') {
          sendMessage(payload.to, payload.text, payload.clientId, payload).then(function (r) { ack && ack(r); })
            .catch(function (e) { ack && ack({ error: e.message }); });
          return;
        }
        if (ev === 'typing') { sendTyping(payload.to, payload.typing); return; }
        if (ev === 'messages:read') { markRead(payload.peerId); return; }
      },
      disconnect: function () {
        window.__kateClosed = true;
        clearTimeout(retryTimer);
        clearTimeout(timers.revive);
        try { if (mq) mq.end(true); } catch (e) {}
        stopHeartbeat();
        mq = null;
      }
    };
    function fire(ev, data) { (handlers[ev] || []).forEach(function (fn) { try { fn(data); } catch (e) {} }); }
    ['connect', 'disconnect', 'presence', 'presence:list', 'message:new', 'friend:request', 'friend:added', 'friend:rejected', 'typing', 'messages:read', 'group:added', 'group:updated', 'group:removed'].forEach(function (ev) {
      on(ev, function (data) { fire(ev, data); });
    });

    var retryTimer = null;
    function start() {
      openMqtt().then(function () {
        startHeartbeat();
        resubscribe();
        fire('connect');
        fire('presence:list', { userIds: onlineIds() });
      }).catch(function () {
        if (window.__kateToast) window.__kateToast('聊天通道连不上，正在后台重试…');
        clearTimeout(retryTimer);
        retryTimer = setTimeout(function () { if (!connected() && me) start(); }, 4000);
      });
    }
    start();

    try {
      Object.defineProperty(api, 'connected', {
        get: function () { return connected(); },
        set: function () {},
        configurable: true
      });
    } catch (e) {}
    return api;
  }

  /* 恢复上次没送达的消息 */
  (function restorePending() {
    var p = lsGet(LS_PENDING, null);
    if (p) { pending = { msgs: p.msgs || {}, reqs: p.reqs || {} }; }
  })();

  window.Net = {
    request: request,
    connect: connect,
    restore: restore,
    logout: logout,
    currentUser: function () { return me; },
    isOnline: isOnline,
    debug: function () {
      return {
        me: me && me.id,
        connected: connected(),
        online: onlineIds(),
        pendingMsgs: Object.keys(pending.msgs).length,
        pendingReqs: Object.keys(pending.reqs).length,
        groups: groups().map(function (g) { return g.id + ':' + g.name + '(' + g.members.length + ')'; })
      };
    }
  };
})();
