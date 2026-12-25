import { tr } from '../src/i18n/index.js';
import { dialog, shell, type BrowserWindow } from 'electron';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rename, rm, link } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { artifacts } from './artifacts/index.js';
import { getHistoricalRunDetail } from './runs.js';
import { type ProjectSessions } from './sessions.js';
import { projectKey, assertProject } from '../../src/core/projectIdentity.js';
import { hubHome } from '../../src/core/config.js';
import { previewType } from '../src/shared/previews.js';
import { fileSize } from '../src/shared/storage.js';
import type { Artifact, ArtifactExportOptions, ArtifactQuery, ArtifactRef } from '../src/shared/artifacts.js';

const changed = () => new Error('成果或目标目录已更改，请刷新后重试。');
const limit = 72 * 1024 * 1024;

export async function readConversationAsset(sessions: ProjectSessions, dir: string, cid: string, id: string) {
  const { asset, path } = sessions.asset(dir, cid, id);
  const st = await lstat(path);
  const home = await realpath(hubHome());
  if (
    !st.isFile() ||
    st.nlink !== 1 ||
    st.size !== asset.size ||
    st.size > limit ||
    (await realpath(path)) !== join(home, 'workspaces', projectKey(dir) + '.media', cid, id)
  )
    throw changed();
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const current = await handle.stat();
    if (current.dev !== st.dev || current.ino !== st.ino || current.size !== st.size || current.nlink !== 1)
      throw changed();
    const bytes = Buffer.alloc(st.size);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== st.size || sessions.asset(dir, cid, id).path !== path) throw changed();
    return { asset, path, bytes };
  } finally {
    await handle.close();
  }
}

async function existing(path: string) {
  try {
    const st = await lstat(path, { bigint: true });
    if (!st.isFile() || st.nlink !== 1n) throw changed();
    return [st.ino, st.dev, st.ctimeNs].join('-');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

// The chosen destination never comes from the renderer. Use an exclusive create
// for a new file, and replace an existing one only after explicit confirmation.
export async function saveExport(
  dest: string,
  confirmReplace: () => Promise<boolean>,
  write: (stage: string) => Promise<void>,
) {
  const parent = await realpath(dirname(dest)),
    key = projectKey(parent);
  const file = join(parent, basename(dest));
  const before = await existing(file);
  if (before && !(await confirmReplace())) return false;
  const stage = await mkdtemp(join(parent, '.agent-hub-export-'));
  const output = join(stage, 'payload');
  try {
    await write(output);
    assertProject(parent, key);
    if ((await realpath(stage)) !== stage || (await existing(file)) !== before || !(await existing(output)))
      throw changed();
    if (before) await rename(output, file);
    else await link(output, file);
    return true;
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

export class ArtifactActions {
  constructor(
    private sessions: ProjectSessions,
    private window: () => BrowserWindow,
  ) {}
  private session(dir: string) {
    this.sessions.previewRoot(dir);
    const session = this.sessions.states.find((s) => s.path === dir);
    if (!session) throw changed();
    return session;
  }
  async list(query: ArtifactQuery) {
    const { dir, runId, conversationId } = query;
    const session = this.session(dir);
    // In the all-conversations view the caller's current chat may differ from
    // the one the run belongs to. Historical identity comes from the saved run.
    if (runId) await this.sessions.waitForArchive(runId);
    const result = await artifacts.list(runId ? { dir, runId } : query);
    if (runId) {
      const detail = getHistoricalRunDetail(runId, true);
      if (!detail || detail.meta.cwd !== dir) throw changed();
      result.conversationId = detail.meta.conversationId ?? result.conversationId;
    } else if (conversationId) {
      if (session.conversationId !== conversationId) throw changed();
      const media: Artifact[] = [];
      for (const m of session.messages) {
        const a = m.artifact;
        if (!a || !['image', 'model', 'audio', 'video'].includes(a.kind)) continue;
        media.push({
          dir,
          conversationId,
          assetId: a.id,
          id: 'generated/' + a.id,
          name: a.name,
          source: 'generated',
          size: a.size,
          type: a.kind as Artifact['type'],
          mime: previewType(a.name),
          availability: 'available',
        });
      }
      result.items.unshift(...media.reverse());
    }
    this.session(dir);
    return result;
  }
  private async generated(item: ArtifactRef) {
    const { dir, conversationId: cid, assetId: id } = item;
    const state = this.session(dir);
    if (
      !cid ||
      !id ||
      state.conversationId !== cid ||
      !state.messages.some((m) => m.artifact?.id === id && m.artifact.name === item.name)
    )
      throw changed();
    return readConversationAsset(this.sessions, dir, cid, id);
  }
  async attachment(item: ArtifactRef) {
    this.session(item.dir);
    const bytes = item.source === 'generated' ? (await this.generated(item)).bytes : await artifacts.bytes(item);
    if (bytes.length > 20 * 1024 * 1024) throw Error('附件超过 20 MB，请改用文件引用。');
    this.session(item.dir);
    return bytes;
  }
  async read(item: ArtifactRef) {
    this.session(item.dir);
    if (item.source !== 'generated') return artifacts.read(item);
    const { bytes } = await this.generated(item);
    const type = previewType(item.name);
    if (!/^(image|audio|video)\//.test(type) && type !== 'model/obj') throw changed();
    return { type, body: bytes.toString(type === 'model/obj' ? 'utf8' : 'base64') };
  }
  async export(opts: ArtifactExportOptions) {
    const { dir, runId, conversationId, format, items } = opts;
    this.session(dir);
    const key = projectKey(dir);
    if (
      items.some(
        (i) => i.dir !== dir || i.runId !== runId || (i.source === 'generated' && i.conversationId !== conversationId),
      ) ||
      ((format === 'file' || format === 'reveal') && items.length !== 1) ||
      (format === 'zip' && !items.length) ||
      (format === 'report' && !runId)
    )
      throw changed();
    const [first] = items;
    if (format === 'reveal') {
      const path = first.source === 'generated' ? (await this.generated(first)).path : await artifacts.reveal(first);
      shell.showItemInFolder(path);
      return true;
    }
    const query = runId ? { dir, runId } : { dir, conversationId };
    const list = await this.list(query);
    let size = 0;
    for (const it of items) {
      const row = list.items.find(
        (a) => a.name === it.name && a.source === it.source && a.assetId === it.assetId && a.revision === it.revision,
      );
      if (!row || row.availability !== 'available') throw changed();
      size += row.size ?? 0;
    }
    if (size > 500 * 1024 * 1024) throw Error('本次导出超过 500 MB，请分批选择。');
    const win = this.window();
    const title = format === 'report' ? '导出交付报告' : format === 'zip' ? '导出 ZIP' : '另存为';
    if (format === 'zip') {
      const answer = await dialog.showMessageBox(win, {
        type: 'question',
        message: tr("导出 ") + items.length + tr(" 项成果？"),
        detail: [
          tr("原始文件约 ") + fileSize(size) + tr("。请检查文件内容是否包含个人信息。"),
          ...items.slice(0, 15).map((a) => a.name),
          items.length > 15 ? tr("…其余文件见成果中心清单。") : '',
        ].join('\n'),
        buttons: [tr("取消"), tr("选择保存位置")],
        cancelId: 0,
        defaultId: 0,
      });
      if (answer.response !== 1) return false;
    }
    const fileName =
      format === 'file' ? basename(first.name) : 'Agent-Hub-' + (runId ?? '成果') + (format === 'zip' ? '.zip' : '.md');
    const saved = await dialog.showSaveDialog(win, { title, defaultPath: fileName });
    if (saved.canceled || !saved.filePath) return false;
    const dest = resolve(saved.filePath);
    const realParent = await realpath(dirname(dest));
    const home = await realpath(hubHome());
    if (realParent === home || realParent.startsWith(home + (process.platform === 'win32' ? '\\' : '/')))
      throw Error('请选择 Agent Hub 内部数据目录之外的位置。');
    return saveExport(
      dest,
      async () =>
        (
          await dialog.showMessageBox(win, {
            type: 'warning',
            message: tr("替换已有文件？"),
            detail: dest,
            buttons: [tr("取消"), tr("替换")],
            cancelId: 0,
            defaultId: 0,
          })
        ).response === 1,
      async (file) => {
        this.session(dir);
        assertProject(dir, key);
        const extras = [];
        for (const item of items.filter((i) => i.source === 'generated')) {
          const { asset, bytes } = await this.generated(item);
          extras.push({ name: asset.name, bytes });
        }
        await artifacts.exportTo(
          items.filter((i) => i.source !== 'generated'),
          format,
          file,
          query,
          extras,
        );
        assertProject(dir, key);
      },
    );
  }
}
