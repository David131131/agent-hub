import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual, parseEnv, TextDecoder } from 'node:util';
import { dshKeyFile } from '../../src/core/adapters/dsh.js';

// This file belongs to the user's official DSH installation. Never read a project .env,
// round-trip unrelated settings through a parser, or return any of its contents to the UI.
export function saveDshKey(key: string) {
  if (!/^[A-Za-z0-9._-]{1,1024}$/.test(key)) throw Error('密钥格式无效。');
  if (process.env.DEEPSEEK_API_KEY?.trim()) throw Error('系统已设置 DeepSeek 密钥，请先移除该设置再更换。');
  const file = dshKeyFile();
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const parent = lstatSync(dir);
  if (!parent.isDirectory() || parent.isSymbolicLink()) throw Error('DSH 用户目录不可写。');
  const current = lstatSync(file, {throwIfNoEntry:false});
  const valid = (s: typeof current) => s?.isFile() && !s.isSymbolicLink() && s.nlink === 1
    && s.size <= 1024*1024 && (process.platform === 'win32' || Boolean(s.mode & 0o200));
  let content = '';
  if (current) {
    if (!valid(current)) throw Error('请检查现有 DSH 配置。');
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!valid(st) || st.dev !== current.dev || st.ino !== current.ino) throw Error('DSH 配置已变化。');
      content = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(readFileSync(fd));
    } finally { closeSync(fd); }
  }
  const ending = content.includes('\r\n') ? '\r\n' : '\n';
  const line = 'DEEPSEEK_API_KEY=' + key;
  const pattern = /^[ \t]*(?:export[ \t]+)?DEEPSEEK_API_KEY[ \t]*=[^\r\n]*/gm;
  const matches = content.match(pattern);
  if (content.includes('\0') || (matches && (matches.length > 1 ||
      !/=[ \t]*(?:"[^"]*"|'[^']*'|[A-Za-z0-9._-]*)[ \t]*(?:#.*)?$/.test(matches[0]))))
    throw Error('DSH 配置过于复杂，请先核对现有密钥设置。');
  const next = matches ? content.replace(pattern,line) :
    content + (content && !content.endsWith('\n') ? ending : '') + line + ending;
  // A line that looks like a key can also be part of an unrelated multiline value.
  // Keep the original formatting, but require that only the intended setting changes.
  const original = parseEnv(content);
  if (Buffer.byteLength(next) > 1024 * 1024 ||
      (!matches && Object.hasOwn(original, 'DEEPSEEK_API_KEY')) ||
      !isDeepStrictEqual(parseEnv(next), { ...original, DEEPSEEK_API_KEY: key }))
    throw Error('DSH 配置过于复杂，请先核对现有密钥设置。');
  if (!current) {
    writeFileSync(file,next,{mode:0o600,flag:'wx',flush:true});
    return;
  }
  const tmp = file + '.' + randomUUID() + '.tmp';
  const fd = openSync(tmp,'wx',0o600);
  try {
    try { writeFileSync(fd,next,{flush:true}); }
    finally { closeSync(fd); }
    const before = lstatSync(file);
    if (!valid(before) || before.dev !== current.dev || before.ino !== current.ino ||
        before.ctimeMs !== current.ctimeMs || before.size !== current.size) throw Error('DSH 配置已变化。');
    renameSync(tmp, file);
  } finally { rmSync(tmp,{force:true}); }
}
