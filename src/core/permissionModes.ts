// Shared with the isolated renderer. The worker implementation is main-process only.
export const PERMISSION_MODES = ['ask', 'auto', 'full'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
