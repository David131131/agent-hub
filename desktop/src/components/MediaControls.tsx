import { useEffect, useRef, useState } from 'react';
import { Box, Download, FileAudio, FileText, FileVideo, ImageIcon, Paperclip, Plus, X } from 'lucide-react';
import { ModelPreview } from './ModelPreview';
import { getHubClient } from '../services';
import {
  INPUT_ACCEPT,
  MODES,
  provider,
  selectableAgent,
  type Asset,
  type MediaMode,
} from '../../../src/core/mediaTypes';
import type { AgentId } from '../shared/types';

export interface MediaDraft {
  files: File[];
  mode: MediaMode;
  agent: AgentId;
}
export const blankMedia: MediaDraft = { files: [], mode: 'chat', agent: 'codex' };
export function fileSize(n: number) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}
const icons = { image: ImageIcon, text: FileText, audio: FileAudio, video: FileVideo, document: FileText, model: Box };

export function MediaControls({
  draft,
  setDraft,
  disabled,
  enabledAgents,
  add,
  token,
  setToken,
  error,
}: {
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
  return (
    <div className="px-1 pt-0.5 space-y-1.5 text-xs text-ink-secondary">
      <div className="flex items-center gap-1.5 flex-wrap">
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
        <button
          type="button"
          disabled={disabled}
          onClick={() => file.current?.click()}
          title="添加文件、拖放或粘贴图片。最多 5 个文件，单个 20 MB，总计 32 MB"
          className="flex gap-1.5 items-center rounded-lg px-2.5 h-7 hover:bg-active bg-hover cursor-pointer disabled:opacity-50"
        >
          <Paperclip className="h-3.5 w-3.5" />
          附件
        </button>
        <select
          aria-label="对话或媒体创作"
          disabled={disabled}
          value={mode}
          className="rounded-lg bg-hover hover:bg-active cursor-pointer h-7 px-2 text-ink outline-none focus:ring-1 ring-line-strong"
          onChange={(e) => {
            setToken('');
            setDraft({ ...draft, mode: e.target.value as MediaMode });
          }}
        >
          <option value="chat">对话</option>
          {(['CLI 与本地创作', '独立计费 API'] as const).map((name, i) => (
            <optgroup label={name} key={name}>
              {(Object.keys(MODES) as MediaMode[])
                .filter((m) => m !== 'chat' && !!provider(m) === !!i &&
                  (m !== 'codex-image' || enabledAgents.includes('codex')) &&
                  (m !== 'gemini-image' || enabledAgents.includes('gemini')))
                .map((m) => (
                  <option key={m} value={m}>
                    {MODES[m].label}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        {selectableAgent(mode) && (
          <select
            className="rounded-lg bg-hover cursor-pointer h-7 px-2"
            aria-label="创作 Agent"
            value={agent}
            disabled={disabled}
            onChange={(e) => setDraft({ ...draft, agent: e.target.value as AgentId })}
          >
            {enabledAgents.map(id=><option key={id} value={id}>{id==='claude'?'Claude Code':id==='gemini'?'Gemini':'Codex'}</option>)}
          </select>
        )}
        {mode === 'chat' && !files.length && (
          <span className="text-[11px] ml-1 text-ink-muted">可粘贴图片或拖入文件、音视频</span>
        )}
        {vendor && (
          <input
            aria-label={vendor + ' API Key'}
            type="password"
            autoComplete="off"
            disabled={disabled}
            placeholder={vendor + ' API Key · 仅本次，已设环境变量可留空'}
            className="flex-1 min-w-[180px] rounded-lg px-2 h-7 border border-line text-[11px] text-ink"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        )}
      </div>
      {(mode !== 'chat' || !!files.length) && (
        <p className={`px-1 text-[11px] ${vendor ? 'text-warn' : 'text-ink-muted'}`}>
          {MODES[mode].help}{' '}
          {vendor ? '独立计费，发送前需确认。' : mode === 'chat' ? '附件将发给相应模型处理。' : '消耗所选 CLI 额度。'}
        </p>
      )}
      {!!files.length && (
        <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
          {files.map((f, i) => (
            <button
              type="button"
              title={'移除 ' + f.name}
              key={i}
              disabled={disabled}
              className="flex gap-1.5 items-center rounded-lg bg-hover hover:bg-active cursor-pointer px-2 py-1 text-xs"
              onClick={() => setDraft({ ...draft, files: files.filter((_, j) => j !== i) })}
            >
              <span className="max-w-[150px] truncate">{f.name}</span>
              <span className="text-[10px] text-ink-muted">{fileSize(f.size)}</span>
              <X className="w-3 h-3" />
            </button>
          ))}
        </div>
      )}
      {error && (
        <div role="alert" className="text-err px-1">
          {error}
        </div>
      )}
    </div>
  );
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
  enlarge?:(id:string)=>void;
}) {
  const Icon = icons[asset.kind] ?? FileText;
  const model = asset.kind === 'model' && !!asset.source;
  const canPreview = model || ['image', 'audio', 'video'].includes(asset.kind);
  const [open, setOpen] = useState(canPreview && !!asset.source && asset.size <= 8 * 1024 * 1024);
  const [url, setUrl] = useState('');
  const [obj, setObj] = useState('');
  const [error, setError] = useState('');
  const client = getHubClient();
  const read = async () => {
    const bytes = await client.readAsset!(dir, cid, asset.id);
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
  };
  const failed = () => setError('无法读取或预览文件，请检查本地记录。');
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
        {enlarge && canPreview && <button className="cursor-pointer hover:underline shrink-0" onClick={()=>enlarge(asset.id)}>{asset.kind==='image'?'大图预览':'大窗预览'}</button>}
        {canPreview && (
          <button
            className="cursor-pointer hover:underline shrink-0"
            onClick={() => {
              setUrl('');
              setOpen(!open);
            }}
          >
            {open ? '收起' : '预览'}
          </button>
        )}
        {again && asset.kind !== 'model' && (
          <button
            className="cursor-pointer hover:underline flex items-center gap-1 shrink-0"
            onClick={() => read().then(again).catch(failed)}
          >
            <Plus className="w-3.5 h-3.5" />
            再用
          </button>
        )}
        <button
          className="cursor-pointer hover:underline shrink-0 flex items-center gap-1"
          onClick={() => client.saveAsset!(dir, cid, asset.id).catch(failed)}
        >
          <Download className="w-3.5 h-3.5" />
          另存为
        </button>
      </div>
      {open && model && obj && <ModelPreview text={obj} />}
      {open &&
        url &&
        (asset.kind === 'image' ? (
          <button type="button" className={enlarge?'block cursor-zoom-in':'block'} disabled={!enlarge} aria-label={'放大 '+asset.name} onClick={()=>enlarge?.(asset.id)}>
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
