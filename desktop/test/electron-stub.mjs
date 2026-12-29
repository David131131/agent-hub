// 仅模拟原生窗口和 Electron 事件，IPC 处理函数来自真实的构建产物。
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';

export const handlers = new Map();
export const ipcMain = { handle: (key, listener) => handlers.set(key, listener) };
export const protocol = { registerSchemesAsPrivileged() {} };
export const app = Object.assign(new EventEmitter(), {
  whenReady: async () => {},
  isReady: () => true,
  getVersion: () => JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version,
  requestSingleInstanceLock: () => true,
  getPath: () => process.env.HOME,
});
export const powerMonitor = new EventEmitter();
const display = { workArea: { x: 0, y: 0, width: 1280, height: 900 } };
export const screen = Object.assign(new EventEmitter(), {
  getPrimaryDisplay: () => display,
  getAllDisplays: () => [display],
});
export const sender = Object.assign(new EventEmitter(), {
  mainFrame: { isDestroyed: () => false },
  isCrashed: () => false,
  isDestroyed: () => false,
  send() {},
  setWindowOpenHandler() {},
  throttling: true,
  getBackgroundThrottling() {return this.throttling;},
  setBackgroundThrottling(value) {this.throttling=value;},
});
export class BrowserWindow extends EventEmitter {
  webContents = sender;
  loadFile() {}
  isDestroyed() {
    return false;
  }
  isFullScreen() {
    return false;
  }
  isVisible() {
    return true;
  }
  isFocused() {
    return true;
  }
  isMinimized() {
    return false;
  }
  isMaximized() {
    return false;
  }
  getNormalBounds() {
    return display.workArea;
  }
}
export const session = {},
  WebContentsView = {},
  Notification = {},
  nativeImage = {};
export const Menu = {},
  Tray = {},
  shell = {},
  dialog = {},
  safeStorage = {};
