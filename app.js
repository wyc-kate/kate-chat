'use strict';

/* ------------------------------------------------------------------ */
/* 状态                                                                */
/* ------------------------------------------------------------------ */

const state = {
  token: window.Net ? window.Net.restore() : '',
  me: null,
  friends: [],
  groups: [],
  requests: [],
  online: new Set(),
  currentPeerId: null,
  messages: {}, // peerId -> message[]
  typingTimer: null,
  typingFrom: null,
  socket: null,
  searchTimer: null,
  reconnectHint: null,
  tab: 'friends',
  cateFilter: 'all',
  cates: [],
  friendCate: {},
  emojiOpen: false,
  groupPick: new Set(),
  agent: { name: '小凯', avatar: '🤖', greeted: false },
  agentOpen: false,
};

const $ = (id) => document.getElementById(id);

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
  tabGroups: $('tabGroups'),
  tabRequests: $('tabRequests'),
  reqBadge: $('reqBadge'),
  groupBar: $('groupBar'),
  friendsList: $('friendsList'),
  groupsList: $('groupsList'),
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
  chatMoreBtn: $('chatMoreBtn'),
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
  window.__kateToast = toast;
  els.toast.textContent = text;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2400);
}

/** 消息在列表里的预览文案 */
function previewOf(m) {
  if (!m) return '';
  if (m.type === 'image') return '[图片]';
  if (m.type === 'emoji') return '[表情]';
  return m.text || '';
}

function avatarHtml(user, options = {}) {
  const bg = user.avatarColor || '#4f7cf7';
  const online = options.online;
  const cls = options.group ? 'avatar group-avatar' : options.small ? 'avatar small' : 'avatar';
  const inner = options.group
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="9" cy="9" r="3"/><path d="M3.5 19c.6-2.8 2.8-4.4 5.5-4.4S13.9 16.2 14.5 19"/><path d="M16 7.2a2.8 2.8 0 0 1 0 5.4M17.5 14.9c1.7.5 2.8 1.9 3.1 4.1"/></svg>'
    : escapeHtml(initial(user.nickname || user.username));
  return `<div class="${cls}" style="background:${bg}">${inner}${online ? '<span class="online-mark"></span>' : ''}</div>`;
}

async function api(pathname, options = {}) {
  return await window.Net.request(pathname, options);
}

/* ------------------------------------------------------------------ */
/* 本地设置：分组 / 助手                                               */
/* ------------------------------------------------------------------ */

const LS_CATES = 'kate.cates';
const LS_FRIEND_CATE = 'kate.friendCate';
const LS_AGENT = 'kate.agent';

function loadLocalSettings() {
  try {
    state.cates = JSON.parse(localStorage.getItem(LS_CATES) || '[]');
  } catch (_) { state.cates = []; }
  if (!state.cates.length) {
    state.cates = [{ id: 'default', name: '我的好友' }];
    localStorage.setItem(LS_CATES, JSON.stringify(state.cates));
  }
  try {
    state.friendCate = JSON.parse(localStorage.getItem(LS_FRIEND_CATE) || '{}');
  } catch (_) { state.friendCate = {}; }
  try {
    const a = JSON.parse(localStorage.getItem(LS_AGENT) || 'null');
    if (a) state.agent = Object.assign(state.agent, a);
    else state.agent.greeted = false;
  } catch (_) {}
}

function saveCates() {
  localStorage.setItem(LS_CATES, JSON.stringify(state.cates));
}
function saveFriendCate() {
  localStorage.setItem(LS_FRIEND_CATE, JSON.stringify(state.friendCate));
}
function saveAgent() {
  localStorage.setItem(LS_AGENT, JSON.stringify(state.agent));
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

function showAuthView() {
  els.appView.hidden = true;
  els.authView.hidden = false;
  els.loginForm.reset();
  els.registerForm.reset();
  switchAuthTab('login');
  hideAgentPanel();
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  if (!state.token) {
    showAuthView();
    return;
  }
  try {
    const data = await api('/api/bootstrap');
    state.me = data.user;
    state.friends = data.friends || [];
    state.groups = data.groups || [];
    state.requests = data.requests || [];
    state.online = new Set((data.friends || []).filter((f) => f.online).map((f) => f.id));
    loadLocalSettings();
    els.authView.hidden = true;
    els.appView.hidden = false;
    renderMe();
    renderGroupBar();
    renderFriends();
    renderGroups();
    renderRequests();
    connectSocket();
    renderAgent();
  } catch (err) {
    if (err.status === 401) {
      localStorage.removeItem('chat_token');
      state.token = '';
      showAuthView();
      return;
    }
    toast(err.message);
    showAuthView();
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
  const socket = window.Net.connect();
  state.socket = socket;

  socket.on('connect', () => {
    clearTimeout(state.reconnectHint);
    els.meSub.textContent = `@${state.me.username} · 已连接`;
  });
  socket.on('disconnect', () => {
    clearTimeout(state.reconnectHint);
    state.reconnectHint = setTimeout(() => {
      if (!state.socket.connected) els.meSub.textContent = `@${state.me.username} · 正在重新连接…`;
    }, 3000);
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
    const isGroup = !!(peer && peer.group);
    const peerId = peer.id;

    if (isGroup) {
      const g = state.groups.find((x) => x.id === peer.gid);
      if (g) {
        g.lastMessage = {
          text: previewOf(message), ts: message.ts, fromMe: false, fromName: message.fromName,
        };
      }
      if (state.currentPeerId === peerId) {
        if (!state.messages[peerId]) state.messages[peerId] = [];
        if (!state.messages[peerId].some((m) => m.id === message.id)) {
          state.messages[peerId].push(message);
          appendMessage(message);
        }
        markRead(peerId);
      } else {
        if (g) g.unread = (g.unread || 0) + 1;
        toast(`${g ? g.name : '群聊'} · ${message.fromName}：${previewOf(message).slice(0, 24)}`);
      }
      renderGroups();
      updateTitle();
      nudgeAgent('group');
      return;
    }

    upsertFriend(peer);
    const friend = state.friends.find((f) => f.id === peerId);
    if (friend) {
      friend.lastMessage = {
        text: previewOf(message),
        ts: message.ts,
        fromMe: message.from === state.me.id,
        read: message.read,
      };
    }

    if (state.currentPeerId === peerId) {
      if (!state.messages[peerId]) state.messages[peerId] = [];
      if (!state.messages[peerId].some((m) => m.id === message.id)) {
        state.messages[peerId].push(message);
        appendMessage(message);
      }
      if (message.from === peerId) markRead(peerId);
      if (friend) friend.unread = 0;
    } else if (message.from === peerId) {
      if (friend) friend.unread = (friend.unread || 0) + 1;
      toast(`${friend ? friend.nickname || friend.username : peerId}：${previewOf(message).slice(0, 40)}`);
      nudgeAgent('message');
    }

    sortFriends();
    renderFriends();
    renderGroups();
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

  socket.on('group:added', ({ group }) => {
    if (!group) return;
    upsertLocalGroup(group);
    renderGroups();
    toast(`你被拉进了群聊「${group.name}」`);
  });

  socket.on('group:removed', ({ group }) => {
    if (!group) return;
    state.groups = state.groups.filter((x) => x.id !== group.id);
    renderGroups();
    if (state.currentPeerId === 'g:' + group.id) backToList();
    toast(`你已被移出群聊「${group.name}」`);
  });

  socket.on('group:updated', ({ group }) => {
    if (!group) return;
    upsertLocalGroup(group);
    renderGroups();
    if (state.currentPeerId === 'g:' + group.id) renderPeerHeader();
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

function upsertLocalGroup(g) {
  const i = state.groups.findIndex((x) => x.id === g.id);
  if (i >= 0) state.groups[i] = Object.assign({}, state.groups[i], g);
  else state.groups.push(Object.assign({ unread: 0, lastMessage: null }, g));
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

function cateOf(friendId) {
  return state.friendCate[friendId] || 'default';
}

function visibleFriends() {
  if (state.cateFilter === 'all') return state.friends;
  return state.friends.filter((f) => cateOf(f.id) === state.cateFilter);
}

function renderGroupBar() {
  if (!els.groupBar) return;
  const items = [`<button class="group-chip ${state.cateFilter === 'all' ? 'active' : ''}" data-cate="all">全部 ${state.friends.length}</button>`];
  for (const c of state.cates) {
    const n = state.friends.filter((f) => cateOf(f.id) === c.id).length;
    items.push(`<button class="group-chip ${state.cateFilter === c.id ? 'active' : ''}" data-cate="${c.id}">${escapeHtml(c.name)} ${n}</button>`);
  }
  items.push('<button class="group-chip manage" data-cate="__manage">＋ 分组</button>');
  els.groupBar.innerHTML = items.join('');
  els.groupBar.querySelectorAll('.group-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.cate;
      if (v === '__manage') return openCateModal();
      state.cateFilter = v;
      renderGroupBar();
      renderFriends();
    });
  });
}

function renderFriends() {
  if (!state.friends.length) {
    els.friendsList.innerHTML =
      '<div class="list-empty">还没有好友<br />在上方搜索账号，添加第一位好友</div>';
    return;
  }
  const list = visibleFriends();
  if (!list.length) {
    els.friendsList.innerHTML = '<div class="list-empty">这个分组还没有好友<br />点好友右侧「⋯」可以把人移过来</div>';
    return;
  }
  els.friendsList.innerHTML = list
    .map((f) => {
      const online = state.online.has(f.id);
      const preview = f.lastMessage
        ? `${f.lastMessage.fromMe ? '我：' : ''}${escapeHtml(previewOf({ text: f.lastMessage.text, type: f.lastMessage.type }))}`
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
          <button class="more" data-more="${f.id}" title="更多">⋯</button>
        </div>`;
    })
    .join('');

  els.friendsList.querySelectorAll('.friend').forEach((node) => {
    node.addEventListener('click', (e) => {
      if (e.target.closest('.more')) return;
      openChat(node.dataset.id);
    });
  });
  els.friendsList.querySelectorAll('.more').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openFriendModal(btn.dataset.more);
    });
  });
  refreshCateCounts();
  updateTitle();
}

/** 只更新分组条上的数字，不重建按钮（避免抖动与重复绑定） */
function refreshCateCounts() {
  if (!els.groupBar) return;
  const chips = els.groupBar.querySelectorAll('.group-chip[data-cate]');
  chips.forEach((chip) => {
    const id = chip.dataset.cate;
    const label = id === 'all'
      ? `全部 ${state.friends.length}`
      : (() => {
          const c = state.cates.find((x) => x.id === id);
          if (!c) return null;
          return `${c.name} ${state.friends.filter((f) => cateOf(f.id) === id).length}`;
        })();
    if (label) chip.textContent = label;
  });
}

function renderGroups() {
  if (!els.groupsList) return;
  if (!state.groups.length) {
    els.groupsList.innerHTML =
      '<div class="list-empty">还没有群聊<br />点上面的「＋ 新建群聊」，把几位好友拉进来</div>';
    return;
  }
  const list = state.groups.slice().sort((a, b) => (b.lastMessage?.ts || 0) - (a.lastMessage?.ts || 0));
  els.groupsList.innerHTML = list
    .map((g) => {
      const preview = g.lastMessage
        ? `${escapeHtml(g.lastMessage.fromName ? g.lastMessage.fromName + '：' : '')}${escapeHtml(previewOf({ text: g.lastMessage.text, type: g.lastMessage.type }))}`
        : `${(g.members || []).length} 位成员`;
      const unread = g.unread ? `<span class="badge">${g.unread > 99 ? '99+' : g.unread}</span>` : '';
      return `
        <div class="friend ${state.currentPeerId === 'g:' + g.id ? 'active' : ''}" data-gid="${g.id}">
          ${avatarHtml({ nickname: g.name, avatarColor: g.color }, { group: true })}
          <div class="info">
            <div class="row1">
              <span class="name">${escapeHtml(g.name)}</span>
              <span class="time">${g.lastMessage ? fmtListTime(g.lastMessage.ts) : ''}</span>
            </div>
            <div class="row2">
              <span class="preview">${preview}</span>
              ${unread}
            </div>
          </div>
          <button class="more" data-gmore="${g.id}" title="群设置">⋯</button>
        </div>`;
    })
    .join('');
  els.groupsList.querySelectorAll('.friend').forEach((node) => {
    node.addEventListener('click', (e) => {
      if (e.target.closest('.more')) return;
      openChat('g:' + node.dataset.gid);
    });
  });
  els.groupsList.querySelectorAll('.more').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openGroupSettings(btn.dataset.gmore);
    });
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
      renderGroupBar();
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
      els.searchResults.innerHTML = '<div class="search-empty">账号需为 3-16 位字母、数字或下划线</div>';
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
    els.searchInput.value = '';
    els.searchResults.hidden = true;
  } catch (err) {
    toast(err.message);
  }
}

document.addEventListener('click', (e) => {
  if (els.searchResults && !els.searchResults.contains(e.target) && e.target !== els.searchInput) {
    els.searchResults.hidden = true;
  }
});

/* ------------------------------------------------------------------ */
/* 聊天窗口                                                            */
/* ------------------------------------------------------------------ */

function isGroupPeer(id) {
  return String(id || '').indexOf('g:') === 0;
}

function peerInfo(peerId) {
  if (isGroupPeer(peerId)) {
    const g = state.groups.find((x) => x.id === peerId.slice(2));
    if (!g) return null;
    return { id: peerId, group: true, name: g.name, avatarColor: g.color, members: g.members || [] };
  }
  const f = state.friends.find((x) => x.id === peerId);
  if (!f) return null;
  return { id: f.id, name: f.nickname || f.username, avatarColor: f.avatarColor, friend: f };
}

async function openChat(peerId) {
  if (!peerId) return;
  const info = peerInfo(peerId);
  if (!info) return;

  state.currentPeerId = peerId;
  els.chatEmpty.hidden = true;
  els.chatMain.hidden = false;
  els.appView.classList.add('chat-open');
  document.body.classList.add('chat-open');
  if (window.innerWidth <= 760 && !(window.history.state && window.history.state.chat)) {
    history.pushState({ chat: peerId }, '');
  }
  if (typeof installBar !== 'undefined' && installBar) installBar.hidden = true;
  closeEmojiPanel();
  renderPeerHeader();
  renderFriends();
  renderGroups();

  const list = state.messages[peerId];
  if (!list) {
    els.messages.innerHTML = '<div class="list-empty">正在载入聊天记录…</div>';
    try {
      const data = await api(`/api/messages/${encodeURIComponent(peerId)}?limit=80`);
      state.messages[peerId] = data.messages;
      rerenderMessages();
    } catch (err) {
      els.messages.innerHTML = `<div class="list-empty">${escapeHtml(err.message)}</div>`;
      return;
    }
  } else {
    rerenderMessages();
  }

  if (info.friend) info.friend.unread = 0;
  else {
    const g = state.groups.find((x) => x.id === peerId.slice(2));
    if (g) g.unread = 0;
  }
  renderFriends();
  renderGroups();
  markRead(peerId);
  els.msgInput.focus();
}

function renderPeerHeader() {
  const info = peerInfo(state.currentPeerId);
  if (!info) return;
  if (info.group) {
    els.peerAvatar.textContent = '';
    els.peerAvatar.style.background = info.avatarColor || '#4f7cf7';
    els.peerAvatar.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="9" cy="9" r="3"/><path d="M3.5 19c.6-2.8 2.8-4.4 5.5-4.4S13.9 16.2 14.5 19"/><path d="M16 7.2a2.8 2.8 0 0 1 0 5.4"/></svg>';
    els.peerName.textContent = info.name;
    els.peerStatus.textContent = `${info.members.length} 位成员`;
    els.peerStatus.className = 'peer-status';
    return;
  }
  els.peerAvatar.innerHTML = '';
  els.peerAvatar.textContent = initial(info.name);
  els.peerAvatar.style.background = info.avatarColor || '#4f7cf7';
  els.peerName.textContent = info.name;
  const online = state.online.has(info.id);
  els.peerStatus.textContent = online ? '在线' : '离线';
  els.peerStatus.className = `peer-status${online ? ' online' : ''}`;
}

function rerenderMessages() {
  const list = state.messages[state.currentPeerId] || [];
  if (!list.length) {
    els.messages.innerHTML = '<div class="list-empty">还没有消息，说句「在吗」开始聊天吧</div>';
    return;
  }
  const groupChat = isGroupPeer(state.currentPeerId);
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
    const sameAsPrev = !!prev && prev.from === m.from;
    const showMeta =
      !next ||
      next.from !== m.from ||
      next.ts - m.ts > 5 * 60 * 1000 ||
      !prev ||
      m.ts - prev.ts > 5 * 60 * 1000;
    html += messageHtml(m, showMeta, groupChat, sameAsPrev);
  }
  els.messages.innerHTML = html;
  bindImageZoom();
  scrollToBottom();
  renderTyping();
}

function messageHtml(m, showMeta = true, groupChat = false, hideAvatar = false) {
  const mine = m.from === state.me.id;
  let avatar;
  if (mine) {
    avatar = avatarHtml(state.me, { small: true });
  } else if (groupChat) {
    avatar = avatarHtml({ nickname: m.fromName || m.from, avatarColor: undefined }, { small: true });
  } else {
    const info = peerInfo(state.currentPeerId);
    avatar = avatarHtml({ nickname: info ? info.name : '?', avatarColor: info ? info.avatarColor : '#c3c9d6' }, { small: true });
  }

  let body;
  if (m.type === 'image' && m.dataUrl) {
    body = `<div class="bubble img-bubble"><img src="${m.dataUrl}" alt="图片" data-zoom="1" /></div>`;
  } else if (m.type === 'emoji') {
    body = `<div class="bubble emoji-bubble">${escapeHtml(m.emoji || m.text || '')}</div>`;
  } else {
    body = `<div class="bubble">${escapeHtml(m.text)}</div>`;
  }

  const meta = mine ? `${fmtClock(m.ts)}${m.read ? ' · 已读' : ''}` : fmtClock(m.ts);
  const sender = groupChat && !mine ? `<div class="sender">${escapeHtml(m.fromName || m.from)}</div>` : '';
  return `
    <div class="msg ${mine ? 'mine' : ''} ${showMeta ? '' : 'tight'} ${hideAvatar ? 'no-avatar' : ''}" data-id="${m.id}">
      ${avatar}
      <div class="msg-wrap">
        ${sender}
        ${body}
        ${showMeta ? `<div class="meta">${meta}</div>` : ''}
      </div>
    </div>`;
}

function bindImageZoom() {
  els.messages.querySelectorAll('img[data-zoom]').forEach((img) => {
    img.addEventListener('click', () => {
      $('imgViewerImg').src = img.src;
      $('imgViewer').hidden = false;
    });
  });
}

$('imgViewer').addEventListener('click', () => {
  $('imgViewer').hidden = true;
  $('imgViewerImg').src = '';
});

function appendMessage(m) {
  const nearBottom = els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 160;
  const wasEmpty = !!els.messages.querySelector('.list-empty');
  rerenderMessages();
  if (m.from === state.me.id || nearBottom || wasEmpty) scrollToBottom();
}

function scrollToBottom() {
  els.messages.scrollTop = els.messages.scrollHeight;
}

function renderTyping() {
  const info = state.currentPeerId ? peerInfo(state.currentPeerId) : null;
  els.typingHint.textContent =
    state.typingFrom && info && !info.group ? `${info.name} 正在输入…` : '';
}

function markRead(peerId) {
  if (isGroupPeer(peerId)) {
    const g = state.groups.find((x) => x.id === peerId.slice(2));
    if (g) g.unread = 0;
  } else {
    const friend = state.friends.find((f) => f.id === peerId);
    if (friend) friend.unread = 0;
  }
  if (state.socket && state.socket.connected) {
    state.socket.emit('messages:read', { peerId });
  }
  const list = state.messages[peerId];
  if (list) for (const m of list) if (m.to === state.me.id) m.read = true;
  updateTitle();
}

function sendMessage(extra) {
  const text = (extra && extra.rawText !== undefined) ? extra.rawText : els.msgInput.value.trim();
  const peerId = state.currentPeerId;
  if (!peerId) return;
  if (!text && !(extra && (extra.type === 'image' || extra.type === 'emoji'))) return;

  if (!(extra && extra.keepInput)) {
    els.msgInput.value = '';
    autoGrow();
  }
  els.sendBtn.disabled = true;

  if (!isGroupPeer(peerId) && !state.online.has(peerId)) {
    state.offlineTipFor = state.offlineTipFor || {};
    if (!state.offlineTipFor[peerId]) {
      state.offlineTipFor[peerId] = 1;
      toast('对方现在不在线，消息会在其上线后补发');
    }
  }

  const payload = {
    to: peerId,
    text,
    clientId: Math.random().toString(36).slice(2) + Date.now().toString(36),
  };
  if (extra && extra.type) {
    payload.type = extra.type;
    if (extra.dataUrl) payload.dataUrl = extra.dataUrl;
    if (extra.w) payload.w = extra.w;
    if (extra.h) payload.h = extra.h;
    if (extra.emoji) payload.emoji = extra.emoji;
  }

  const finish = () => { els.sendBtn.disabled = false; };

  if (state.socket && state.socket.connected) {
    state.socket.emit('message:send', payload, (res) => {
      finish();
      if (res && res.error) toast(res.error);
    });
    setTimeout(finish, 1500);
  } else {
    api('/api/messages', { method: 'POST', body: JSON.stringify(payload) })
      .then(finish)
      .catch((err) => {
        toast(err.message);
        finish();
      });
  }

  // 本地先显示
  const local = Object.assign({ ts: Date.now(), read: false, from: state.me.id, fromName: state.me.nickname }, payload);
  if (!state.messages[peerId]) state.messages[peerId] = [];
  state.messages[peerId].push(local);

  if (isGroupPeer(peerId)) {
    const g = state.groups.find((x) => x.id === peerId.slice(2));
    if (g) g.lastMessage = { text: previewOf(local), ts: local.ts, fromMe: true, fromName: state.me.nickname };
    renderGroups();
  } else {
    const f = state.friends.find((x) => x.id === peerId);
    if (f) f.lastMessage = { text: previewOf(local), ts: local.ts, fromMe: true, read: false };
    sortFriends();
    renderFriends();
  }
  appendMessage(local);

  if (state.socket && state.socket.connected) {
    state.socket.emit('typing', { to: peerId, typing: false });
  }
  agentReactToSend();
}

els.sendBtn.addEventListener('click', () => sendMessage());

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
  document.body.classList.remove('chat-open');
  els.chatMain.hidden = true;
  els.chatEmpty.hidden = false;
  closeEmojiPanel();
  renderFriends();
  renderGroups();
}

window.addEventListener('popstate', (e) => {
  if (!e.state || !e.state.chat) backToList();
});

/* ------------------------------------------------------------------ */
/* 顶部标签切换 & 标题未读数                                           */
/* ------------------------------------------------------------------ */

function switchTab(name) {
  state.tab = name;
  els.tabFriends.classList.toggle('active', name === 'friends');
  els.tabGroups.classList.toggle('active', name === 'groups');
  els.tabRequests.classList.toggle('active', name === 'requests');
  els.friendsList.hidden = name !== 'friends';
  els.groupsList.hidden = name !== 'groups';
  els.requestsList.hidden = name !== 'requests';
  if (els.groupBar) els.groupBar.hidden = name !== 'friends';
  const ngb = $('newGroupBar');
  if (ngb) ngb.hidden = name !== 'groups';
}

els.tabFriends.addEventListener('click', () => switchTab('friends'));
els.tabGroups.addEventListener('click', () => switchTab('groups'));
els.tabRequests.addEventListener('click', () => switchTab('requests'));

function updateTitle() {
  const friendUnread = state.friends.reduce((sum, f) => sum + (f.unread || 0), 0);
  const groupUnread = state.groups.reduce((sum, g) => sum + (g.unread || 0), 0);
  const total = friendUnread + groupUnread;
  document.title = total ? `(${total}) 凯特` : '凯特 · 在线聊天';
}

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
  if (state.currentPeerId || state.agentOpen) return;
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
    if (navigator.serviceWorker && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register(`${API_BASE}/sw.js`).catch(() => {});
    }
  });
}

if (window.innerWidth <= 760) {
  els.msgInput.placeholder = '输入消息…';
}

/* ================================================================== */
/* 启动动画                                                            */
/* ================================================================== */

const splashEl = $('splash');
function hideSplash() {
  if (!splashEl || splashEl.classList.contains('out')) return;
  splashEl.classList.add('out');
  setTimeout(() => splashEl.remove(), 620);
}

/* ================================================================== */
/* 退出账号                                                            */
/* ================================================================== */

const logoutModal = $('logoutModal');
let logoutWipePending = false;

els.logoutBtn.addEventListener('click', () => {
  $('logoutTip').textContent = `当前账号：${state.me ? state.me.nickname || state.me.username : ''}（@${state.me ? state.me.username : ''}）`;
  logoutModal.hidden = false;
});

$('logoutCancel').addEventListener('click', () => (logoutModal.hidden = true));
logoutModal.addEventListener('click', (e) => {
  if (e.target === logoutModal) logoutModal.hidden = true;
});

async function doLogout(wipe) {
  logoutModal.hidden = true;
  try { await api('/api/logout', { method: 'POST' }); } catch (_) {}
  if (state.socket) {
    try { state.socket.disconnect(); } catch (_) {}
  }
  localStorage.removeItem('chat_token');
  if (wipe) {
    const keep = new Set([LS_AGENT]);
    Object.keys(localStorage).forEach((k) => {
      if (k.startsWith('kate.') && !keep.has(k)) localStorage.removeItem(k);
    });
  }
  state.me = null;
  state.friends = [];
  state.groups = [];
  state.requests = [];
  state.messages = {};
  state.currentPeerId = null;
  state.online = new Set();
  state.cateFilter = 'all';
  state.token = '';
  els.messages.innerHTML = '';
  switchTab('friends');
  showAuthView();
  toast(wipe ? '已退出，本机数据已清除' : '已退出账号');
}

$('logoutKeep').addEventListener('click', () => doLogout(false));
$('logoutWipe').addEventListener('click', () => doLogout(true));

/* ================================================================== */
/* 表情                                                                */
/* ================================================================== */

const EMOJI_SETS = [
  { name: '常用', list: ['😀','😄','😁','😆','😅','😂','🙂','🙃','😉','😊','😍','🥰','😘','😜','🤪','🤗','🤔','🤨','😐','😴','😪','😢','😭','😤','😡','🥺','😳','🤯','🥳','😎'] },
  { name: '手势', list: ['👍','👎','👌','✌️','🤞','🤝','👏','🙌','🙏','💪','👋','👉','👈','👇','👆','🫶','🖐️','✋','🤙','👊'] },
  { name: '心情', list: ['❤️','🧡','💛','💚','💙','💜','🖤','💔','💯','✨','🔥','🎉','🎊','🌈','☀️','🌙','⭐','💫','💤','💭'] },
  { name: '动物', list: ['🐶','🐱','🐭','🐹','🐰','🦊','🐻','🐼','🐨','🐯','🦁','🐮','🐷','🐸','🐵','🐔','🐧','🐦','🦄','🐝'] },
  { name: '吃喝', list: ['🍎','🍊','🍉','🍓','🍑','🍔','🍟','🍕','🌭','🍜','🍚','🍣','🍩','🍰','🎂','🍦','🍬','☕','🍺','🥤'] },
  { name: '其它', list: ['⚽','🏀','🎮','🎧','🎵','📚','💻','📱','🚀','🎁','💰','🎯','🏆','👑','💎','🌹','🍀','⏰','📌','✅'] },
];

let emojiSetIndex = 0;

function renderEmojiPanel() {
  $('emojiTabs').innerHTML =
    `<button class="emoji-big-btn" id="emojiBigBtn">大发</button>` +
    EMOJI_SETS.map((s, i) => `<button data-i="${i}" class="${i === emojiSetIndex ? 'active' : ''}">${s.name}</button>`).join('');
  $('emojiGrid').innerHTML = EMOJI_SETS[emojiSetIndex].list
    .map((e) => `<button data-emoji="${e}">${e}</button>`)
    .join('');

  $('emojiTabs').querySelectorAll('button[data-i]').forEach((b) => {
    b.addEventListener('click', () => {
      emojiSetIndex = Number(b.dataset.i);
      renderEmojiPanel();
    });
  });
  $('emojiGrid').querySelectorAll('button[data-emoji]').forEach((b) => {
    b.addEventListener('click', () => {
      const e = b.dataset.emoji;
      if (emojiBigMode) {
        sendMessage({ type: 'emoji', emoji: e, text: e, rawText: '' });
        closeEmojiPanel();
        return;
      }
      const inp = els.msgInput;
      const start = inp.selectionStart || inp.value.length;
      inp.value = inp.value.slice(0, start) + e + inp.value.slice(inp.selectionEnd || start);
      inp.focus();
      inp.selectionStart = inp.selectionEnd = start + e.length;
      autoGrow();
    });
  });
  const bigBtn = $('emojiBigBtn');
  bigBtn.classList.toggle('on', emojiBigMode);
  bigBtn.textContent = emojiBigMode ? '插入' : '大发';
  bigBtn.addEventListener('click', () => {
    emojiBigMode = !emojiBigMode;
    renderEmojiPanel();
  });
}

let emojiBigMode = false;

function openEmojiPanel() {
  $('emojiPanel').hidden = false;
  $('emojiBtn').classList.add('on');
  state.emojiOpen = true;
  document.body.classList.add('emoji-open');
  renderEmojiPanel();
}

function closeEmojiPanel() {
  const p = $('emojiPanel');
  if (p) p.hidden = true;
  const b = $('emojiBtn');
  if (b) b.classList.remove('on');
  document.body.classList.remove('emoji-open');
  state.emojiOpen = false;
}

$('emojiBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  if (state.emojiOpen) closeEmojiPanel();
  else openEmojiPanel();
});

document.addEventListener('click', (e) => {
  if (!state.emojiOpen) return;
  if (e.target.closest('#emojiPanel') || e.target.closest('#emojiBtn')) return;
  closeEmojiPanel();
});

/* ================================================================== */
/* 图片                                                                */
/* ================================================================== */

function pickImage() {
  const input = $('fileInput');
  input.value = '';
  input.click();
}

$('imageBtn').addEventListener('click', pickImage);

$('fileInput').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  if (!/^image\//.test(file.type)) return toast('只能发送图片');
  toast('正在处理图片…');
  try {
    const out = await compressImage(file);
    await sendMessage({ type: 'image', dataUrl: out.dataUrl, w: out.w, h: out.h, text: '[图片]', rawText: '' });
  } catch (err) {
    toast(err.message || '图片处理失败');
  }
});

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('这张图片读不出来')); };
    img.src = url;
  });
}

async function compressImage(file) {
  const img = await loadImage(file);
  let maxSide = 1280;
  let quality = 0.72;
  let dataUrl = '';
  let w = img.width;
  let h = img.height;
  for (let round = 0; round < 5; round++) {
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    w = Math.round(img.width * scale);
    h = Math.round(img.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrl.length <= 120000) break;
    maxSide = Math.round(maxSide * 0.78);
    quality = Math.max(0.45, quality - 0.08);
  }
  if (dataUrl.length > 260000) throw new Error('这张图太大了，换一张小一点的');
  return { dataUrl, w, h };
}

/* ================================================================== */
/* 聊天头菜单                                                          */
/* ================================================================== */

let chatMenuEl = null;

els.chatMoreBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (chatMenuEl) { chatMenuEl.remove(); chatMenuEl = null; return; }
  const info = peerInfo(state.currentPeerId);
  if (!info) return;
  const div = document.createElement('div');
  div.className = 'chat-menu';
  div.innerHTML = info.group
    ? `<button data-act="gset">群设置</button><button data-act="clear">清空聊天记录</button>`
    : `<button data-act="cate">移到分组</button><button data-act="clear">清空聊天记录</button><button class="danger" data-act="del">删除好友</button>`;
  el_chatMain().appendChild(div);
  chatMenuEl = div;
  div.querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => {
      const act = b.dataset.act;
      div.remove();
      chatMenuEl = null;
      if (act === 'gset') openGroupSettings(state.currentPeerId.slice(2));
      if (act === 'cate') openFriendModal(state.currentPeerId);
      if (act === 'del') removeFriendFlow(state.currentPeerId);
      if (act === 'clear') clearChat(state.currentPeerId);
    });
  });
});

function el_chatMain() {
  return $('chatMain');
}

document.addEventListener('click', (e) => {
  if (chatMenuEl && !e.target.closest('.chat-menu') && !e.target.closest('#chatMoreBtn')) {
    chatMenuEl.remove();
    chatMenuEl = null;
  }
});

function clearChat(peerId) {
  if (!confirm('清空这个聊天的本机记录？对方那边不受影响。')) return;
  state.messages[peerId] = [];
  localStorage.removeItem('kate.msgs.' + peerId);
  rerenderMessages();
  toast('已清空本机聊天记录');
}

/* ================================================================== */
/* 好友分组                                                            */
/* ================================================================== */

const groupCateModal = $('groupCateModal');
const friendModal = $('friendModal');

function openCateModal() {
  renderCateList();
  groupCateModal.hidden = false;
}

$('groupCateClose').addEventListener('click', () => (groupCateModal.hidden = true));
groupCateModal.addEventListener('click', (e) => {
  if (e.target === groupCateModal) groupCateModal.hidden = true;
});

function renderCateList() {
  $('cateList').innerHTML = state.cates
    .map((c) => {
      const n = state.friends.filter((f) => cateOf(f.id) === c.id).length;
      const canDel = state.cates.length > 1 && c.id !== 'default';
      return `<div class="cate-row" data-id="${c.id}">
        <span class="cname">${escapeHtml(c.name)}</span>
        <span class="count">${n} 人</span>
        ${canDel ? `<button class="del" data-del="${c.id}" title="删除分组">✕</button>` : ''}
      </div>`;
    })
    .join('');
  $('cateList').querySelectorAll('.cname').forEach((span) => {
    span.addEventListener('click', () => renameCate(span.parentElement.dataset.id));
  });
  $('cateList').querySelectorAll('button[data-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.del;
      state.cates = state.cates.filter((c) => c.id !== id);
      state.friends.forEach((f) => { if (state.friendCate[f.id] === id) state.friendCate[f.id] = 'default'; });
      saveCates();
      saveFriendCate();
      renderCateList();
      renderGroupBar();
      renderFriends();
    });
  });
}

function renameCate(id) {
  const c = state.cates.find((x) => x.id === id);
  if (!c) return;
  const name = prompt('分组名称', c.name);
  if (!name) return;
  c.name = name.trim().slice(0, 12) || c.name;
  saveCates();
  renderCateList();
  renderGroupBar();
  renderFriends();
}

$('cateAddBtn').addEventListener('click', () => {
  const input = $('cateName');
  const name = input.value.trim().slice(0, 12);
  if (!name) return toast('先写个分组名称');
  if (state.cates.some((c) => c.name === name)) return toast('这个分组已经存在');
  state.cates.push({ id: 'c' + Date.now().toString(36), name });
  input.value = '';
  saveCates();
  renderCateList();
  renderGroupBar();
  renderFriends();
});

function openFriendModal(friendId) {
  const f = state.friends.find((x) => x.id === friendId);
  if (!f) return;
  $('friendModalName').textContent = f.nickname || f.username;
  const cur = cateOf(friendId);
  $('friendGroupChips').innerHTML = state.cates
    .map((c) => `<button class="chip ${c.id === cur ? 'on' : ''}" data-cid="${c.id}">${escapeHtml(c.name)}</button>`)
    .join('');
  $('friendGroupChips').querySelectorAll('.chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.friendCate[friendId] = btn.dataset.cid;
      saveFriendCate();
      renderGroupBar();
      renderFriends();
      toast(`已移到「${state.cates.find((c) => c.id === btn.dataset.cid).name}」`);
      friendModal.hidden = true;
    });
  });
  $('friendRemoveBtn').onclick = () => removeFriendFlow(friendId);
  friendModal.hidden = false;
}

$('friendModalClose').addEventListener('click', () => (friendModal.hidden = true));
friendModal.addEventListener('click', (e) => {
  if (e.target === friendModal) friendModal.hidden = true;
});

async function removeFriendFlow(friendId) {
  friendModal.hidden = true;
  const f = state.friends.find((x) => x.id === friendId);
  if (!f) return;
  if (!confirm(`确定删除好友「${f.nickname || f.username}」？聊天记录会一起清掉。`)) return;
  try {
    await api('/api/friends/remove', { method: 'POST', body: JSON.stringify({ friendId }) });
  } catch (_) {}
  state.friends = state.friends.filter((x) => x.id !== friendId);
  delete state.messages[friendId];
  localStorage.removeItem('kate.msgs.' + friendId);
  renderGroupBar();
  renderFriends();
  if (state.currentPeerId === friendId) backToList();
  toast('已删除好友');
}

/* ================================================================== */
/* 群聊                                                                */
/* ================================================================== */

const groupModal = $('groupModal');
const groupSetModal = $('groupSetModal');
let editingGroupId = null;

$('newGroupBtn').addEventListener('click', () => openGroupModal());

function openGroupModal() {
  if (!state.friends.length) return toast('先加几位好友，才能建群');
  state.groupPick = new Set();
  $('groupName').value = '';
  renderPickList($('groupPickList'), state.friends, state.groupPick);
  groupModal.hidden = false;
}

function renderPickList(container, list, picked) {
  if (!list.length) {
    container.innerHTML = '<div class="pick-empty">没有可选的好友</div>';
    return;
  }
  container.innerHTML = list
    .map((f) => `<div class="pick-item ${picked.has(f.id) ? 'on' : ''}" data-id="${f.id}">
      ${avatarHtml(f, { small: true })}
      <span>${escapeHtml(f.nickname || f.username)}</span>
      <span class="tick">✓</span>
    </div>`)
    .join('');
  container.querySelectorAll('.pick-item').forEach((node) => {
    node.addEventListener('click', () => {
      const id = node.dataset.id;
      if (picked.has(id)) picked.delete(id);
      else picked.add(id);
      node.classList.toggle('on', picked.has(id));
    });
  });
}

$('groupClose').addEventListener('click', () => (groupModal.hidden = true));
groupModal.addEventListener('click', (e) => {
  if (e.target === groupModal) groupModal.hidden = true;
});

$('groupCreateBtn').addEventListener('click', async () => {
  const name = $('groupName').value.trim();
  const members = Array.from(state.groupPick);
  if (!name) return toast('给群聊起个名字');
  if (!members.length) return toast('至少选一位好友');
  try {
    const data = await api('/api/groups/create', { method: 'POST', body: JSON.stringify({ name, members }) });
    upsertLocalGroup(Object.assign({ unread: 0, lastMessage: null }, data.group));
    renderGroups();
    groupModal.hidden = true;
    switchTab('groups');
    toast(`群聊「${data.group.name}」建好了`);
    openChat('g:' + data.group.id);
  } catch (err) {
    toast(err.message);
  }
});

function openGroupSettings(gid) {
  const g = state.groups.find((x) => x.id === gid);
  if (!g) return;
  editingGroupId = gid;
  $('groupSetName').value = g.name;
  const memberIds = g.members || [];
  const selfCard = {
    id: state.me.id,
    username: state.me.username,
    nickname: `${state.me.nickname || state.me.username}（我）`,
    avatarColor: state.me.avatarColor,
  };
  const members = memberIds
    .map((id) => (id === state.me.id ? selfCard : state.friends.find((f) => f.id === id)))
    .filter(Boolean);
  const iAmOwner = g.owner === state.me.id;
  $('groupMembers').innerHTML = members.length
    ? members
        .map((f) => {
          const canKick = iAmOwner && f.id !== g.owner;
          return `<div class="pick-item" data-mid="${f.id}">
            ${avatarHtml(f, { small: true })}
            <span>${escapeHtml(f.nickname || f.username)}</span>
            <span class="count" style="margin-left:auto;font-size:11.5px;color:#9aa2b4">${f.id === g.owner ? '群主' : '成员'}</span>
            ${canKick ? `<button class="mini-btn ghost kick" data-kick="${f.id}" style="margin-left:8px;padding:3px 9px;font-size:11.5px">移除</button>` : ''}
          </div>`;
        })
        .join('')
    : '<div class="pick-empty">成员列表只显示本机好友</div>';
  $('groupMembers').querySelectorAll('button[data-kick]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      kickMember(gid, btn.dataset.kick);
    });
  });
  state.groupPick = new Set();
  renderPickList($('groupAddList'), state.friends.filter((f) => memberIds.indexOf(f.id) < 0), state.groupPick);
  groupSetModal.hidden = false;
}

async function kickMember(gid, memberId) {
  const f = state.friends.find((x) => x.id === memberId);
  const nm = f ? f.nickname || f.username : memberId;
  if (!confirm(`把「${nm}」移出群聊？`)) return;
  try {
    const data = await api('/api/groups/remove', { method: 'POST', body: JSON.stringify({ gid, memberId }) });
    upsertLocalGroup(data.group);
    renderGroups();
    openGroupSettings(gid);
    toast(`已把「${nm}」移出群聊`);
  } catch (err) {
    toast(err.message);
  }
}

$('groupSetClose').addEventListener('click', () => (groupSetModal.hidden = true));
groupSetModal.addEventListener('click', (e) => {
  if (e.target === groupSetModal) groupSetModal.hidden = true;
});

$('groupSaveBtn').addEventListener('click', async () => {
  if (!editingGroupId) return;
  const name = $('groupSetName').value.trim();
  const add = Array.from(state.groupPick);
  try {
    if (name) {
      const data = await api('/api/groups/rename', { method: 'POST', body: JSON.stringify({ gid: editingGroupId, name }) });
      upsertLocalGroup(data.group);
    }
    if (add.length) {
      const data2 = await api('/api/groups/invite', { method: 'POST', body: JSON.stringify({ gid: editingGroupId, members: add }) });
      upsertLocalGroup(data2.group);
    }
    renderGroups();
    renderPeerHeader();
    groupSetModal.hidden = true;
    toast('已保存');
  } catch (err) {
    toast(err.message);
  }
});

$('groupLeaveBtn').addEventListener('click', async () => {
  if (!editingGroupId) return;
  if (!confirm('退出这个群聊？之后不会再收到群消息。')) return;
  const gid = editingGroupId;
  try { await api('/api/groups/leave', { method: 'POST', body: JSON.stringify({ gid }) }); } catch (_) {}
  state.groups = state.groups.filter((x) => x.id !== gid);
  renderGroups();
  groupSetModal.hidden = true;
  if (state.currentPeerId === 'g:' + gid) backToList();
  toast('已退出群聊');
});

/* ================================================================== */
/* 个人助手                                                            */
/* ================================================================== */

const LS_AGENT_LOG = 'kate.agent.log';
const AGENT_AVATARS = ['🤖', '🐱', '🐶', '🦊', '🐼', '🌟', '🍀', '🐧'];

const agentEl = $('agent');
const agentPanel = $('agentPanel');
let agentLog = [];

function loadAgentLog() {
  try { agentLog = JSON.parse(localStorage.getItem(LS_AGENT_LOG) || '[]'); } catch (_) { agentLog = []; }
}

function saveAgentLog() {
  try { localStorage.setItem(LS_AGENT_LOG, JSON.stringify(agentLog.slice(-40))); } catch (_) {}
}

function renderAgent() {
  $('agentName').textContent = state.agent.name;
  $('agentAva').textContent = state.agent.avatar;
  $('agentFabAva').textContent = state.agent.avatar;
  $('agentInput').placeholder = `跟${state.agent.name}说点什么…`;
  $('agentNameInput').value = state.agent.name;
  $('agentAvatarPicks').innerHTML = AGENT_AVATARS.map(
    (a) => `<button class="${a === state.agent.avatar ? 'on' : ''}" data-a="${a}">${a}</button>`
  ).join('');
  $('agentAvatarPicks').querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => {
      state.agent.avatar = b.dataset.a;
      renderAgent();
    });
  });

  $('agentLog').innerHTML = agentLog
    .map((m) => `<div class="agent-msg ${m.from === 'me' ? 'me' : 'bot'}">${escapeHtml(m.text)}</div>`)
    .join('');
  $('agentLog').scrollTop = $('agentLog').scrollHeight;

  const quick = ['谁在线', '有未读吗', '陪我聊会儿', '帮我决定', '能做什么'];
  $('agentQuick').innerHTML = quick.map((q) => `<button data-q="${q}">${q}</button>`).join('');
  $('agentQuick').querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => askAgent(b.dataset.q));
  });
}

function agentSay(text) {
  agentLog.push({ from: 'bot', text });
  saveAgentLog();
  if (state.agentOpen) renderAgent();
  return text;
}

function agentUserSaid(text) {
  agentLog.push({ from: 'me', text });
  saveAgentLog();
  if (state.agentOpen) renderAgent();
}

function openAgentPanel() {
  agentPanel.hidden = false;
  state.agentOpen = true;
  document.body.classList.add('agent-open');
  if (installBar) installBar.hidden = true;
  renderAgent();
  if (!state.agent.greeted) {
    state.agent.greeted = true;
    saveAgent();
    setTimeout(() => {
      agentSay(greetLine());
      agentSay('想聊什么随时叫我：问我在线情况、让我提醒你、或者单纯陪你说说话都行。');
    }, 320);
  }
  setTimeout(() => $('agentInput').focus(), 260);
}

function hideAgentPanel() {
  agentPanel.hidden = true;
  state.agentOpen = false;
  document.body.classList.remove('agent-open');
}

$('agentFab').addEventListener('click', () => {
  if (state.agentOpen) hideAgentPanel();
  else openAgentPanel();
});
$('agentCloseBtn').addEventListener('click', hideAgentPanel);
$('agentSend').addEventListener('click', () => {
  const v = $('agentInput').value.trim();
  if (!v) return;
  $('agentInput').value = '';
  askAgent(v);
});
$('agentInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    $('agentSend').click();
  }
});

$('agentSettingBtn').addEventListener('click', () => {
  $('agentNameInput').value = state.agent.name;
  renderAgent();
  $('agentSetModal').hidden = false;
});
$('agentSetClose').addEventListener('click', () => ($('agentSetModal').hidden = true));
$('agentSetModal').addEventListener('click', (e) => {
  if (e.target === $('agentSetModal')) $('agentSetModal').hidden = true;
});
$('agentSave').addEventListener('click', () => {
  const name = $('agentNameInput').value.trim().slice(0, 8);
  if (name) state.agent.name = name;
  saveAgent();
  renderAgent();
  $('agentSetModal').hidden = true;
  toast(`以后就叫我 ${state.agent.name} 吧`);
});

/* ---------------- 助手大脑（纯本地规则） ---------------- */

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

function greetLine() {
  const h = new Date().getHours();
  const n = state.agent.name;
  if (h < 6) return `这么晚还没睡呀，我是${n}，陪你熬一会儿。`;
  if (h < 11) return `早上好，我是${n}，今天也一起加油。`;
  if (h < 14) return `中午好，我是${n}，记得吃饭。`;
  if (h < 19) return `下午好，我是${n}，有什么要我帮忙的吗？`;
  return `晚上好，我是${n}，今天过得怎么样？`;
}

function onlineNames() {
  return state.friends.filter((f) => state.online.has(f.id)).map((f) => f.nickname || f.username);
}

function unreadTotal() {
  const a = state.friends.reduce((s, f) => s + (f.unread || 0), 0);
  const b = state.groups.reduce((s, g) => s + (g.unread || 0), 0);
  return a + b;
}

function todayMsgCount() {
  let n = 0;
  const today = dayKey(Date.now());
  Object.keys(state.messages).forEach((k) => {
    (state.messages[k] || []).forEach((m) => { if (dayKey(m.ts) === today) n++; });
  });
  return n;
}

const JOKES = [
  '我刚想给你讲个笑话，结果忘了。……这本身好像就是笑话。',
  '为什么程序员总分不清万圣节和圣诞节？因为 Oct 31 == Dec 25。',
  '我朋友说他减肥了，我说你怎么证明？他说：我现在能穿上以前的裤子——当围巾。',
  '有个人问我：你为什么不睡觉？我说：因为我在等一个不困的理由。',
];

const PRAISES = [
  '你这个人吧，说话不多，但每句都挺有分量的。',
  '说真的，你能坚持把凯特用起来，就已经比很多人有耐心了。',
  '我觉得你挺厉害的，只是你自己可能没发现。',
];

const ENCOURAGES = [
  '别急，事情一件一件来，你已经在往前走了。',
  '累了就歇十分钟，天塌不下来。',
  '你做得到的。真做不成，我陪你一起想办法。',
];

const SMALLTALK = [
  '嗯，我在听。',
  '这个我记下了，你继续说。',
  '有点意思，然后呢？',
  '你这么一说，我也好奇了。',
  '我不太懂人情世故，但我知道你现在想说这个。',
];

function safeCalc(expr) {
  const cleaned = String(expr).replace(/[^0-9+\-*/().% ]/g, '');
  if (!cleaned.trim()) return null;
  try {
    // eslint-disable-next-line no-new-func
    const v = Function(`"use strict";return (${cleaned})`)();
    if (typeof v === 'number' && isFinite(v)) return v;
  } catch (_) {}
  return null;
}

function askAgent(raw) {
  const text = String(raw || '').trim();
  if (!text) return;
  agentUserSaid(text);
  const t = text.toLowerCase();
  const n = state.agent.name;

  const reply = (s) => setTimeout(() => agentSay(s), 260 + Math.random() * 320);

  if (/^(你好|您好|hi|hello|嗨|在吗|在不在)/.test(t)) {
    return reply(pick([`在的在的，${greetLine().replace(/^.*?，/, '')}`, '我在，随叫随到。', `嗨，${n}在呢。`]));
  }
  if (/你叫什么|你是谁|你的名字/.test(t)) {
    return reply(`我叫${n}，是你自己起的名字。想换的话，点我右上角的齿轮。`);
  }
  if (/几点|时间/.test(t)) {
    const d = new Date();
    return reply(`现在是 ${pad(d.getHours())}:${pad(d.getMinutes())}。`);
  }
  if (/几号|日期|星期|礼拜/.test(t)) {
    const d = new Date();
    const w = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
    return reply(`今天是 ${d.getMonth() + 1} 月 ${d.getDate()} 日，${w}。`);
  }
  if (/谁在线|在线的人|有谁在/.test(t)) {
    const list = onlineNames();
    if (!list.length) return reply('现在一个好友都不在线，安静得很。要不我陪你说说话？');
    return reply(`${list.length} 位在线：${list.slice(0, 8).join('、')}。`);
  }
  if (/未读|有消息|几条消息/.test(t)) {
    const u = unreadTotal();
    return reply(u ? `还有 ${u} 条没看，去点一下吧，别晾着人家。` : '干干净净，一条未读都没有。');
  }
  if (/几个好友|好友数|多少好友/.test(t)) {
    return reply(`你有 ${state.friends.length} 位好友，${state.groups.length} 个群聊。`);
  }
  if (/今天.*(聊|发).*(多少|几)/.test(t) || /消息数/.test(t)) {
    return reply(`今天这个界面里一共 ${todayMsgCount()} 条消息。`);
  }
  if (/^(打开|找|看看)\s*/.test(text)) {
    const key = text.replace(/^(打开|找|看看)\s*/, '').trim();
    const hit = state.friends.find((f) => (f.nickname || '').includes(key) || f.username.includes(key));
    if (hit) { openChat(hit.id); return reply(`好，帮你打开和 ${hit.nickname || hit.username} 的聊天。`); }
    return reply(`没找到叫「${key}」的好友。`);
  }
  if (/算|等于|多少$|^[\d+\-*/(). %]+$/.test(t) && /[\d]/.test(t)) {
    const expr = text.replace(/[^\d+\-*/(). %]/g, '');
    const v = safeCalc(expr);
    if (v !== null) return reply(`${expr.trim()} = ${Number(v.toFixed(6))}`);
  }
  if (/提醒|闹钟/.test(t)) {
    const m = text.match(/(\d+)\s*(分钟|分|小时后|小时)/);
    const what = text.replace(/.*提醒我?/, '').trim() || '该做的事情';
    if (m) {
      const minutes = Number(m[1]) * (m[2].indexOf('小时') >= 0 ? 60 : 1);
      if (minutes > 0 && minutes <= 600) {
        setTimeout(() => toast(`⏰ ${n} 提醒你：${what}`), minutes * 60000);
        return reply(`好，${minutes} 分钟后提醒你：${what}。别关掉凯特哦。`);
      }
    }
    return reply('你可以说「20分钟后提醒我喝水」，我记在本机上。');
  }
  if (/抽签|随机|选一个|帮我决定|决定/.test(t)) {
    const opts = text.split(/[，,、]/).filter((x) => x.trim().length > 0);
    if (opts.length >= 2) return reply(`我选「${pick(opts).trim()}」。`);
    return reply(pick(['那就抛个硬币吧——正面去，反面不去。我帮你按了：正面。', '我的建议是：先睡一觉，明天再说。', '我偏向第一个选项，但你自己更清楚。']));
  }
  if (/笑话|搞笑/.test(t)) return reply(pick(JOKES));
  if (/夸|表扬|好看|厉害/.test(t)) return reply(pick(PRAISES));
  if (/难过|累|烦|压力|emo|不开心/.test(t)) return reply(pick(ENCOURAGES));
  if (/晚安/.test(t)) return reply('晚安，做个好梦。手机放远一点。');
  if (/早安|早上好/.test(t)) return reply('早，今天也要好好吃饭。');
  if (/谢谢|感谢/.test(t)) return reply(pick(['不客气，应该的。', '跟我还客气。', '记着你的好呢。']));
  if (/能做什么|帮助|功能|会什么/.test(t)) {
    return reply('我能干这些：\n· 报时、报日期\n· 看谁在线、几条未读、今天聊了多少\n· 「打开 张三」直接跳聊天\n· 算数、帮你拿主意、讲笑话\n· 「20分钟后提醒我喝水」\n· 单纯陪你说话');
  }
  if (/群/.test(t) && /建|创建|开/.test(t)) {
    return reply('建群在左边「群聊」标签里，点一下就能把好友拉进来。');
  }
  if (/改名|换名/.test(t)) {
    return reply('点我右上角齿轮，名字和形象都能改。');
  }
  if (/图片|发图/.test(t)) {
    return reply('聊天框左边那个「＋」就是发图片，会自动压小，不占流量。');
  }

  return reply(pick(SMALLTALK.concat([
    `这个我还真答不上来，但我在听。`,
    `你要不要试试问我「谁在线」或者「帮我决定」？`,
    `我只会本机的这些小事，复杂的问题得靠你自己啦。`,
  ])));
}

function nudgeAgent(kind) {
  if (!state.agent || Math.random() > 0.12) return;
  if (!state.agentOpen) return;
  const f = state.friends.find((x) => (x.unread || 0) > 0);
  if (!f) return;
  agentSay(`${f.nickname || f.username} 给你发消息了，要不要看看？`);
}

let lastReactAt = 0;
function agentReactToSend() {
  if (!state.agentOpen) return;
  const now = Date.now();
  if (now - lastReactAt < 25000) return;
  if (Math.random() > 0.18) return;
  lastReactAt = now;
  const lines = ['发出去啦。', '这句我觉得挺好的。', '嗯，说得不错。', '等对方回你吧。'];
  setTimeout(() => agentSay(pick(lines)), 600);
}

/* ================================================================== */
/* 引导：第一次进入提示                                                */
/* ================================================================== */

function firstRunTips() {
  loadAgentLog();
  if (!localStorage.getItem('kate.tips.done')) {
    localStorage.setItem('kate.tips.done', '1');
    setTimeout(() => toast('右下角有个小助手，点它可以聊天、问事情'), 2600);
  }
}

/* ================================================================== */
/* 启动                                                                */
/* ================================================================== */

loadLocalSettings();
renderAgent();

const bootStart = Date.now();
boot().then(() => {
  firstRunTips();
}).catch(() => {}).finally(() => {
  const wait = Math.max(200, 1100 - (Date.now() - bootStart));
  setTimeout(hideSplash, wait);
});
