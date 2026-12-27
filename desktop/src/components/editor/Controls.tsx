import type { ButtonHTMLAttributes } from 'react';
import { File, FileCode2, FileJson, FileText, Palette } from 'lucide-react';

export const focus = 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-activity';
export const row = focus + ' rounded-md hover:bg-hover hover:text-ink cursor-pointer disabled:opacity-45 disabled:cursor-default';

export function IconButton({label,className='',...button}:ButtonHTMLAttributes<HTMLButtonElement> & {label:string}) {
  return <button type="button" title={label} aria-label={label}
    className={'inline-flex shrink-0 items-center justify-center size-7 text-ink-secondary '+row+' '+className} {...button}/>;
}

export function FileIcon({path}:{path:string}) {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  const [Symbol,color] = /^(js|jsx|ts|tsx|mjs|cjs|vue|svelte|rs|go|py|java|html|sh)$/.test(ext) ? [FileCode2,'text-gemini'] :
    /^(json|yaml|yml|toml)$/.test(ext) ? [FileJson,'text-claude'] :
    /^(css|scss|less|svg)$/.test(ext) ? [Palette,'text-codex'] :
    /^(md|mdx|txt)$/.test(ext) ? [FileText,'text-ink-secondary'] : [File,'text-ink-muted'];
  return <Symbol size={14} className={'shrink-0 '+color} aria-hidden/>;
}
