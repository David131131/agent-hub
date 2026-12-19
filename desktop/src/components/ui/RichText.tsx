import type { ReactNode } from 'react';

function renderInline(line: string): ReactNode[] {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={idx}
          className="font-mono text-[11.5px] px-1.5 py-0.5 rounded bg-hover text-ink"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

/** Safe minimal Markdown renderer (no innerHTML): headings, bullets, inline bold & code. */
export function RichText({ text, compact = false }: { text: string; compact?: boolean }) {
  const lines = text.split('\n');
  return (
    <div className={`space-y-1.5 leading-[1.65] text-ink-secondary ${compact ? 'text-[12.5px]' : 'text-[13.5px]'}`}>
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;
        if (/^#{1,3}\s+/.test(trimmed)) {
          return (
            <h4 key={i} className="m-0 pt-1 text-[12.5px] font-semibold text-ink tracking-[-0.01em]">
              {trimmed.replace(/^#{1,3}\s+/, '')}
            </h4>
          );
        }
        if (/^[-•*]\s+/.test(trimmed)) {
          return (
            <div key={i} className="flex gap-2 pl-1">
              <span className="text-ink-muted select-none">•</span>
              <p className="m-0 flex-1">{renderInline(trimmed.replace(/^[-•*]\s+/, ''))}</p>
            </div>
          );
        }
        return (
          <p key={i} className="m-0">
            {renderInline(line)}
          </p>
        );
      })}
    </div>
  );
}
