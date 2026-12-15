'use strict';

const fs = require('fs');
const path = require('path');

/**
 * 极简 JSON 持久化：全部数据放一个文件，写入时先写临时文件再原子替换，
 * 避免进程被杀时把数据写坏。数据量在几千条消息以内完全够用。
 */
class Store {
  constructor(file) {
    this.file = file;
    this.data = {
      users: [],
      friends: [], // { a, b, since }  a/b 为排序后的两个 userId
      requests: [], // { id, from, to, status, createdAt, handledAt }
      messages: [], // { id, from, to, text, ts, read }
      sessions: {}, // token -> { userId, createdAt }
    };
    this._timer = null;
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.file)) {
        const raw = fs.readFileSync(this.file, 'utf8');
        if (raw.trim()) {
          const parsed = JSON.parse(raw);
          this.data = Object.assign(this.data, parsed);
        }
      }
    } catch (err) {
      console.error('[store] 读取数据失败，将使用空数据继续：', err.message);
      const backup = this.file + '.broken-' + Date.now();
      try { fs.copyFileSync(this.file, backup); } catch (_) {}
    }
  }

  /** 延迟合并写入，200ms 内的多次修改只落盘一次 */
  save() {
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.flush();
    }, 200);
  }

  flush() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[store] 写入数据失败：', err.message);
    }
  }
}

module.exports = Store;
