// The sandboxed renderer only needs display conventions. Native capabilities are checked in main.
export const isWindows = typeof navigator !== 'undefined' && navigator.platform.startsWith('Win');
export const shortcut = isWindows ? 'Ctrl+' : '⌘';
export const fileManager = isWindows ? '文件资源管理器' : 'Finder';
export const trash = isWindows ? '回收站' : '废纸篓';
