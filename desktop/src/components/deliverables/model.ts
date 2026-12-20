import type { Artifact, ArtifactRef, ArtifactSource, ArtifactType } from '../../shared/artifacts.js';

export const sources: Record<ArtifactSource, string> = {
  before: '修改前', candidate: '待审阅版本', snapshot: '交付快照', current: '当前项目', generated: '对话生成',
};
export const types: Record<ArtifactType, string> = {
  web: '网页', app: '应用', image: '图片', video: '视频', audio: '音频', document: '文档',
  table: '表格', model: '模型', code: '代码', archive: '压缩包', other: '其他',
};
export const availability = { available: '可查看', missing: '文件未保存或已移除', changed: '文件已变化', limited: '预览受限' };
export const changes = { added: '新增', modified: '修改', deleted: '删除' };
export const orders = { default: '默认顺序', name: '文件名', modified: '最新修改', size: '文件大小' };

export type FileGroup = { key: string; file: Artifact; versions: Artifact[] };

export function toRef(a: ArtifactRef): ArtifactRef {
  return {
    dir: a.dir, source: a.source, name: a.name,
    ...(a.runId ? { runId: a.runId } : {}),
    ...(a.conversationId ? { conversationId: a.conversationId } : {}),
    ...(a.assetId ? { assetId: a.assetId } : {}),
    ...(a.revision ? { revision: a.revision } : {}),
  };
}

const categoryRank = Object.keys(types);
const byName = new Intl.Collator('zh-CN', { numeric: true });
export function groupFiles(items: Artifact[], pending: boolean): FileGroup[] {
  const buckets = new Map<string, Artifact[]>();
  for (const a of items) {
    // Asset names are not unique, even within a conversation.
    const key = a.source === 'generated' ? 'asset:' + (a.assetId || a.id) : 'path:' + a.name;
    const versions = buckets.get(key) ?? [];
    versions.push(a);
    buckets.set(key, versions);
  }
  const priority: ArtifactSource[] = pending
    ? ['candidate', 'snapshot', 'before', 'current', 'generated']
    : ['snapshot', 'candidate', 'current', 'before', 'generated'];
  return [...buckets].map(([key, versions]) => {
    versions.sort((a, b) => priority.indexOf(a.source) - priority.indexOf(b.source));
    return { key, file: versions[0], versions };
  });
}

export function filterFiles(groups: FileGroup[], query: string, type: ArtifactType | '', order: keyof typeof orders) {
  const needle = query.trim().toLowerCase();
  return groups.filter(({ file, versions }) => (!type || file.type === type)
    && (!needle || file.name.toLowerCase().includes(needle) || versions.some(v =>
      [...v.agents ?? [], ...v.taskIds ?? []].some(s => s.toLowerCase().includes(needle)))))
    .sort(({ file: a }, { file: b }) => {
      const name = byName.compare(a.name, b.name);
      if (order === 'name') return name;
      if (order !== 'default') return (b[order] ?? -1) - (a[order] ?? -1) || name;
      return categoryRank.indexOf(a.type) - categoryRank.indexOf(b.type)
        || Number(!/(^|\/)index\.html?$/i.test(a.name)) - Number(!/(^|\/)index\.html?$/i.test(b.name))
        || name;
    });
}

export function failureMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').slice(0, 600) || '操作失败，请稍后重试。';
}
