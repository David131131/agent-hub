import { realpathSync } from 'node:fs';

// Use the same Win32 filesystem lookup as fs.promises.realpath. The JS fallback
// can retain DOS 8.3 aliases (e.g. the short user profile name in %TEMP%).
export const canonicalPath = process.platform === 'win32' ? realpathSync.native : realpathSync;

// Windows treats trailing dots/spaces, alternate data streams and device names specially.
// The caller supplies a relative, slash-delimited project filename, never a drive root.
export function invalidWindowsName(name: string) {
  return name
    .split('/')
    .some((part) =>
      /[<>:"\\|?*\u0000-\u001f]|[ .]$|^(?:con|prn|nul|aux|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part),
    );
}
