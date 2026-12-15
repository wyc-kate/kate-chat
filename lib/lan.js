'use strict';

const os = require('os');

/** 本机可被局域网访问的 IPv4 地址（排除回环、虚拟网卡优先靠后） */
function lanAddresses() {
  const list = [];
  const ifaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      list.push({ name, address: addr.address });
    }
  }
  const score = (item) => {
    if (item.address.startsWith('169.254.')) return 99; // 自动私有地址，手机连不上
    if (item.address.startsWith('192.168.')) return 0;
    if (item.address.startsWith('10.')) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(item.address)) return 2;
    return 5;
  };
  return list.filter((item) => !item.address.startsWith('169.254.')).sort((a, b) => score(a) - score(b));
}

module.exports = { lanAddresses };
