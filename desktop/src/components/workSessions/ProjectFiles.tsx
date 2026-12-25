import { Fragment } from 'react';
import { highlight } from '../deliverables/SourceReader';
import { tr } from '../../i18n/index.js';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, FileCode2, FolderTree, Search } from 'lucide-react';
import type { Artifact, ArtifactClient } from '../../shared/artifacts';
import { previewType } from '../../shared/previews';
import { InlineContext } from '../deliverables/InlineResults';
import { failureMessage, toRef } from '../deliverables/model';
import { Panel } from '../deliverables/Panel';
import { Button } from '../ui/Button';
import { maxPrompt } from './model';

type Branch = { name: string; folders: Map<string, Branch>; files: Artifact[] };
function tree(entries: Artifact[]) {
  const root: Branch = { name: '', folders: new Map(), files: [] };
  for (const entry of entries) {
    let dir = root;
    for (const name of entry.name.split('/').slice(0, -1)) {
      if (!dir.folders.has(name)) dir.folders.set(name, { name, folders: new Map(), files: [] });
      dir = dir.folders.get(name)!;
    }
    dir.files.push(entry);
  }
  return root;
}
function BranchView({
  node,
  selected,
  choose,
}: {
  node: Branch;
  selected?: Artifact;
  choose: (file: Artifact) => void;
}) {
  return (
    <>
      {[...node.folders.values()].map((folder) => (
        <details key={folder.name}>
          <summary className="py-1.5 flex gap-1 items-center hover:bg-hover cursor-pointer [&::-webkit-details-marker]:hidden in-open:text-ink">
            <ChevronRight className="shrink-0" size={13} />
            <span className="truncate">{folder.name}</span>
          </summary>
          <div className="pl-2.5 border-l border-line ml-1">
            <BranchView node={folder} selected={selected} choose={choose} />
          </div>
        </details>
      ))}
      {node.files.map((file) => (
        <FileRow key={file.id} file={file} selected={selected} choose={choose} />
      ))}
    </>
  );
}
function FileRow({
  file,
  selected,
  choose,
  full,
}: {
  file: Artifact;
  selected?: Artifact;
  choose: (file: Artifact) => void;
  full?: boolean;
}) {
  return (
    <button
      title={file.name}
      data-project-file={file.name}
      aria-pressed={selected === file}
      onClick={() => choose(file)}
      className="flex items-center gap-1 w-full py-1.5 px-1 hover:bg-hover aria-pressed:bg-active rounded-md cursor-pointer text-left"
    >
      <FileCode2 size={13} className="shrink-0" />
      <span className="truncate">{full ? file.name : file.name.split('/').pop()}</span>
    </button>
  );
}
function Source({
  file,
  client,
  add,
  disabled,
}: {
  file: Artifact;
  client: ArtifactClient;
  add: (text: string) => void;
  disabled: boolean;
}) {
  const block = useRef<HTMLPreElement>(null);
  const [body, load] = useState<string>();
  const [warning, warn] = useState('');
  const [quote, setQuote] = useState('');
  const [error, fail] = useState('');
  useEffect(() => {
    let active = true;
    void client.getArtifact!(toRef(file)).then(
      (data) => {
        if (!active) return;
        if (!data.type.startsWith('text/')) return warn(tr("该文件暂不支持源码阅读。"));
        const text = data.body.slice(0, 160000);
        if (data.truncated || text.length !== data.body.length) warn(tr("仅展示文件开头部分。"));
        load(text);
      },
      (e) => {
        if (active) warn(failureMessage(e));
      },
    );
    return () => {
      active = false;
    };
  }, [file, client]);
  const code = useMemo(() => {
    if (!body || body.length > 80000 || body.split('\n',2501).length>2500) return body;
    return body.split('\n').map((line,index)=>
      <Fragment key={index}>{index>0 && '\n'}{highlight(line)}</Fragment>);
  },[body]);
  function select() {
    const sel = window.getSelection();
    if (!sel || !block.current?.contains(sel.anchorNode) || !block.current?.contains(sel.focusNode)) {setQuote('');return;}
    const text = sel.toString();
    setQuote(text.length <= 4000 && text.trim() && body?.includes(text) ? text : '');
    fail(text.length > 4000 ? tr("请将选段缩短到 4000 字以内。") : '');
  }
  return (
    <div className="flex-1 min-h-0 min-w-0 flex flex-col gap-2">
      <div className="truncate font-mono text-xs" title={file.name}>
        {file.name}
      </div>
      {warning && (
        <p role="status" className="text-xs text-warn">
          {warning}
        </p>
      )}
      <pre
        ref={block}
        tabIndex={0}
        onMouseUp={select}
        onKeyUp={select}
        className="min-h-0 flex-1 overflow-auto bg-canvas rounded-xl p-4 text-xs font-mono leading-5 select-text"
      >
        {code ?? (warning ? '' : tr("正在读取…"))}
      </pre>
      <footer className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
        <span className="flex-1">
          {error || (quote ? tr("已选择 ") + quote.length + tr(" 字") : tr("选中源码后可引用到当前草稿"))}
        </span>
        <Button
          size="sm"
          disabled={disabled || !quote}
          onClick={() => {
            try {
              add([tr("参考当前项目文件 ") + JSON.stringify(file.name) + tr("（仅引用所选内容）"), quote].join('\n'));
            } catch (e) {
              fail(failureMessage(e));
            }
          }}
        >
          {tr("引用到草稿")}
        </Button>
      </footer>
    </div>
  );
}

export function Browser({
  inline=false,
  client,
  dir,
  close,
  add,
  disabled,
  member,
}: {
  client: ArtifactClient;
  dir: string;
  close: () => void;
  add: (text: string) => void;
  disabled: boolean;
  member: string;
  inline?: boolean;
}) {
  const [files, load] = useState<Artifact[]>();
  const [error, fail] = useState('');
  const [selected, choose] = useState<Artifact>();
  const [query, search] = useState('');
  useEffect(() => {
    let active = true;
    void client.listArtifacts!({ dir }).then(
      (data) => {
        if (!active) return;
        load(
          data.items
            .filter(
              (file) =>
                file.dir === dir &&
                file.source === 'current' &&
                !file.runId &&
                file.availability === 'available' &&
                file.revision &&
                previewType(file.name).startsWith('text/'),
            )
            .sort((a, b) => a.name.localeCompare(b.name)),
        );
        if (data.limited) fail(tr("已达到扫描上限，只列出部分文件。"));
      },
      (e) => {
        if (active) fail(failureMessage(e));
      },
    );
    return () => {
      active = false;
    };
  }, [client, dir]);
  const root = useMemo(() => tree(files ?? []), [files]);
  const needle = query.trim().toLowerCase();

  const body = (<>
      <div className="text-xs text-ink-muted">
        {inline ? tr("当前项目 · 只读。仅将选段放入草稿，发送前请核对敏感信息。") : tr("只读查看当前项目。副本的改动请点「看结果」。引用只添加到草稿，发送前请检查敏感内容。")}
      </div>
      <div className="flex gap-4 flex-1 min-h-0">
        <aside className={inline ? (selected ? 'hidden' : 'flex flex-col w-full min-h-0 gap-2') : 'flex flex-col w-[27%] min-w-48 gap-2'}>
          <label className="flex gap-1.5 items-center rounded-lg bg-hover px-2 py-2">
            <Search size={14} />
            <input
              autoFocus
              type="search"
              placeholder={tr("搜索文件名或路径")}
              aria-label={tr("搜索项目源码")}
              value={query}
              onChange={(e) => search(e.target.value)}
              className="min-w-0 w-full outline-none text-xs"
            />
          </label>
          <div className="min-h-0 overflow-auto text-xs text-ink-secondary">
            {error && (
              <p role="alert" className="text-warn">
                {error}
              </p>
            )}
            {!files && !error && tr("正在读取目录…")}
            {files &&
              (needle ? (
                files
                  .filter((f) => f.name.toLowerCase().includes(needle))
                  .map((f) => <FileRow full key={f.id} file={f} selected={selected} choose={choose} />)
              ) : (
                <BranchView node={root} selected={selected} choose={choose} />
              ))}
            {files && !files.some((f) => f.name.toLowerCase().includes(needle)) && (
              <p className="p-2">{tr("没有匹配的文本文件")}</p>
            )}
          </div>
        </aside>
        {selected ? (
          <div className="flex flex-1 flex-col gap-2 min-w-0 min-h-0">
            {inline && <Button className="self-start" variant="ghost" size="sm" onClick={()=>choose(undefined)}>
              <ChevronRight size={12} className="rotate-180"/>{tr("返回文件列表")}
            </Button>}
            <Source key={selected.id} file={selected} client={client} add={add} disabled={disabled} />
          </div>
        ) : inline ? null : (
          <div className="grid flex-1 place-content-center text-ink-muted rounded-xl bg-canvas">{tr("选择文件阅读源码")}</div>
        )}
      </div>
    </>);
  return inline ? body : <Panel wide title={tr("项目文件 · ") + member} close={close}>{body}</Panel>;
}

export function ProjectFiles({
  member,
  disabled,
  draft,
  update,
}: {
  member: string;
  disabled: boolean;
  draft: string;
  update: (text: string) => void;
}) {
  const [opened, show] = useState(false);
  const env = useContext(InlineContext);
  if (!env?.client.listArtifacts || !env.client.getArtifact) return null;
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        aria-label={tr("项目文件")}
        title={tr("查看项目文件，引用源码")}
        className="shrink-0"
        onClick={() => show(true)}
      >
        <FolderTree size={14} />
        {tr("文件")}
      </Button>
      {opened && (
        <Browser
          member={member}
          client={env.client}
          dir={env.dir}
          disabled={disabled}
          close={() => show(false)}
          add={(quote) => {
            const next = [draft, quote].filter(Boolean).join('\n\n');
            if (next.length > maxPrompt) throw Error(tr("草稿过长，请缩短选段后再试。"));
            update(next);
            show(false);
          }}
        />
      )}
    </>
  );
}
