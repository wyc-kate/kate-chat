'use strict';

/**
 * 端到端冒烟测试：两个账号注册 → 加好友 → 实时收发消息 → 历史记录
 * 运行方式：先 node server.js，再 node test/smoke.js
 */

const { io } = require('socket.io-client');

const BASE = process.env.BASE || 'http://localhost:3000';
const rand = Math.random().toString(36).slice(2, 7);
const A = { username: `alice_${rand}`, nickname: '小艾', password: 'pass123456' };
const B = { username: `bob_${rand}`, nickname: '小博', password: 'pass123456' };

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures++;
    console.log(`  ✗ ${name}${extra ? ' → ' + JSON.stringify(extra) : ''}`);
  }
}

async function call(path, { token, method = 'GET', body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: `Bearer ${token}` } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function connect(token) {
  return new Promise((resolve, reject) => {
    const socket = io(BASE, { auth: { token }, transports: ['websocket'] });
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', reject);
  });
}

const waitFor = (socket, event, predicate, timeout = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`等待事件 ${event} 超时`)), timeout);
    socket.on(event, (payload) => {
      if (!predicate || predicate(payload)) {
        clearTimeout(timer);
        resolve(payload);
      }
    });
  });

(async () => {
  console.log('1) 页面与服务健康检查');
  const home = await fetch(BASE + '/');
  const html = await home.text();
  check('首页返回 200 且包含应用容器', home.status === 200 && html.includes('appView'));
  const health = await call('/api/health');
  check('健康检查可用', health.data.ok === true, health.data);

  console.log('2) 注册与登录');
  const regA = await call('/api/register', { method: 'POST', body: A });
  check('A 注册成功', regA.status === 200 && !!regA.data.token, regA.data);
  const regB = await call('/api/register', { method: 'POST', body: B });
  check('B 注册成功', regB.status === 200 && !!regB.data.token, regB.data);
  const dup = await call('/api/register', { method: 'POST', body: A });
  check('重复账号被拒绝', dup.status === 409, dup.data);
  const badPwd = await call('/api/login', { method: 'POST', body: { username: A.username, password: 'wrong-pass' } });
  check('错误密码被拒绝', badPwd.status === 401, badPwd.data);
  const relogin = await call('/api/login', { method: 'POST', body: A });
  check('A 可正常登录', relogin.status === 200 && !!relogin.data.token);

  const tokenA = regA.data.token;
  const tokenB = regB.data.token;
  const idA = regA.data.user.id;
  const idB = regB.data.user.id;

  console.log('3) 搜索与好友申请');
  const search = await call(`/api/users/search?q=${B.username}`, { token: tokenA });
  check('按账号能搜到对方', search.data.users?.length === 1 && search.data.users[0].id === idB, search.data);
  const self = await call('/api/users/search?q=' + A.username, { token: tokenA });
  check('搜索结果不含自己', self.data.users?.length === 0);

  const socketB = await connect(tokenB);
  const socketA = await connect(tokenA);
  const requestSeen = waitFor(socketB, 'friend:request');
  const req = await call('/api/friends/request', { method: 'POST', body: { userId: idB }, token: tokenA });
  check('A 发起好友申请成功', req.status === 200, req.data);
  const reqPush = await requestSeen;
  check('B 实时收到好友申请', reqPush && reqPush.user.id === idA);

  const boot = await call('/api/bootstrap', { token: tokenB });
  check('B 的申请列表里有这条申请', boot.data.requests.length === 1 && boot.data.requests[0].incoming === true, boot.data.requests);
  const requestId = boot.data.requests[0].id;

  const addedSeen = waitFor(socketA, 'friend:added');
  const respond = await call('/api/friends/respond', {
    method: 'POST',
    body: { requestId, action: 'accept' },
    token: tokenB,
  });
  check('B 同意申请', respond.status === 200 && respond.data.accepted === true, respond.data);
  const added = await addedSeen;
  check('A 实时收到成为好友通知', added && added.user.id === idB);

  const bootA = await call('/api/bootstrap', { token: tokenA });
  check('A 的好友列表包含 B', bootA.data.friends.some((f) => f.id === idB), bootA.data.friends);

  console.log('4) 实时收发消息');
  const incoming = waitFor(socketB, 'message:new', (p) => p.message.text === '你好，在吗？');
  const ack = await new Promise((resolve) => socketA.emit('message:send', { to: idB, text: '你好，在吗？' }, resolve));
  check('A 发送消息成功', ack && ack.ok === true, ack);
  const received = await incoming;
  check('B 实时收到消息', received && received.message.from === idA && received.peer.id === idA);

  const back = waitFor(socketA, 'message:new', (p) => p.message.text === '在的，刚上线');
  socketB.emit('message:send', { to: idA, text: '在的，刚上线' }, () => {});
  const receivedBack = await back;
  check('A 能收到 B 的回复', receivedBack && receivedBack.message.from === idB);

  const readSeen = waitFor(socketA, 'messages:read', (p) => p.by === idB);
  socketB.emit('messages:read', { peerId: idA });
  const readEvent = await readSeen;
  check('已读回执可以互通', readEvent && readEvent.by === idB);

  const history = await call(`/api/messages/${idB}?limit=50`, { token: tokenA });
  check('聊天记录已持久化（2 条）', history.data.messages.length === 2, history.data.messages);
  check('记录按时间正序', history.data.messages[0].text === '你好，在吗？', history.data.messages[0]);

  const unreadBoot = await call('/api/bootstrap', { token: tokenB });
  const friendB = unreadBoot.data.friends.find((f) => f.id === idA);
  check('未读数随已读清零', friendB.unread === 0, friendB);

  console.log('5) 权限校验');
  const noAuth = await call('/api/bootstrap');
  check('未登录访问被拒绝', noAuth.status === 401, noAuth.data);
  const outsider = await call('/api/register', {
    method: 'POST',
    body: { username: `carl_${rand}`, password: 'pass123456' },
  });
  const tokenC = outsider.data.token;
  const strangerMsg = await call('/api/messages', { method: 'POST', body: { to: idA, text: '陌生人骚扰' }, token: tokenC });
  check('非好友无法发消息', strangerMsg.status === 400, strangerMsg.data);
  const strangerHistory = await call(`/api/messages/${idA}`, { token: tokenC });
  check('非好友看不到聊天记录', strangerHistory.status === 404 || strangerHistory.data.messages.length === 0, strangerHistory.data);

  socketA.disconnect();
  socketB.disconnect();
  console.log(failures ? `\n结果：${failures} 项失败\n` : '\n结果：全部通过\n');
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error('测试异常：', err);
  process.exit(1);
});
