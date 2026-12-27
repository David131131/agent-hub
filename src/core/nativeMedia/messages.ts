// Pure strings shared with the renderer. Do not match free-form CLI output.
export const imageReasons = {
  capacity: '服务容量或剩余额度不足。',
  timeout: '等待客户端返回图片超时。',
  denied: '原生图片工具没有获得所需权限。',
  auth: '请核对原生客户端的登录状态。',
  missing: '客户端没有交付可核实的原图。',
  invalid: '图片不完整、来源不明或与本次回执不一致。',
  copied: 'Agent 仅复制了参考图，未生成新图片。',
} as const;

export type ImageIssue = keyof typeof imageReasons;

export function imageFailure(code: ImageIssue) {
  return '未收到可用文件。' + imageReasons[code] + '可以手动导入原图。未自动重试或切换服务。';
}

const failures = new Set((Object.keys(imageReasons) as ImageIssue[]).map(imageFailure));
export const isImageFailure = (message: string) => failures.has(message);
