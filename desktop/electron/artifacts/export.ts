import { open, unlink, type FileHandle } from 'node:fs/promises';
import { basename } from 'node:path';
import { crc32 } from 'node:zlib';
import type { ArtifactCollection, ArtifactQuery, ArtifactSource } from '../../src/shared/artifacts.js';
import { allowed, changed, fileLimit, maxItems, projectLimit } from './common.js';

export interface Output {
  name: string;
  source: ArtifactSource;
  size: number;
  load: () => Promise<Uint8Array>;
}

const labels: Record<ArtifactSource, string> = {
  current: '当前项目', before: '执行前', candidate: '候选版本', snapshot: '历史版本', generated: '生成媒体',
};

function report(query: ArtifactQuery, data: ArtifactCollection, files: Output[]) {
  const escape = (s: string) => s.replace(/[\r\n]/g, ' ').replace(/[\\`|*_[\]<>!~]/g, '\\$&');
  const outcome = { completed: '完成', partial: '部分完成', failed: '失败', cancelled: '取消', interrupted: '中断',
    pending: '待审阅', discarded: '已丢弃', reverted: '已回滚' };
  const status = { passed: '通过', failed: '失败', unverified: '未完整验证', cancelled: '已取消' };
  const d = data.delivery;
  // A report describes the recorded delivery even when no file is selected,
  // including entries that are no longer available for download.
  const rows = files.length ? files : data.items;
  return Buffer.from([
    '# ' + escape(basename(query.dir)) + ' · 成果报告',
    '',
    ...(query.runId ? ['- 运行编号 ' + query.runId] : []),
    ...(d ? ['- 交付状态 ' + outcome[d.outcome], '- 验收 ' + status[d.verification.status]] : []),
    ...(data.agents?.length ? ['- 成员 ' + data.agents.map(escape).join('、')] : []),
    ...(query.runId ? ['- 运行用时 ' + (data.durationMs === undefined ? '未记录' : (data.durationMs / 1000).toFixed(1) + ' 秒')] : []),
    ...(query.runId ? ['- 已报告 Token ' + (data.tokens ?? '未报告')] : []),
    '', files.length ? '## 已选成果' : '## 交付文件', '', '| 文件 | 版本 | 字节 |', '| --- | --- | ---: |',
    ...rows.map((f) => '| ' + escape(f.name) + ' | ' + labels[f.source] + ' | ' + (f.size ?? '未记录') + ' |'),
    '', ...data.warnings.map((s) => '> ' + escape(s)), '',
  ].join('\n'));
}

// Store entries without compression. Size limits keep all offsets within ZIP32.
// One file at a time avoids buffering the entire archive in the main process.
async function zip(out: FileHandle, files: Output[]) {
  const key = (name: string) => name.normalize('NFC').toLowerCase();
  const group = new Set(files.map((file) => key(file.name))).size !== files.length;
  const directory: Buffer[] = [];
  const paths = new Set<string>();
  const parents = new Set<string>();
  let offset = 0;
  for (const file of files) {
    const name = group ? file.source + '/' + file.name : file.name;
    const id = key(name);
    if (paths.has(id) || parents.has(id)) throw new Error('导出文件重名，请调整选择。');
    for (let i = id.indexOf('/'); i >= 0; i = id.indexOf('/', i + 1)) {
      if (paths.has(id.slice(0, i))) throw new Error('导出目录与文件重名。');
      parents.add(id.slice(0, i));
    }
    paths.add(id);
    const bytes = await file.load();
    if (bytes.length !== file.size) throw changed();
    const path = Buffer.from(name);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6); // UTF-8
    header.writeUInt16LE(33, 12); // 1980-01-01
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(path.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    directory.push(central, path);
    await out.writeFile(Buffer.concat([header, path]));
    await out.writeFile(bytes);
    offset += header.length + path.length + bytes.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  await out.writeFile(index);
  await out.writeFile(end);
}

export async function writeSelection(
  files: Output[], format: 'file' | 'zip' | 'report', destination: string,
  query: ArtifactQuery, data: ArtifactCollection, verify: () => void,
) {
  if ((!files.length && !(format === 'report' && data.delivery && query.runId)) || files.length > maxItems || (format === 'file' && files.length !== 1))
    throw new Error('请选择要导出的成果，单文件另存为只能选一项。');
  if (files.some((f) => !allowed(f.name) || f.size > fileLimit) ||
      files.reduce((sum, f) => sum + f.size, 0) > projectLimit) throw new Error('文件受限或导出大小超出限制。');
  verify();
  const file = await open(destination, 'wx', 0o600);
  try {
    if (format === 'zip') await zip(file, files);
    else if (format === 'file') await file.writeFile(await files[0].load());
    else if (format === 'report') await file.writeFile(report(query, data, files));
    else throw new Error('不支持该导出格式。');
    verify();
    await file.sync();
    await file.close();
  } catch (e) {
    await file.close().catch(() => {});
    await unlink(destination).catch(() => {});
    throw e;
  }
}
