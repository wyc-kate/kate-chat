'use strict';

/* ------------------------------------------------------------------ */
/* 状态                                                                */
/* ------------------------------------------------------------------ */

const state = {
  token: localStorage.getItem('chat_token') || '',
  me: null,
  friends: [],
  requests: [],
  online: new Set(),
  currentPeerId: null,
  messages: {}, // peerId -> message[]
  typingTimer: null,
  typingFrom: null,
  socket: null,
  searchTimer: null,
};

const $ = (id) => document.getElementById(id);

/** 服务器基地址：留空 = 页面和接口同源；APK / 跨域部署时由 config.js 指定 */
const API_BASE = (window.KATE_CONFIG && window.KATE_CONFIG.server
  ? window.KATE_CONFIG.server.replace(/\/+$/, '')
  : '');

const els = {
  authView: $('authView'),
  appView: $('appView'),
  loginForm: $('loginForm'),
  registerForm: $('registerForm'),
  authError: $('authError'),
  authError2: $('authError2'),
  tabLogin: $('tabLogin'),
  tabRegister: $('tabRegister'),
  meAvatar: $('meAvatar'),
  meName: $('meName'),
  meSub: $('meSub'),
  logoutBtn: $('logoutBtn'),
  searchInput: $('searchInput'),
  searchResults: $('searchResults'),
  tabFriends: $('tabFriends'),
  tabRequests: $('tabRequests'),
  reqBadge: $('reqBadge'),
  friendsList: $('friendsList'),
  requestsList: $('requestsList'),
  chatEmpty: $('chatEmpty'),
  chatMain: $('chatMain'),
  peerAvatar: $('peerAvatar'),
  peerName: $('peerName'),
  peerStatus: $('peerStatus'),
  messages: $('messages'),
  typingHint: $('typingHint'),
  msgInput: $('msgInput'),
  sendBtn: $('sendBtn'),
  toast: $('toast'),
  backBtn: $('backBtn'),
};

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function initial(name) {
  const s = String(name || '').trim();
  return s ? s.slice(0, 1).toUpperCase() : '?';
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function fmtClock(ts) {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function fmtDayLabel(ts) {
  const d = new Date(ts);
  const now = new Date();
  const key = dayKey(ts);
  if (key === dayKey(now)) return '今天';
  if (key === dayKey(now.getTime() - 86400000)) return '昨天';
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function fmtListTime(ts) {
  if (!ts) return '';
  const now = Date.now();
  if (dayKey(ts) === dayKey(now)) return fmtClock(ts);
  if (dayKey(ts) === dayKey(now - 86400000)) return '昨天';
  if (now - ts < 6 * 86400000) return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][new Date(ts).getDay()];
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

let toastTimer = null;
function toast(text) {
  els.toast.textContent = text;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2400);
}

function avatarHtml(user, options = {}) {
  const bg = user.avatarColor || '#4f7cf7';
  const online = options.online;
  const cls = options.small ? 'avatar small' : 'avatar';
  return `<div class="${cls}" style="background:${bg}">${escapeHtml(initial(user.nickname || user.username))}${
    online ? '<span class="online-mark"></span>' : ''
  }</div>`;
}

/* ------------------------------------------------------------------ */
/* 接口请求                                                            */
/* ------------------------------------------------------------------ */

async function api(pathname, options = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(API_BASE + pathname, Object.assign({}, options, { headers }));
  let data = null;
  try {
    data = await res.json();
  } catch (_) {}
  if (!res.ok) {
    const err = new Error((data && data.error) || `请求失败（${res.status}）`);
    err.status = res.status;
    throw err;
  }
  return data || {};
}

/* ------------------------------------------------------------------ */
/* 登录 / 注册                                                         */
/* ------------------------------------------------------------------ */

function switchAuthTab(name) {
  const isLogin = name === 'login';
  els.tabLogin.classList.toggle('active', isLogin);
  els.tabRegister.classList.toggle('active', !isLogin);
  els.loginForm.hidden = !isLogin;
  els.registerForm.hidden = isLogin;
  els.authError.textContent = '';
  els.authError2.textContent = '';
}

els.tabLogin.addEventListener('click', () => switchAuthTab('login'));
els.tabRegister.addEventListener('click', () => switchAuthTab('register'));

els.loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.authError.textContent = '';
  const btn = els.loginForm.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const data = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({
        username: $('loginUsername').value.trim(),
        password: $('loginPassword').value,
      }),
    });
    onAuthed(data.token);
  } catch (err) {
    els.authError.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

els.registerForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.authError2.textContent = '';
  const btn = els.registerForm.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const data = await api('/api/register', {
      method: 'POST',
      body: JSON.stringify({
        username: $('regUsername').value.trim(),
        nickname: $('regNickname').value.trim(),
        password: $('regPassword').value,
      }),
    });
    onAuthed(data.token);
  } catch (err) {
    els.authError2.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

function onAuthed(token) {
  state.token = token;
  localStorage.setItem('chat_token', token);
  boot();
}

els.logoutBtn.addEventListener('click', async () => {
  try {
    await api('/api/logout', { method: 'POST' });
  } catch (_) {}
  if (state.socket) state.socket.disconnect();
  localStorage.removeItem('chat_token');
  location.reload();
});

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  if (!state.token) return;
  try {
    const data = await api('/api/bootstrap');
    state.me = data.user;
    state.friends = data.friends;
    state.requests = data.requests;
    state.online = new Set(data.friends.filter((f) => f.online).map((f) => f.id));
    els.authView.hidden = true;
    els.appView.hidden = false;
    renderMe();
    renderFriends();
    renderRequests();
    connectSocket();
  } catch (err) {
    if (err.status === 401) {
      localStorage.removeItem('chat_token');
      state.token = '';
      els.authView.hidden = false;
      els.appView.hidden = true;
      return;
    }
    toast(err.message);
  }
}

function renderMe() {
  const name = state.me.nickname || state.me.username;
  els.meAvatar.textContent = initial(name);
  els.meAvatar.style.background = state.me.avatarColor || '#4f7cf7';
  els.meName.textContent = name;
  els.meSub.textContent = `@${state.me.username}`;
}

/* ------------------------------------------------------------------ */
/* Socket                                                              */
/* ------------------------------------------------------------------ */

function connectSocket() {
  const socket = API_BASE ? io(API_BASE, { auth: { token: state.token } }) : io({ auth: { token: state.token } });
  state.socket = socket;

  socket.on('connect', () => {
    els.meSub.textContent = `@${state.me.username} · 已连接`;
  });
  socket.on('disconnect', () => {
    els.meSub.textContent = `@${state.me.username} · 连接中断，正在重连`;
  });
  socket.on('connect_error', () => {
    els.meSub.textContent = `@${state.me.username} · 连接失败，正在重试`;
  });

  socket.on('presence:list', ({ userIds }) => {
    state.online = new Set(userIds);
    refreshPresence();
  });

  socket.on('presence', ({ userId, online }) => {
    if (online) state.online.add(userId);
    else state.online.delete(userId);
    refreshPresence();
  });

  socket.on('message:new', ({ message, peer }) => {
    const peerId = peer.id;
    upsertFriend(peer);
    const friend = state.friends.find((f) => f.id === peerId);
    if (friend) {
      friend.lastMessage = {
        text: message.text,
        ts: message.ts,
        fromMe: message.from === state.me.id,
        read: message.read,
      };
    }

    const isCurrent = state.currentPeerId === peerId;
    if (isCurrent) {
      if (!state.messages[peerId]) state.messages[peerId] = [];
      if (!state.messages[peerId].some((m) => m.id === message.id)) {
        state.messages[peerId].push(message);
        appendMessage(message);
      }
      if (message.from === peerId) markRead(peerId);
      if (friend) friend.unread = 0;
    } else if (message.from === peerId) {
      if (friend) friend.unread = (friend.unread || 0) + 1;
      toast(`${peer.nickname || peer.username}：${message.text.slice(0, 40)}`);
    }

    sortFriends();
    renderFriends();
    updateTitle();
  });

  socket.on('friend:request', (request) => {
    if (state.requests.some((r) => r.id === request.id)) return;
    state.requests.unshift(request);
    renderRequests();
    toast(`${request.user.nickname || request.user.username} 请求添加你为好友`);
  });

  socket.on('friend:added', ({ user, online }) => {
    upsertFriend(user);
    if (online) state.online.add(user.id);
    state.requests = state.requests.filter((r) => r.user.id !== user.id);
    if (els.requestsList.hidden === false) renderRequests();
    sortFriends();
    renderFriends();
    refreshPresence();
    toast(`你和 ${user.nickname || user.username} 已经是好友了`);
  });

  socket.on('friend:rejected', ({ user }) => {
    state.requests = state.requests.filter((r) => r.user.id !== user.id);
    renderRequests();
    toast(`${user.nickname || user.username} 暂时没有通过你的好友申请`);
  });

  socket.on('typing', ({ from, typing }) => {
    if (from !== state.currentPeerId) return;
    state.typingFrom = typing ? from : null;
    renderTyping();
    clearTimeout(state.typingTimer);
    if (typing) {
      state.typingTimer = setTimeout(() => {
        state.typingFrom = null;
        renderTyping();
      }, 4000);
    }
  });

  socket.on('messages:read', ({ by }) => {
    const list = state.messages[by];
    if (!list) return;
    let changed = false;
    for (const m of list) {
      if (m.from === state.me.id && !m.read) {
        m.read = true;
        changed = true;
      }
    }
    if (changed && state.currentPeerId === by) rerenderMessages();
  });
}

function refreshPresence() {
  renderFriends();
  if (state.currentPeerId) renderPeerHeader();
}

/* ------------------------------------------------------------------ */
/* 好友列表                                                            */
/* ------------------------------------------------------------------ */

function sortFriends() {
  state.friends.sort((a, b) => (b.lastMessage?.ts || 0) - (a.lastMessage?.ts || 0));
}

function upsertFriend(user) {
  if (!user || !user.id) return;
  const existing = state.friends.find((f) => f.id === user.id);
  if (existing) {
    Object.assign(existing, { nickname: user.nickname, username: user.username, avatarColor: user.avatarColor });
    return;
  }
  state.friends.push({
    id: user.id,
    username: user.username,
    nickname: user.nickname,
    avatarColor: user.avatarColor,
    online: state.online.has(user.id),
    unread: 0,
    lastMessage: null,
  });
}

function renderFriends() {
  if (!state.friends.length) {
    els.friendsList.innerHTML =
      '<div class="list-empty">还没有好友<br />在上方搜索账号或昵称，添加第一位好友</div>';
    return;
  }
  els.friendsList.innerHTML = state.friends
    .map((f) => {
      const online = state.online.has(f.id);
      const preview = f.lastMessage
        ? `${f.lastMessage.fromMe ? '我：' : ''}${escapeHtml(f.lastMessage.text)}`
        : '你们已经是好友，打个招呼吧';
      const unread = f.unread ? `<span class="badge">${f.unread > 99 ? '99+' : f.unread}</span>` : '';
      return `
        <div class="friend ${state.currentPeerId === f.id ? 'active' : ''}" data-id="${f.id}">
          ${avatarHtml(f)}
          <div class="info">
            <div class="row1">
              <span class="name">${escapeHtml(f.nickname || f.username)}</span>
              <span class="time">${f.lastMessage ? fmtListTime(f.lastMessage.ts) : ''}</span>
            </div>
            <div class="row2">
              <span class="preview">${preview}</span>
              ${unread}
            </div>
          </div>
          ${online ? '<span class="dot"></span>' : ''}
        </div>`;
    })
    .join('');

  els.friendsList.querySelectorAll('.friend').forEach((node) => {
    node.addEventListener('click', () => openChat(node.dataset.id));
  });
  updateTitle();
}

function renderRequests() {
  const list = state.requests;
  const incomingCount = list.filter((r) => r.incoming).length;
  if (incomingCount) {
    els.reqBadge.textContent = incomingCount;
    els.reqBadge.hidden = false;
  } else {
    els.reqBadge.hidden = true;
  }

  if (!list.length) {
    els.requestsList.innerHTML = '<div class="list-empty">没有新的好友申请</div>';
    return;
  }

  els.requestsList.innerHTML = list
    .map(
      (r) => `
      <div class="request-item" data-id="${r.id}">
        ${avatarHtml(r.user)}
        <div class="info">
          <div class="name">${escapeHtml(r.user.nickname || r.user.username)}</div>
          <div class="sub">@${escapeHtml(r.user.username)} · ${r.incoming ? '请求加你为好友' : '等待对方同意'}</div>
        </div>
        <div class="actions">
          ${
            r.incoming
              ? `<button class="mini-btn" data-act="accept" data-id="${r.id}">同意</button>
                 <button class="mini-btn ghost" data-act="reject" data-id="${r.id}">拒绝</button>`
              : '<span class="mini-btn muted">待同意</span>'
          }
        </div>
      </div>`
    )
    .join('');

  els.requestsList.querySelectorAll('button[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => respondRequest(btn.dataset.id, btn.dataset.act));
  });
}

async function respondRequest(requestId, action) {
  try {
    const data = await api('/api/friends/respond', {
      method: 'POST',
      body: JSON.stringify({ requestId, action: action === 'accept' ? 'accept' : 'reject' }),
    });
    state.requests = state.requests.filter((r) => r.id !== requestId);
    if (data.accepted && data.friend) {
      upsertFriend(data.friend);
      sortFriends();
      renderFriends();
      toast(`已添加 ${data.friend.nickname || data.friend.username}，可以开始聊天了`);
    } else {
      toast('已拒绝该申请');
    }
    renderRequests();
  } catch (err) {
    toast(err.message);
  }
}

/* ------------------------------------------------------------------ */
/* 搜索添加好友                                                        */
/* ------------------------------------------------------------------ */

els.searchInput.addEventListener('input', () => {
  const q = els.searchInput.value.trim();
  clearTimeout(state.searchTimer);
  if (!q) {
    els.searchResults.hidden = true;
    els.searchResults.innerHTML = '';
    return;
  }
  state.searchTimer = setTimeout(() => doSearch(q), 260);
});

async function doSearch(q) {
  try {
    const data = await api(`/api/users/search?q=${encodeURIComponent(q)}`);
    if (!data.users.length) {
      els.searchResults.innerHTML = '<div class="search-empty">没有找到匹配的用户</div>';
      els.searchResults.hidden = false;
      return;
    }
    els.searchResults.innerHTML = data.users
      .map((u) => {
        let action = `<button class="mini-btn" data-add="${u.id}">加好友</button>`;
        if (u.isFriend) action = '<span class="mini-btn muted">已是好友</span>';
        else if (u.pendingOut) action = '<span class="mini-btn muted">等待同意</span>';
        else if (u.pendingIn) action = `<button class="mini-btn" data-accept="${u.id}">同意申请</button>`;
        return `
          <div class="search-item">
            ${avatarHtml(u, { small: true })}
            <div class="info">
              <div class="name">${escapeHtml(u.nickname || u.username)}</div>
              <div class="sub">@${escapeHtml(u.username)}</div>
            </div>
            ${action}
          </div>`;
      })
      .join('');
    els.searchResults.hidden = false;

    els.searchResults.querySelectorAll('button[data-add]').forEach((btn) => {
      btn.addEventListener('click', () => sendFriendRequest(btn.dataset.add));
    });
    els.searchResults.querySelectorAll('button[data-accept]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const req = state.requests.find((r) => r.user.id === btn.dataset.accept && r.incoming);
        if (req) respondRequest(req.id, 'accept');
        else toast('请到「新的朋友」里处理');
      });
    });
  } catch (err) {
    toast(err.message);
  }
}

async function sendFriendRequest(userId) {
  try {
    const data = await api('/api/friends/request', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
    if (data.autoAccepted && data.friend) {
      upsertFriend(data.friend);
      sortFriends();
      renderFriends();
      toast(`你和 ${data.friend.nickname || data.friend.username} 已经成为好友`);
    } else {
      toast('好友申请已发送，等待对方同意');
    }
    if (els.searchInput.value.trim()) doSearch(els.searchInput.value.trim());
  } catch (err) {
    toast(err.message);
  }
}

document.addEventListener('click', (e) => {
  if (!els.searchResults.contains(e.target) && e.target !== els.searchInput) {
    els.searchResults.hidden = true;
  }
});

/* ------------------------------------------------------------------ */
/* 聊天窗口                                                            */
/* ------------------------------------------------------------------ */

async function openChat(peerId) {
  if (!peerId) return;
  state.currentPeerId = peerId;
  const friend = state.friends.find((f) => f.id === peerId);
  if (!friend) return;

  els.chatEmpty.hidden = true;
  els.chatMain.hidden = false;
  els.appView.classList.add('chat-open');
  if (window.innerWidth <= 760 && !(window.history.state && window.history.state.chat)) {
    history.pushState({ chat: peerId }, '');
  }
  installBar.hidden = true;
  renderPeerHeader();
  renderFriends();

  const list = state.messages[peerId];
  if (!list) {
    els.messages.innerHTML = '<div class="list-empty">正在载入聊天记录…</div>';
    try {
      const data = await api(`/api/messages/${peerId}?limit=60`);
      state.messages[peerId] = data.messages;
      rerenderMessages();
    } catch (err) {
      els.messages.innerHTML = `<div class="list-empty">${escapeHtml(err.message)}</div>`;
      return;
    }
  } else {
    rerenderMessages();
  }

  friend.unread = 0;
  renderFriends();
  markRead(peerId);
  els.msgInput.focus();
}

function renderPeerHeader() {
  const friend = state.friends.find((f) => f.id === state.currentPeerId);
  if (!friend) return;
  const name = friend.nickname || friend.username;
  els.peerAvatar.textContent = initial(name);
  els.peerAvatar.style.background = friend.avatarColor || '#4f7cf7';
  els.peerName.textContent = name;
  const online = state.online.has(friend.id);
  els.peerStatus.textContent = online ? '在线' : '离线';
  els.peerStatus.className = `peer-status${online ? ' online' : ''}`;
}

function rerenderMessages() {
  const list = state.messages[state.currentPeerId] || [];
  if (!list.length) {
    els.messages.innerHTML = '<div class="list-empty">还没有消息，说句「在吗」开始聊天吧</div>';
    return;
  }
  let html = '';
  let lastDay = '';
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    const key = dayKey(m.ts);
    if (key !== lastDay) {
      html += `<div class="day-sep">${fmtDayLabel(m.ts)}</div>`;
      lastDay = key;
    }
    const next = list[i + 1];
    const prev = list[i - 1];
    // 只在「最后一条」和「与上一条间隔超过 5 分钟」处显示时间，保持聊天区干净
    const showMeta =
      !next ||
      next.ts - m.ts > 5 * 60 * 1000 ||
      !prev ||
      m.ts - prev.ts > 5 * 60 * 1000;
    html += messageHtml(m, showMeta);
  }
  els.messages.innerHTML = html;
  scrollToBottom();
  renderTyping();
}

function messageHtml(m, showMeta = true) {
  const mine = m.from === state.me.id;
  const friend = state.friends.find((f) => f.id === state.currentPeerId);
  const avatar = mine
    ? avatarHtml(state.me, { small: true })
    : avatarHtml(friend || { nickname: '?', avatarColor: '#c3c9d6' }, { small: true });
  const meta = mine ? `${fmtClock(m.ts)}${m.read ? ' · 已读' : ''}` : fmtClock(m.ts);
  return `
    <div class="msg ${mine ? 'mine' : ''} ${showMeta ? '' : 'tight'}" data-id="${m.id}">
      ${avatar}
      <div class="msg-wrap">
        <div class="bubble">${escapeHtml(m.text)}</div>
        ${showMeta ? `<div class="meta">${meta}</div>` : ''}
      </div>
    </div>`;
}

function appendMessage(m) {
  const nearBottom = els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 160;
  const wasEmpty = !!els.messages.querySelector('.list-empty');
  rerenderMessages();
  // 自己发的消息、或在底部附近时，才自动滚到最新
  if (m.from === state.me.id || nearBottom || wasEmpty) scrollToBottom();
}

function scrollToBottom() {
  els.messages.scrollTop = els.messages.scrollHeight;
}

function renderTyping() {
  const friend = state.friends.find((f) => f.id === state.currentPeerId);
  els.typingHint.textContent =
    state.typingFrom && friend ? `${friend.nickname || friend.username} 正在输入…` : '';
}

function markRead(peerId) {
  const friend = state.friends.find((f) => f.id === peerId);
  if (friend) friend.unread = 0;
  if (state.socket && state.socket.connected) {
    state.socket.emit('messages:read', { peerId });
  }
  const list = state.messages[peerId];
  if (list) for (const m of list) if (m.to === state.me.id) m.read = true;
  updateTitle();
}

function sendMessage() {
  const text = els.msgInput.value.trim();
  const peerId = state.currentPeerId;
  if (!text || !peerId) return;

  els.msgInput.value = '';
  autoGrow();
  els.sendBtn.disabled = true;

  const payload = { to: peerId, text, clientId: Math.random().toString(36).slice(2) };

  if (state.socket && state.socket.connected) {
    state.socket.emit('message:send', payload, (res) => {
      els.sendBtn.disabled = false;
      if (res && res.error) toast(res.error);
    });
    setTimeout(() => { els.sendBtn.disabled = false; }, 1200);
  } else {
    api('/api/messages', { method: 'POST', body: JSON.stringify(payload) })
      .then(() => { els.sendBtn.disabled = false; })
      .catch((err) => {
        toast(err.message);
        els.sendBtn.disabled = false;
      });
  }
  if (state.socket && state.socket.connected) {
    state.socket.emit('typing', { to: peerId, typing: false });
  }
}

els.sendBtn.addEventListener('click', sendMessage);

let typingEmitAt = 0;
els.msgInput.addEventListener('input', () => {
  autoGrow();
  const peerId = state.currentPeerId;
  if (!peerId || !state.socket || !state.socket.connected) return;
  const now = Date.now();
  if (now - typingEmitAt > 1500) {
    typingEmitAt = now;
    state.socket.emit('typing', { to: peerId, typing: true });
  }
});

els.msgInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendMessage();
  }
});

function autoGrow() {
  els.msgInput.style.height = 'auto';
  els.msgInput.style.height = `${Math.min(els.msgInput.scrollHeight, 132)}px`;
}

els.backBtn.addEventListener('click', () => {
  backToList();
  if (window.history.state && window.history.state.chat) window.history.back();
});

function backToList() {
  state.currentPeerId = null;
  els.appView.classList.remove('chat-open');
  els.chatMain.hidden = true;
  els.chatEmpty.hidden = false;
  renderFriends();
}

/* 安卓返回键 / 浏览器返回：从聊天退回列表，而不是直接退出 */
window.addEventListener('popstate', (e) => {
  if (!e.state || !e.state.chat) backToList();
});

/* ------------------------------------------------------------------ */
/* 顶部标签切换 & 标题未读数                                           */
/* ------------------------------------------------------------------ */

els.tabFriends.addEventListener('click', () => {
  els.tabFriends.classList.add('active');
  els.tabRequests.classList.remove('active');
  els.friendsList.hidden = false;
  els.requestsList.hidden = true;
});

els.tabRequests.addEventListener('click', () => {
  els.tabRequests.classList.add('active');
  els.tabFriends.classList.remove('active');
  els.friendsList.hidden = true;
  els.requestsList.hidden = false;
});

function updateTitle() {
  const total = state.friends.reduce((sum, f) => sum + (f.unread || 0), 0);
  document.title = total ? `(${total}) 凯特` : '凯特 · 在线聊天';
}

/* ------------------------------------------------------------------ */
/* 手机扫码连接                                                        */
/* ------------------------------------------------------------------ */

const phoneModal = $('phoneModal');
let lanCache = null;

els.phoneBtn = $('phoneBtn');
$('phoneBtn').addEventListener('click', openPhoneModal);
$('phoneClose').addEventListener('click', () => (phoneModal.hidden = true));
phoneModal.addEventListener('click', (e) => {
  if (e.target === phoneModal) phoneModal.hidden = true;
});

async function openPhoneModal() {
  phoneModal.hidden = false;
  $('lanUrl').textContent = '正在获取地址…';
  $('lanList').textContent = '';
  $('qrImg').removeAttribute('src');
  try {
    const data = lanCache || (await api('/api/lan'));
    lanCache = data;
    if (!data.urls.length) {
      $('lanUrl').textContent = data.local;
      $('lanList').textContent = '没有检测到局域网地址，请确认这台电脑已经连上 Wi-Fi 或网线';
      return;
    }
    const target = data.urls[0].url;
    $('phoneTip').textContent = data.publicUrl
      ? '这是公网地址，任何网络下都能打开。扫码直接在手机上用，或安装「凯特」安卓 App。'
      : '用手机相机或微信「扫一扫」下面的二维码，就能打开手机版（手机需和电脑连同一个 Wi-Fi）。';
    $('lanUrl').textContent = target;
    $('qrImg').src = `${API_BASE}/api/lan/qr?url=${encodeURIComponent(target)}&token=${encodeURIComponent(state.token)}`;
    $('lanList').innerHTML = data.urls
      .map((u) => `${escapeHtml(u.name)} · ${escapeHtml(u.url)}`)
      .join('<br />');
  } catch (err) {
    $('lanUrl').textContent = err.message;
  }
}

$('copyUrlBtn').addEventListener('click', async () => {
  const text = $('lanUrl').textContent;
  try {
    await navigator.clipboard.writeText(text);
    toast('地址已复制，发到手机浏览器就能打开');
  } catch (_) {
    const range = document.createRange();
    range.selectNodeContents($('lanUrl'));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    toast('已选中地址，长按复制即可');
  }
});

/* ------------------------------------------------------------------ */
/* 安装到手机桌面（PWA）                                               */
/* ------------------------------------------------------------------ */

let deferredInstall = null;
const installBar = $('installBar');
const isStandalone =
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  maybeShowInstallBar();
});

function maybeShowInstallBar() {
  if (isStandalone || localStorage.getItem('install_dismissed')) return;
  if (!window.matchMedia('(max-width: 760px)').matches) return;
  if (state.currentPeerId || !phoneModal.hidden) return; // 聊天中 / 弹窗开着时不打扰
  installBar.hidden = false;
}

$('installBtn').addEventListener('click', async () => {
  if (deferredInstall) {
    deferredInstall.prompt();
    const { outcome } = await deferredInstall.userChoice;
    if (outcome === 'accepted') installBar.hidden = true;
    deferredInstall = null;
    return;
  }
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  toast(isIOS ? '点 Safari 底部「分享」→ 添加到主屏幕' : '点浏览器菜单 → 添加到主屏幕');
});

$('installClose').addEventListener('click', () => {
  installBar.hidden = true;
  localStorage.setItem('install_dismissed', '1');
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${API_BASE}/sw.js`).catch(() => {});
  });
}

setTimeout(maybeShowInstallBar, 2600);
if (window.innerWidth <= 760) {
  els.msgInput.placeholder = '输入消息…';
}
setTimeout(() => {
  if (!installBar.hidden) installBar.hidden = true;
}, 14000);

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

boot();
