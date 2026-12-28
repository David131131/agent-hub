import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CaseSensitive, ChevronRight, FileSearch, ListTree, RefreshCw, WholeWord } from 'lucide-react';
import { tr } from '../../i18n';
import type { ContentMatch, ContentResults, EditorClient } from '../../shared/editor';
import { detail, type Candidate, type FileBook, type Origin } from '../code/book';
import { IconButton, row } from '../editor/Controls';
import { fileSymbols, isDefinition } from './navigation';

export type SearchStart = { mode: 'text' | 'outline' | 'definition'; term?: string; id: number };
export function FindPanel({
  book,
  client,
  candidate,
  jump,
  start,
}: {
  book: FileBook;
  client: EditorClient;
  candidate?: Candidate;
  jump: (at: ContentMatch, origin: Origin) => void;
  start: SearchStart;
}) {
  const tab = book.active;
  const [term, edit] = useState(start.term ?? '');
  const [mode, setMode] = useState(start.mode);
  const [matchCase, changeCase] = useState(mode === 'definition');
  const [whole, changeWord] = useState(mode === 'definition');
  const [result, setResult] = useState<ContentResults>();
  const [error, fail] = useState('');
  const [pending, setPending] = useState(false);
  const [composing, setComposing] = useState(false);
  const [reload, increment] = useState(0);
  const manual = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const [selected, select] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const outline = mode === 'outline';
  const definition = mode === 'definition';
  const source = definition ? tab?.origin.candidate : candidate;
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [mode]);
  useEffect(() => {
    let active = true;
    setPending(false);
    setResult(undefined);
    select(0);
    fail('');
    if (composing) return;
    if (outline) {
      if (tab) {
        const matches = fileSymbols(tab.path, tab.text, term);
        setResult({ matches, files: 1, truncated: matches.length === 300 });
      }
      return;
    }
    if (!term.trim()) return;
    setPending(true);
    const ticket = client.onEditorProgress ? crypto.randomUUID() : undefined;
    let sent = false;
    const off = ticket ? client.onEditorProgress?.((ev) => {
      if (active && sent && ev.ticket === ticket) setResult(ev.content);
    }) : undefined;
    const timer = setTimeout(async () => {
      try {
        const refresh = manual.current;
        manual.current = false;
        sent = true;
        const res = await client.editor!({
          type: 'search',
          source: { ...book.source, candidate: source },
          query: { text: term, matchCase, wholeWord: whole, ...(ticket ? {ticket} : {}), ...(refresh ? {refresh} : {}) },
        });
        if (!active) return;
        if (!res.ok || !('content' in res)) throw Error(tr('无法搜索此版本，请重新核对文件来源。'));
        const data = res.content;
        if (definition) {
          data.matches.sort((a, b) => Number(isDefinition(b)) - Number(isDefinition(a)));
        }
        setResult(data);
      } catch (e) {
        if (active) { setResult(undefined); fail(detail(e)); }
      } finally {
        sent = false;
        if (active) setPending(false);
      }
    }, 90);
    return () => {
      active = false;
      clearTimeout(timer);
      off?.();
      if (ticket && sent) void client.cancelEditorSearch?.(ticket).catch(() => {});
    };
  }, [
    book,
    client,
    composing,
    term,
    mode,
    source?.runId,
    source?.head,
    matchCase,
    whole,
    reload,
    book.saveCount,
    outline ? tab?.id : '',
    outline ? tab?.text : '',
  ]);
  const matches = result?.matches ?? [];
  function choose(idx: number) {
    const hit = matches[idx];
    if (!hit) return;
    select(idx);
    jump(hit, outline && tab ? tab.origin : { candidate: source });
  }
  function key(event: KeyboardEvent) {
    if (!matches.length || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(selected);
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const next = (selected + matches.length + (event.key === 'ArrowUp' ? -1 : 1)) % matches.length;
    select(next);
    list.current?.children[next]?.scrollIntoView({ block: 'nearest' });
  }
  const scope = outline ? tab?.path : source ? tr('候选版本') : tr('当前项目');
  return (
    <section className="ade-tool" data-ade-search="">
      <div className="ade-actions">
        <button
          className={'ade-action ' + (!outline ? 'selected' : '')}
          onClick={() => {
            setMode('text');
            if (outline) edit('');
          }}
        >
          <FileSearch size={13} />
          {tr('全文搜索')}
        </button>
        <button
          className={'ade-action ' + (outline ? 'selected' : '')}
          disabled={!tab}
          onClick={() => {
            setMode('outline');
            edit('');
          }}
        >
          <ListTree size={14} />
          {tr('文件大纲')}
        </button>
        <span className="ml-auto min-w-0 truncate text-ink-muted" title={scope}>
          {scope}
        </span>
      </div>
      <div className="ade-actions">
        <input
          className="ade-input flex-1"
          ref={input}
          type="search"
          maxLength={160}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          value={term}
          aria-label={outline ? tr('筛选符号') : tr('搜索文件内容')}
          onKeyDown={key}
          placeholder={outline ? tr('筛选符号') : tr('搜索文件内容')}
          onChange={(e) => edit(e.target.value)}
        />
        {!outline && (
          <>
            <IconButton
              label={tr('区分大小写')}
              aria-pressed={matchCase}
              className={matchCase ? 'bg-active' : ''}
              onClick={() => changeCase((v) => !v)}
            >
              <CaseSensitive size={16} />
            </IconButton>
            <IconButton
              label={tr('全词匹配')}
              aria-pressed={whole}
              className={whole ? 'bg-active' : ''}
              onClick={() => changeWord((v) => !v)}
            >
              <WholeWord size={16} />
            </IconButton>
          </>
        )}
        <IconButton label={tr('刷新')} onClick={() => { manual.current = true; increment((n) => n + 1); }}>
          <RefreshCw size={13} />
        </IconButton>
      </div>
      {error && (
        <p role="alert" className="ade-hint text-err">
          {error}
        </p>
      )}
      <div role="status" className="ade-hint text-ink-muted">
        {pending
          ? result ? tr('搜索中 · {0} 处 · {1} 个文件',matches.length,result.files) : tr('搜索中…')
          : !result
            ? tr('搜索已保存的文本。隐藏文件、凭据和依赖不参与搜索。')
            : outline
              ? tr('找到 {0} 个符号', matches.length)
              : tr('找到 {0} 处 · 已搜索 {1} 个文件', matches.length, result.files)}
        {!pending && !!result?.truncated && ' · ' + tr('已达到上限，部分结果未显示')}
        {definition && ' · ' + tr('可能的定义排在前面')}
        {book.dirty && !outline && ' · ' + tr('未包含未保存的编辑')}
      </div>
      <div className="ade-list" ref={list}>
        {matches.map((m, i) => (
          <button
            key={i}
            type="button"
            data-find-line={m.line}
            className={'ade-match ' + row + (selected === i ? ' bg-active' : '')}
            onClick={() => choose(i)}
          >
            <span className="flex gap-1 items-center min-w-0 text-ink-muted">
              <span className="truncate">{m.path}</span>
              <span className="tabular-nums">· {m.line}</span>
              <ChevronRight size={13} className="ml-auto" />
            </span>
            <code className="block truncate text-[11.5px] text-ink">
              {m.excerpt.slice(0, m.offset)}
              <mark className="rounded-sm bg-amber-400/35 text-inherit">
                {m.excerpt.slice(m.offset, m.offset + m.length)}
              </mark>
              {m.excerpt.slice(m.offset + m.length)}
            </code>
          </button>
        ))}
      </div>
    </section>
  );
}
