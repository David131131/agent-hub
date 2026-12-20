// Windows treats trailing dots/spaces, alternate data streams and device names specially.
// The caller supplies a relative, slash-delimited project filename, never a drive root.
export function invalidWindowsName(name: string) {
  return name
    .split('/')
    .some((part) =>
      /[<>:"\\|?*\u0000-\u001f]|[ .]$|^(?:con|prn|nul|aux|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part),
    );
}
