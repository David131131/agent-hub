import type { WebContents } from 'electron';
import { redact } from '../../runtime/process.js';
import type { BrowserProbe } from '../contract.js';

type Issues = ReturnType<BrowserProbe['issues']>;
const recordings = new WeakMap<WebContents, Issues>();
const muted = new WeakSet<WebContents>();
export function muteIssues(wc: WebContents, value: boolean) {
  if (value) muted.add(wc);
  else muted.delete(wc);
}

export function record(wc: WebContents, kind: Issues[number]['kind'], message: string) {
  const list = recordings.get(wc);
  if (!list || !message || muted.has(wc)) return;
  // Keep a small diagnostic, never request bodies, script sources or URLs.
  const detail = redact(message.slice(0, 2048).split(/[\r\n]/, 1)[0])
    .replace(/(?:[a-z][\w+.-]*:\/\/|(?:[A-Za-z]:)?[\\/])\S+/gi, '[地址]')
    .replace(/\S+@\S+\.\S+|\b(?:\d[ -]?){10,19}\b/g, '[已隐藏]')
    .trim()
    .slice(0, 220);
  if (!detail || list.some((item) => item.kind === kind && item.detail === detail)) return;
  list.push({ kind, detail });
  if (list.length > 40) list.shift();
}

// Register before navigation, without occupying the session's single webRequest hook.
export function watchIssues(wc: WebContents): void {
  if (recordings.has(wc) || wc.isDestroyed()) return;
  recordings.set(wc, []);
  wc.on('console-message', ({ level, message }) => {
    if (level !== 'error') return;
    record(wc, /failed to load resource|net::ERR_|refused to connect/i.test(message) ? 'network' : 'console', message);
  });
  wc.on('did-fail-load', (_event, code) => {
    if (code !== -3) record(wc, 'network', '资源加载失败（' + code + '）');
  });
  wc.once('destroyed', () => recordings.delete(wc));
}

export function readIssues(wc: WebContents): Issues {
  return (recordings.get(wc) ?? []).map((item) => ({ ...item }));
}

export function networkIssue(
  wc: WebContents,
  method: string,
  params: { response?: { status?: number }; canceled?: boolean; errorText?: string },
) {
  if (method === 'Network.responseReceived') {
    const status = params.response?.status;
    if (typeof status === 'number' && status >= 400) record(wc, 'network', 'HTTP ' + status);
  } else if (method === 'Network.loadingFailed' && !params.canceled)
    record(wc, 'network', params.errorText || '网络请求失败');
}
