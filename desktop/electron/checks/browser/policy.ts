import { devResource } from '../../devPreviewConfig.js';
import type { BrowserAction } from '../contract.js';
import type { Device, Scheme } from '../../../src/shared/checks.js';

export function localOrigin(raw: string) {
  try {
    const url = new URL(raw);
    if (url.username || url.password) return;
    // The WHATWG origin string of a custom scheme can be "null". Bind its host explicitly.
    if (url.protocol === 'hub-preview:' && /^[a-z0-9-]+$/i.test(url.host)) return url.protocol + '//' + url.host;
    if (
      url.protocol === 'http:' &&
      url.hostname === '127.0.0.1' &&
      Number(url.port) > 0 &&
      devResource(raw, +url.port, false)
    )
      return url.origin;
  } catch {}
  return undefined;
}

const dimensions = {
  desktop: [1280, 800],
  tablet: [768, 1024],
  phone: [390, 844],
} as const;

export function viewportSize(device: Device, scheme: Scheme) {
  if (!Object.hasOwn(dimensions, device) || !['light', 'dark'].includes(scheme)) throw Error('设备或主题不受支持。');
  const [width, height] = dimensions[device];
  return { width, height };
}

export function screenshotBounds(width: number, height: number) {
  if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 8192) || width * height > 8_000_000)
    throw Error('页面过大，无法安全截图。请缩小窗口或仅截取可见区域。');
}
export const keyCodes = { Tab: 9, Escape: 27, ArrowUp: 38, ArrowDown: 40 } as const;
function validId(id: number) {
  return Number.isSafeInteger(id) && id > 0;
}
export function validateAction(action: BrowserAction) {
  switch (action?.type) {
    case 'press':
      if (typeof action.key === 'string' && Object.hasOwn(keyCodes, action.key)) return;
      break;
    case 'scroll':
      if (Number.isSafeInteger(action.y) && Math.abs(action.y) <= 10000) return;
      break;
    case 'click':
    case 'hover':
      if (validId(action.id)) return;
      break;
    case 'drag':
      if (validId(action.id) && validId(action.to) && action.id !== action.to) return;
      break;
    case 'fill':
      if (
        validId(action.id) &&
        typeof action.value === 'string' &&
        action.value.length <= 256 &&
        !/[\u0000-\u001f\u007f]/.test(action.value)
      )
        return;
      break;
  }
  throw Error('浏览器操作不受支持或参数无效。');
}
