import { tr } from '../../i18n/index.js';
import type { Artifact, ArtifactRef, ArtifactSource, ArtifactType } from '../../shared/artifacts.js';

export const sources: Record<ArtifactSource, string> = {
  get before() { return tr("修改前"); }, get candidate() { return tr("待审阅版本"); }, get snapshot() { return tr("交付快照"); }, get current() { return tr("当前项目"); }, get generated() { return tr("对话生成"); },
};
export const types: Record<ArtifactType, string> = {
  get web() { return tr("网页"); }, get app() { return tr("应用"); }, get image() { return tr("图片"); }, get video() { return tr("视频"); }, get audio() { return tr("音频"); }, get document() { return tr("文档"); },
  get table() { return tr("表格"); }, get model() { return tr("模型"); }, get code() { return tr("代码"); }, get archive() { return tr("压缩包"); }, get other() { return tr("其他"); },
};
export const availability = { get available() { return tr("可查看"); }, get missing() { return tr("文件未保存或已移除"); }, get changed() { return tr("文件已变化"); }, get limited() { return tr("预览受限"); } };
export const changes = { get added() { return tr("新增"); }, get modified() { return tr("修改"); }, get deleted() { return tr("删除"); } };
export const orders = { get default() { return tr("默认"); }, get name() { return tr("文件名"); }, get modified() { return tr("时间"); }, get size() { return tr("大小"); } };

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
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').slice(0, 600) || tr("操作失败，请稍后重试。");
}
