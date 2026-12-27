import { tr } from '../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { Box, Download, FileAudio, FileText, FileVideo, ImageIcon, Paperclip, Plus, X } from 'lucide-react';
import { ModelPreview } from './ModelPreview';
import { getHubClient } from '../services';
import {
  INPUT_ACCEPT,
  MODES,
  mediaAgent,
  inputKind,
  provider,
  selectableAgent,
  type Asset,
  type MediaMode,
} from '../../../src/core/mediaTypes';
import { chatRecipients } from '../../../src/core/references/capabilities';
import { agentMeta } from '../shared/routing';
import type { AgentId } from '../shared/types';

export interface MediaDraft {
  files: File[];
  mode: MediaMode;
  shareReferences?: boolean;
  agent: AgentId;
}
export const blankMedia: MediaDraft = { files: [], mode: 'chat', agent: 'codex' };
export function fileSize(n: number) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}
const icons = { image: ImageIcon, text: FileText, audio: FileAudio, video: FileVideo, document: FileText, model: Box };

function Thumbnail({file}:{file:File}) {
  const [url,setUrl] = useState('');
  useEffect(()=>{
    if (inputKind(file.name) !== 'image' || file.size > 8 * 1024 * 1024) return;
    const url = URL.createObjectURL(file);
    setUrl(url);
    return () => URL.revokeObjectURL(url);
  },[file]);
  return url ? <img className="size-6 rounded object-cover shrink-0" alt="" src={url}/> : null;
}

export function MediaControls({
  lead,
  draft,
  localOnly,
  setDraft,
  disabled,
  enabledAgents,
  add,
  token,
  setToken,
  error,
}: {
  lead?: AgentId;
  localOnly?: boolean;
  draft: MediaDraft;
  setDraft: (m: MediaDraft) => void;
  disabled: boolean;
  enabledAgents: AgentId[];
  add: (files: File[]) => void;
  token: string;
  setToken: (s: string) => void;
  error: string;
}) {
  const file = useRef<HTMLInputElement>(null);
  const { mode, files, agent } = draft;
  const vendor = provider(mode);
  const readers = lead && mode === 'chat'
    ? chatRecipients(lead, enabledAgents, files).slice(1).map(id => agentMeta(id).name) : [];
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const change = (next: MediaMode) => {
    setToken('');
    setDraft({ ...draft, mode: next });
    if (!selectableAgent(next)) {
      setOpen(false);
      trigger.current?.focus();
    }
  };
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!panel.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <>
      <input
        type="file"
        multiple
        hidden
        accept={INPUT_ACCEPT}
        ref={file}
        onChange={(e) => {
          add(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      {(mode !== 'chat' || !!files.length || !!error) && (
        <div className="basis-full min-w-0 space-y-1.5 px-1 pb-1 text-xs text-ink-secondary">
          {mode !== 'chat' && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={disabled}
                aria-label={tr("退出创作模式")}
                className="flex gap-2 items-center py-1 px-2 bg-hover rounded-lg cursor-pointer hover:bg-active"
                onClick={() => change('chat')}
              >
                {tr(MODES[mode].label)}
                {selectableAgent(mode) && ' · ' + agentMeta(agent).shortName}
                <X size={13} />
              </button>
              {vendor && (
                <input
                  aria-label={vendor + ' API Key'}
                  type="password"
                  autoComplete="off"
                  disabled={disabled}
                  placeholder={vendor + tr(" API Key · 仅本次，已设环境变量可留空")}
                  className="flex-1 min-w-[180px] rounded-lg px-2 h-7 border border-line text-[11px] text-ink"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
              )}
            </div>
          )}
          {mode === 'chat' && !!files.length && !localOnly && (
            <p className="px-1 text-[11px] text-ink-muted" title={tr(MODES.chat.help)}>
              {readers.length
                ? tr("由 {0} 解析对应原件，读取结果交给 {1}。", readers.join(' / '), lead ? agentMeta(lead).name : 'Lead')
                : tr("本轮发给 {0}", lead ? agentMeta(lead).name : 'Lead')}
            </p>
          )}
          {mode !== 'chat' && (
            <p className={`px-1 text-[11px] ${vendor ? 'text-warn' : 'text-ink-muted'}`}>
              {tr(MODES[mode].help)}{' '}
              {vendor
                ? tr("独立计费，发送前需确认。")
                : tr("消耗所选 CLI 额度。")}
            </p>
          )}
          {!!files.length && (
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
              {files.map((f, i) => (
                <button
                  type="button"
                  title={tr("移除 ") + f.name}
                  key={i + '-' + f.name + '-' + f.size + '-' + f.lastModified}
                  disabled={disabled}
                  className="flex gap-1.5 items-center rounded-lg bg-hover hover:bg-active cursor-pointer px-2 py-1 text-xs"
                  onClick={() => setDraft({ ...draft, files: files.filter((_, j) => j !== i) })}
                >
                  <Thumbnail file={f}/>
                  <span className="max-w-[150px] truncate">{f.name}</span>
                  <span className="text-[10px] text-ink-muted">{fileSize(f.size)}</span>
                  <X className="w-3 h-3" />
                </button>
              ))}
            </div>
          )}
          {mode === 'chat' && !!files.length && !localOnly && (
            <label className="flex items-start gap-1.5 px-1 text-[11px] cursor-pointer">
              <input type="checkbox" disabled={disabled} className="mt-0.5 accent-current"
                checked={draft.shareReferences !== false}
                onChange={e => setDraft({ ...draft, shareReferences: e.target.checked })} />
              {tr("允许将兼容原件转交生图和开发成员，发送前确认")}
            </label>
          )}
          {error && (
            <div role="alert" className="text-err px-1">
              {error}
            </div>
          )}
        </div>
      )}
      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        aria-label={tr("添加附件或创作")}
        title={tr("添加附件或创作")}
        aria-expanded={open}
        aria-controls={open ? 'compose-options' : undefined}
        className={
          'size-8 grid place-items-center shrink-0 rounded-full text-ink-secondary cursor-pointer hover:bg-active transition-colors ' +
          (open ? 'bg-active' : 'bg-hover')
        }
        onClick={() => setOpen(!open)}
      >
        <Plus size={18} />
      </button>
      {open && (
        <div
          ref={panel}
          id="compose-options"
          role="group"
          aria-label={tr("附件与创作")}
          className="absolute left-0 bottom-full mb-2 z-30 p-2 w-[268px] max-h-[47vh] overflow-auto rounded-2xl bg-surface shadow-xl border border-line text-[13px] text-ink-secondary space-y-1"
        >
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setOpen(false);
              file.current?.click();
            }}
            title={tr("添加文件、拖放或粘贴图片。最多 5 个文件，单个 20 MB，总计 32 MB")}
            className="flex gap-1.5 items-center rounded-lg w-full px-2.5 h-9 hover:bg-hover cursor-pointer disabled:opacity-50"
          >
            <Paperclip className="h-3.5 w-3.5" />
            {tr("添加附件")}
          </button>
          <div className="px-2.5 pb-2 text-[11px] text-ink-muted">{tr("也可拖入文件或粘贴图片")}</div>
          {localOnly ? <p className="px-2 text-[11px] text-ink-muted">{tr("仅本地模式支持文字对话和文本附件。")}</p> : <>
          <label className="px-2 pb-1 block text-[11px] text-ink-muted">{tr("对话与创作")}</label>
          <select
            aria-label={tr("对话或媒体创作")}
            disabled={disabled}
            value={mode}
            className="rounded-lg w-full bg-hover hover:bg-active cursor-pointer h-8 px-2 text-ink outline-none focus:ring-1 ring-line-strong"
            onChange={(e) => change(e.target.value as MediaMode)}
          >
            <option value="chat">{tr("对话")}</option>
            {([tr("CLI 与本地创作"), tr("独立计费 API")] as const).map((name, i) => (
              <optgroup label={name} key={name}>
                {(Object.keys(MODES) as MediaMode[])
                  .filter(
                    (m) =>
                      m !== 'chat' &&
                      !!provider(m) === !!i &&
                      (selectableAgent(m) || !!provider(m) || !!mediaAgent(m, draft.agent, enabledAgents)),
                  )
                  .map((m) => (
                    <option key={m} value={m}>
                      {tr(MODES[m].label)}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select></>}
          {selectableAgent(mode) && (
            <label className="block text-[11px] text-ink-muted px-0 pt-1">
              <span className="block px-2 mb-1">{tr("创作 Agent")}</span>
              <select
                className="rounded-lg w-full text-ink text-[13px] bg-hover cursor-pointer h-8 px-2"
                aria-label={tr("创作 Agent")}
                value={agent}
                disabled={disabled}
                onChange={(e) => setDraft({ ...draft, agent: e.target.value as AgentId })}
              >
                {enabledAgents.map((id) => (
                  <option key={id} value={id}>
                    {agentMeta(id).shortName}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
    </>
  );
}

export async function readAssetFile(dir:string, cid:string, asset:Asset) {
  const bytes = await getHubClient().readAsset!(dir, cid, asset.id);
  const ext = asset.id.split('.').at(-1)!;
  const type =
    (
      {
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        m4a: 'audio/mp4',
        mp3: 'audio/mpeg',
        mov: 'video/quicktime',
      } as Record<string, string>
    )[ext] ?? asset.kind + '/' + ext;
  return new File([new Uint8Array(bytes)], asset.name, { type });
}

export function AssetCard({
  asset,
  dir,
  cid,
  again,
  enlarge,
}: {
  asset: Asset;
  dir: string;
  cid: string;
  again?: (f: File) => void;
  enlarge?: (id: string) => void;
}) {
  const Icon = icons[asset.kind] ?? FileText;
  const model = asset.kind === 'model' && !!asset.source;
  const canPreview = model || ['image', 'audio', 'video'].includes(asset.kind);
  const [open, setOpen] = useState(canPreview && !!asset.source && asset.size <= 8 * 1024 * 1024);
  const [url, setUrl] = useState('');
  const [obj, setObj] = useState('');
  const [error, setError] = useState('');
  const client = getHubClient();
  const read = () => readAssetFile(dir, cid, asset);
  const failed = () => setError(tr("无法读取或预览文件，请检查本地记录。"));
  useEffect(() => {
    if (!open) return;
    let off = false,
      local = '';
    read()
      .then(async (f) => {
        if (model) {
          const text = await f.text();
          if (!off) setObj(text);
        } else if (!off) {
          local = URL.createObjectURL(f);
          setUrl(local);
        }
      })
      .catch(() => {
        if (!off) failed();
      });
    return () => {
      off = true;
      if (local) URL.revokeObjectURL(local);
    };
  }, [open, asset.id, cid, dir]);
  return (
    <div className="mt-2 rounded-xl bg-surface border border-line text-ink px-3 py-2 text-xs font-normal whitespace-normal">
      <div className="flex items-center gap-2">
        <Icon className="w-4 h-4 text-ink-muted shrink-0" />
        <div className="min-w-0 mr-auto">
          <div title={asset.name} className="truncate font-medium max-w-[300px]">
            {asset.name}
          </div>
          <div className="text-ink-muted text-[11px]">
            {asset.source && asset.source + ' · '}
            {fileSize(asset.size)}
          </div>
        </div>
        {enlarge && canPreview && (
          <button className="cursor-pointer hover:underline shrink-0" onClick={() => enlarge(asset.id)}>
            {asset.kind === 'image' ? tr("大图预览") : tr("大窗预览")}
          </button>
        )}
        {canPreview && (
          <button
            className="cursor-pointer hover:underline shrink-0"
            onClick={() => {
              setUrl('');
              setOpen(!open);
            }}
          >
            {open ? tr("收起") : tr("预览")}
          </button>
        )}
        {again && asset.kind !== 'model' && (
          <button
            className="cursor-pointer hover:underline flex items-center gap-1 shrink-0"
            onClick={() => read().then(again).catch(failed)}
          >
            <Plus className="w-3.5 h-3.5" />
            {tr("再用")}
          </button>
        )}
        <button
          className="cursor-pointer hover:underline shrink-0 flex items-center gap-1"
          onClick={() => client.saveAsset!(dir, cid, asset.id).catch(failed)}
        >
          <Download className="w-3.5 h-3.5" />
          {tr("另存为")}
        </button>
      </div>
      {open && model && obj && <ModelPreview text={obj} />}
      {open &&
        url &&
        (asset.kind === 'image' ? (
          <button
            type="button"
            className={enlarge ? 'block cursor-zoom-in' : 'block'}
            disabled={!enlarge}
            aria-label={tr("放大 ") + asset.name}
            onClick={() => enlarge?.(asset.id)}
          >
            <img src={url} alt={asset.name} className="mt-2 max-h-72 object-contain rounded-lg" onError={failed} />
          </button>
        ) : asset.kind === 'audio' ? (
          <audio src={url} controls preload="metadata" className="w-full mt-2" onError={failed} />
        ) : (
          <video src={url} controls preload="metadata" className="mt-2 w-full max-h-80 rounded-lg" onError={failed} />
        ))}
      {error && <div className="text-err mt-1">{error}</div>}
    </div>
  );
}
