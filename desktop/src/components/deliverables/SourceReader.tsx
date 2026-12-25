import { tr } from '../../i18n/index.js';
import { useMemo, useState } from 'react';
import { Button } from '../ui/Button';

function JsonValue({ value, name, depth = 0 }: { value: unknown; name: string; depth?: number }) {
  const [show, display] = useState(depth === 0);
  const [limit, more] = useState(40);
  if (!value || typeof value !== 'object') return <p className="break-all whitespace-pre-wrap">
    <span className="text-ink-muted">{name} </span><span className={typeof value === 'string' ? 'text-ok' : 'text-gemini'}>{JSON.stringify(value)}</span>
  </p>;
  const keys = Object.keys(value);
  return <div>
    <button className="cursor-pointer text-ink-secondary text-left break-all" aria-expanded={show} onClick={() => display(!show)}>
      {show ? '▾' : '▸'} {name} {Array.isArray(value) ? '[' + keys.length + ']' : '{' + keys.length + '}'}
    </button>
    {show && <div className="ml-2 pl-3 border-l border-line">
      {keys.slice(0, limit).map(key => <JsonValue key={key} name={key} depth={depth + 1} value={(value as Record<string, unknown>)[key]}/>)}
      {keys.length > limit && <Button size="sm" variant="ghost" onClick={() => more(limit + 40)}>{tr("继续显示")}</Button>}
    </div>}
  </div>;
}

// Tokens are rendered as text only. Don't parse markup from a source file.
export function highlight(line: string) {
  if (line.length > 600) return line;
  return line.split(/(\/\/.*|#[^\n]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b(?:const|let|function|export|import|async|await|from|return|class|extends|def|if|else|for|true|false|null|in|interface|type|\d+)\b)/g)
    .map((part, i) => i % 2 === 0 ? part :
      <span key={i} className={/^['"]/.test(part) ? 'text-ok' : /^(#|\/\/)/.test(part) ? 'text-ink-muted' : 'text-gemini'}>{part}</span>);
}

export function SourceReader({ body, json }: { body: string; json: boolean }) {
  const parsed = useMemo(() => {
    if (json) try { return JSON.parse(body) as unknown; } catch { return undefined; }
  }, [json,body]);
  const [raw, toggle] = useState(false);
  const [limit, more] = useState(300);
  const lines = useMemo(() => body.split(/\r?\n/), [body]);
  return <div className="p-4 font-mono text-xs leading-5">
    {json && <div className="mb-3">
      {parsed !== undefined ? <Button size="sm" onClick={() => toggle(!raw)}>{raw ? tr("查看结构") : tr("查看原文")}</Button>
        : <span className="text-warn">{tr("JSON 不完整或格式异常，显示原文。")}</span>}
    </div>}
    {parsed !== undefined && !raw ? <JsonValue name="JSON" value={parsed}/> :
      <>
        {lines.slice(0,limit).map((line, i) => <div className="flex gap-3" key={i}>
          <span className="shrink-0 w-8 text-right text-ink-muted select-none">{i + 1}</span>
          <code className="min-w-0 whitespace-pre-wrap">{highlight(line)}</code>
        </div>)}
        {limit < lines.length && <Button size="sm" onClick={() => more(limit + 300)}>{tr("继续阅读 · 剩余 ")}{lines.length - limit}{tr(" 行")}</Button>}
      </>}
  </div>;
}
