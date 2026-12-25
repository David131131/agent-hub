import { tr } from '../../i18n/index.js';
import { memo, useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { markdownBlocks, markdownInline } from '../../shared/markdown';

function renderInline(line: string) {
  return markdownInline(line).map((part, idx) => {
    switch (part.kind) {
      case 'strong':
        return (
          <strong key={idx} className="font-semibold text-ink">
            {part.text}
          </strong>
        );
      case 'code':
        return (
          <code key={idx} className="font-mono text-[0.9em] px-1.5 py-0.5 rounded bg-hover text-ink">
            {part.text}
          </code>
        );
      case 'link':
        return (
          <a
            key={idx}
            href={part.href}
            title={part.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-ink underline decoration-ink-muted/60 underline-offset-[3px] hover:decoration-ink"
          >
            {part.text}
          </a>
        );
      case 'text':
        return part.text;
    }
  });
}

function CodeBlock({ language, text }: { language: string; text: string }) {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 2200);
    return () => window.clearTimeout(timer);
  }, [notice]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNotice('已复制');
    } catch {
      setNotice(tr("复制失败，请手动选择代码"));
    }
  }
  return (
    <div className="rounded-xl bg-hover px-4 pt-2 pb-3.5 my-3">
      <div className="mb-1 flex items-center justify-between gap-2 text-[11.5px] text-ink-muted select-none">
        <span className="font-mono truncate">{language || tr("代码")}</span>
        <span role="status" className="ml-auto shrink-0">
          {tr(notice)}
        </span>
        <button
          type="button"
          aria-label={tr("复制代码")}
          title={tr("复制代码")}
          onClick={() => void copy()}
          className="-mr-1 p-1.5 rounded-md cursor-pointer hover:bg-active hover:text-ink"
        >
          {notice === '已复制' ? <Check size={14} className="text-ok" /> : <Copy size={14} />}
        </button>
      </div>
      <pre tabIndex={0} className="m-0 overflow-x-auto whitespace-pre text-[12.5px] leading-[1.7] text-ink select-text">
        <code className="font-mono">{text}</code>
      </pre>
    </div>
  );
}

// Draft keystrokes and live activity should not reparse unchanged chat history.
export const RichText = memo(function RichText({ text, compact = false }: { text: string; compact?: boolean }) {
  return (
    <div
      className={`min-w-0 space-y-1.5 leading-[1.65] [overflow-wrap:anywhere] text-ink-secondary ${compact ? 'text-[12.5px]' : 'text-[13.5px]'}`}
    >
      {markdownBlocks(text).map((block, i) => {
        if (block.kind === 'code') return <CodeBlock key={i} language={block.language} text={block.text} />;
        if (block.kind === 'list') {
          const List = block.start === undefined ? 'ul' : 'ol';
          return (
            <List
              key={i}
              start={block.start}
              className={`pl-5 space-y-1 marker:text-ink-muted ${List === 'ol' ? 'list-decimal' : 'list-disc'}`}
            >
              {block.items.map((item, index) => (
                <li key={index} className="pl-1">
                  {renderInline(item)}
                </li>
              ))}
            </List>
          );
        }
        if (block.kind === 'heading') {
          return (
            <h4 key={i} className="pt-1 font-semibold text-ink tracking-[-0.01em]">
              {renderInline(block.text)}
            </h4>
          );
        }
        return block.text.trim() ? <p key={i}>{renderInline(block.text)}</p> : <div key={i} className="h-1" />;
      })}
    </div>
  );
});
