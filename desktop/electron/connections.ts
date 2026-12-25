import { tr } from '../src/i18n/index.js';
import { app, dialog, safeStorage, type BrowserWindow } from 'electron';
import {
  apiChange,
  configureConnectionVault,
  connectionSummary,
  saveApiSelection,
  saveLocalChoice,
} from '../../src/core/connections.js';
import { detectLocalService, listLocalModels, testLocalModel } from '../../src/core/localModels/index.js';
import { agentMeta } from '../../src/core/registry.js';
import type { ApiForm, LocalAction, LocalReply } from '../src/shared/connections.js';

function checkVault() {
  if (
    !app.isReady() ||
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
  )
    throw Error('系统安全存储不可用，未保存密钥。');
}
export function useSystemVault() {
  configureConnectionVault({
    seal(text) {
      checkVault();
      return safeStorage.encryptString(text).toString('base64');
    },
    open(value) {
      checkVault();
      return safeStorage.decryptString(Buffer.from(value, 'base64'));
    },
  });
}
export async function changeApi(win: BrowserWindow, form: ApiForm | null, guard: () => void) {
  guard();
  const change = apiChange.parse(form);
  const value = change && 'key' in change ? change : undefined;
  const label = agentMeta(change?.provider ?? 'compatible').shortName;
  const confirmation = await dialog.showMessageBox(win, {
    type: 'warning',
    message: (value ? tr("保存 ") : tr("移除 ")) + label + tr(" 连接？"),
    detail: value
      ? value.url +
        '\n' +
        value.model +
        tr("\n\n已启用此接口的项目会使用这个服务，包括对话、评审、项目说明和选中的记忆。请确认服务可信，调用可能单独计费。")
      : tr("移除后依赖此服务的成员将不可用。"),
    buttons: [tr("取消"), value ? tr("确认保存") : tr("移除")],
    defaultId: 0,
    cancelId: 0,
  });
  if (confirmation.response !== 1 || win.isDestroyed()) throw Error('已取消。');
  guard();
  saveApiSelection(change);
  return connectionSummary();
}

const requests = new Map<string, AbortController>();
export function cancelConnections() {
  for (const c of requests.values()) c.abort();
  requests.clear();
}
export async function localAction(action: LocalAction, guard: () => void): Promise<LocalReply> {
  const provider = action.provider;
  requests.get(provider)?.abort();
  if (action.type === 'cancel') {
    requests.delete(provider);
    return { models: [], feedback: { ok: false, message: '已取消。' } };
  }
  const service = { provider, port: action.port };
  const control = new AbortController();
  requests.set(provider, control);
  const { signal } = control;
  try {
    if (action.type === 'test') {
      const result = await testLocalModel({ service, modelId: action.model }, { signal, timeoutMs: 60000 });
      return {
        models: [],
        feedback: {
          ok: result.ok,
          message: result.ok
            ? '测试成功' + (result.tokens === undefined ? '' : ' · ' + result.tokens + ' Token')
            : result.error || '模型测试失败',
        },
      };
    }
    const status = await detectLocalService(service, { signal, timeoutMs: 3500 });
    if (status.status !== 'online')
      return { models: [], status, feedback: { ok: false, message: status.message || '请检查本地服务。' } };
    const models = await listLocalModels(service, { signal, timeoutMs: 10000 });
    if (action.type === 'select') {
      signal.throwIfAborted();
      guard();
      if (!models.some((m) => m.id === action.model && m.dispatchAllowed && m.source === 'local'))
        throw Error('请重新选择已确认在本机运行的模型。');
      saveLocalChoice({ ...service, model: action.model });
      return { status, models, feedback: { ok: true, message: '已保存为此服务的默认模型。请在项目团队中启用。' } };
    }
    return { status, models };
  } finally {
    if (requests.get(provider) === control) requests.delete(provider);
  }
}
