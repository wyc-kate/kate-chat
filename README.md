# 凯特 · 在线聊天软件

「凯特」是一套自托管的在线聊天应用：注册账号、互加好友、实时收发消息。电脑浏览器直接打开就能用，手机装安卓 App（或添加到桌面）也能用。**只要服务器在公网上，用户之间不需要连同一个 Wi-Fi，也不需要有电脑一直开着。**

- 后端：Node.js + Express + Socket.IO（WebSocket 实时推送）
- 前端：原生 HTML/CSS/JavaScript 单页应用，手机 / 电脑自适应
- 数据：JSON 文件 `data/chat-data.json`，原子写入，重启不丢
- 客户端：安卓 APK（`mobile-android/凯特.apk`）+ PWA（iOS 可添加到主屏幕）

## 一、先搞清楚一个关键点

聊天必须有**一台大家都能访问到的服务器**：你发消息，服务器收下再转给好友。

| 用法 | 谁在当服务器 | 手机端能不能独立用 | 适合 |
| --- | --- | --- | --- |
| A. 部署到云服务器 | 云服务器（常开） | 能，装完 App 注册就能加好友聊 | 想让别人下载就能用 |
| B. 部署到 Render / Fly 免费托管 | 平台 | 能（免费实例会休眠、数据可能丢） | 零成本试水 |
| C. 只在自己电脑上跑 | 你的电脑 | 不能，手机和电脑必须同一个 Wi-Fi | 自己两台设备互聊 |

当前安装包默认走 **C 模式**（首次打开自动搜同一 Wi-Fi 下的电脑）。要让 App「下载即用、不依赖电脑」，做完 A 或 B 之后用 `SERVER_URL` 重新出包（见第四节），地址会写死进安装包。

## 二、电脑上本地跑起来（C 模式，最快验证）

1. 装 Node.js 18+：https://nodejs.org
2. 双击 **`启动.bat`**，浏览器自动打开 http://localhost:3000
3. 注册两个账号互加好友即可聊天；手机连同一个 Wi-Fi 也能访问（启动日志会打印 `http://192.168.x.x:3000`）

手动启动：

```bash
npm install      # 已带 node_modules 可跳过
node server.js   # 默认 3000 端口
```

## 三、部署到公网（A 模式，所有人都能用）

### 方式 A1：云服务器（推荐，最稳）

买一台轻量云服务器（阿里云 / 腾讯云，1 核 2G 够用，约 ¥24 元/月起），系统选 Ubuntu 22.04。把项目整个目录传上去（scp / 宝塔面板 / 拖文件都行），然后：

```bash
# 有域名（推荐，会自动配 HTTPS）
bash deploy/deploy-vps.sh kate.example.com

# 还没域名，先用 IP 测试
bash deploy/deploy-vps.sh
```

脚本会装 Node 20、Nginx、systemd 服务，配好 WebSocket 反代，有域名时自动申请免费证书。跑完访问 `https://你的域名` 就能注册使用。

> 域名记得先解析到服务器 IP；安全组 / 防火墙放行 80、443。

### 方式 A2：Render 免费托管

1. 把项目推到 GitHub（不含 `node_modules`、`data`）。
2. Render → New → Blueprint，选这个仓库，按 `deploy/render.yaml` 自动创建。
3. 部署完成后把 `PUBLIC_URL` 环境变量改成平台给的地址（如 `https://kate-chat.onrender.com`）。

免费实例 15 分钟无人访问会休眠（首次打开慢几秒），重新部署会清空磁盘数据；要长期用就升 Starter 并挂 Persistent Disk。

### 方式 A3：Fly.io

```bash
fly launch --no-deploy      # 使用 deploy/fly.toml
fly volumes create kate_data --size 1
fly deploy
```

### 部署后必做

把 `PUBLIC_URL` 设成最终访问地址（https 域名），作用有三：二维码指向公网地址、启动日志打印公网地址、跨域接口放行。例：

```bash
PUBLIC_URL=https://kate.example.com node server.js
```

systemd 部署时改 `/etc/systemd/system/kate.service` 里的 `Environment=PUBLIC_URL=...`，然后 `systemctl daemon-reload && systemctl restart kate`。

## 四、出安装包（把服务器地址写进 App）

```bash
# 装完就能用：地址内置，首次打开直接进登录页
SERVER_URL=https://kate.example.com bash mobile-android/build.sh

# 不传 SERVER_URL：首次打开自动搜局域网，搜不到就让你填地址
bash mobile-android/build.sh
```

产物是 `mobile-android/凯特.apk`（包名 `com.kate.chat`，最低安卓 5.0，已签名）。出包需要 Android SDK（build-tools 34、platforms android-34）和 JDK 17。

装 App 后：注册账号 → 搜好友账号或昵称 → 发申请 → 对方同意 → 开聊。整个过程不需要电脑参与。

网页版同样支持指定服务器：改 `public/config.js` 里的 `server` 字段（留空表示同源），适合把网页和接口分开部署。

## 五、内置演示账号

密码都是 `123456`，互为好友且已有聊天记录：

| 账号 | 昵称 |
| --- | --- |
| chenmo | 陈默 |
| linxia | 林夏 |
| laozhou | 老周 |

想从空白开始：停掉服务，删掉 `data/chat-data.json`，再启动。

## 六、功能清单

- 注册 / 登录：scrypt 加盐哈希，随机 Token 登录态，重名和密码错误都有明确提示
- 加好友：按账号或昵称搜索 → 发申请 → 接受 / 拒绝；双方互相申请自动成为好友；可删好友
- 聊天：实时收发、输入中提示、历史记录按天分组、时间戳智能显示、Enter 发送 / Shift+Enter 换行
- 状态：在线绿点、未读红点、已读回执、离线消息补拉
- 手机：安卓 App 走内置服务器或自动发现局域网、设置页可改地址、断线重连、返回键退回列表；PWA 可添加到主屏幕
- 部署：跨域（CORS）、公网地址配置、Dockerfile、Nginx（含 WebSocket 升级）、systemd、一键部署脚本

## 七、接口一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/register` | 注册 `{username, nickname, password}` |
| POST | `/api/login` | 登录 `{username, password}` |
| GET | `/api/bootstrap` | 我的信息 + 好友列表 + 好友申请 |
| GET | `/api/users/search?q=` | 搜索用户 |
| POST | `/api/friends/request` | 发好友申请 `{userId}` |
| POST | `/api/friends/respond` | 处理申请 `{requestId, action}` |
| DELETE | `/api/friends/:peerId` | 删除好友 |
| GET | `/api/messages/:peerId?limit=&before=` | 拉历史消息 |
| POST | `/api/messages` | HTTP 兜底发消息 `{to, text}` |
| GET | `/api/lan` | 可访问地址（配置 PUBLIC_URL 时首项是公网地址） |
| GET | `/api/lan/qr?url=` | 生成二维码图片 |

Socket.IO 事件：`message:send`、`message:new`、`typing`、`messages:read`、`friend:request`、`friend:added`、`presence`。

环境变量：`PORT`（默认 3000）、`DATA_FILE`、`PUBLIC_URL`（公网地址）、`DISCOVERY_PORT`（局域网发现，默认 41234）。

## 八、目录结构

```
kate-chat
├─ server.js                  # 接口 + Socket.IO + UDP 局域网发现
├─ lib/store.js               # JSON 持久化（临时文件 + rename 原子写）
├─ lib/lan.js                 # 局域网 IPv4 探测
├─ public/
│  ├─ index.html  style.css  app.js
│  ├─ config.js               # 服务器地址配置（留空 = 同源）
│  ├─ manifest.webmanifest  sw.js
│  └─ icon-192.png 等
├─ mobile-android/
│  ├─ src/com/kate/chat/MainActivity.java
│  ├─ res/values/config.xml   # server_base：打包时内置的服务器地址
│  ├─ build.sh                # 不依赖 Gradle，出包并签名；支持 SERVER_URL
│  └─ 凯特.apk
├─ deploy/                    # Dockerfile、render.yaml、fly.toml、nginx.conf、kate.service、deploy-vps.sh
├─ data/chat-data.json        # 运行时数据
├─ test/smoke.js              # 端到端测试：node test/smoke.js
└─ 启动.bat / start.bat
```

## 九、说明

- 适合个人 / 小团队 / 课程项目自托管。对外运营前建议补：登录限流、消息备份、管理员后台、账号找回。
- 数据是明文 JSON，别往里放敏感内容；HTTPS 部署后传输是加密的。
