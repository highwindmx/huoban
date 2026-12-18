// U4：从 ui/templates-hb.js 单一来源生成 4 套内置模板 .hb 文件（供安装包打包）。
// 纯 Node 标准库写 ZIP（store 模式 + CRC32），零依赖。
import fs from 'node:fs';
import path from 'node:path';
import { TEMPLATES, instantiateTemplate } from '../ui/templates-hb.js';

const OUT = path.resolve('examples/templates');
fs.mkdirSync(OUT, { recursive: true });

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function zipStore(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  const nameBuf = (s) => Buffer.from(s, 'utf-8');
  for (const [name, data] of entries) {
    const nb = nameBuf(name), body = Buffer.from(data), crc = crc32(body);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034B50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(0, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(body.length, 22);
    lh.writeUInt16LE(nb.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, nb, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014B50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10); ch.writeUInt16LE(0, 12);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(body.length, 24);
    ch.writeUInt16LE(nb.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36); ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nb);
    offset += lh.length + nb.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50, 0); end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

for (const t of TEMPLATES) {
  if (t.id === 'blank') continue;
  const doc = instantiateTemplate(t.id);
  const entries = [];
  for (const f of ['manifest', 'content', 'annotations', 'sources', 'layout']) {
    entries.push([`${f}.json`, Buffer.from(JSON.stringify(doc[f], null, 2), 'utf-8')]);
  }
  for (const [name, bytes] of Object.entries(doc.extras)) {
    entries.push([name, Buffer.from(bytes)]);
  }
  const file = path.join(OUT, `${t.id}.hb`);
  fs.writeFileSync(file, zipStore(entries));
  console.log(`生成模板: ${file} (${entries.length} 项)`);
}
