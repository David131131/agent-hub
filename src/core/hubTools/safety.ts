import { stripVTControlCharacters } from 'node:util';
import { invalidWindowsName } from '../windowsPaths.js';

export class ToolError extends Error {}
export const conflict = () => new ToolError('文件或项目已变化，未覆盖原内容。请重新读取后再试。');
export const blocked = () => new ToolError('只能访问项目内的普通文件和目录，不允许链接、隐藏路径、依赖或凭据。');
export const maxOutput = 8000;
const skipped =
  /^(?:node_modules|vendor|__pycache__|dist|coverage|venv|target|CVS|__MACOSX|ssh|keychains?|credentials?|secrets?|passwords?|private[-_]?keys?)$/i;
const privateName =
  /^(?:(?:id_(?:rsa|dsa|ecdsa|ed25519)|authorized_keys|known_hosts|passwd|shadow|credentials?|secrets?|tokens?|api[-_]?keys?|access[-_]?keys?|private[-_]?keys?|service[-_]?accounts?|client[-_]?secrets?|google-services|keyfile|keystore|kubeconfig|netrc|npmrc|pypirc|env)(?:[._-]|$)|(?:auth|config\.local|accounts?|sessions?|cookies?)\.(?:json|ya?ml|ini|txt|toml|xml)$)|(?:[._-](?:credentials?|secrets?|private[-_]?key|tokens?|api[-_]?keys?)(?:[._-]|$))|\.(?:env|pem|key|pfx|p12|der|crt|cer|jks|kdbx?|keystore|gpg|asc|db|sqlite3?|tfstate|ovpn|ppk)(?:[.-]|$)/i;
export function safePart(part: string) {
  const n = part.normalize('NFKC');
  return (
    !!n &&
    !n.startsWith('.') &&
    n.length <= 255 &&
    !/[\/\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufffd]/.test(n) &&
    !invalidWindowsName(n) &&
    !skipped.test(n) &&
    !privateName.test(n) &&
    !sensitive(n)
  );
}
export function relativeName(raw: string, allowRoot = false) {
  if (allowRoot && (raw === '.' || raw === './')) return '.';
  const trimmed = allowRoot && raw.endsWith('/') ? raw.slice(0, -1) : raw;
  const name = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
  const parts = name.split('/');
  if (name.length > 768 || parts.length > 40 || parts.some((p) => !safePart(p))) throw blocked();
  return name;
}
const privateLine =
  /(?:\b(?:bearer|basic)\s+\S+|(?:api[-_ ]?key|auth(?:orization)?|password|passwd|passphrase|token|credential|private[-_ ]?key|secret|cookie|session[-_ ]?id|密钥|私钥|密码|令牌|验证码|口令)["']?\s*(?:[:=：]|是|为)|\b(?:sk-|gh[pousr]_|github_pat_|AIza|xox[baprs]-|AKIA|ASIA)[a-z\d_.-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|\b[a-z][\w+.-]{0,20}:\/\/[^\s/]+@|[?&](?:token|key|secret|sig(?:nature)?|password)=|AGENT_HUB_REQUEST)/i;
export const hidden = '[已隐藏敏感内容]';
export function clean(text: string) {
  return stripVTControlCharacters(text).replace(
    /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,
    '',
  );
}
export function sensitive(line: string) {
  return privateLine.test(clean(line).normalize('NFKC'));
}
export function masked(text: string) {
  const value = clean(text.replace(/\r\n?/g, '\n'));
  // Classify before slicing or searching so a later page cannot reveal a key body.
  if (
    /-----\s*(?:BEGIN|END) [^-]*PRIVATE KEY|(?:api[-_ ]?key|password|authorization|secret|token|credential)["']?\s*[:=][ \t]*(?:[|>][\t ]*)?\n/i.test(
      value,
    )
  )
    return hidden;
  return value
    .split('\n')
    .map((line) => (line && sensitive(line) ? hidden : line))
    .join('\n');
}
export function bounded(text: string, limit = maxOutput) {
  const marker = '\n…（输出已截断）';
  return text.length <= limit ? text : text.slice(0, limit - marker.length) + marker;
}
