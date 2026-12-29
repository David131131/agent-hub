import { tr } from '../../i18n/index.js';
import { useEffect, useMemo, useState } from 'react';
import { FileQuestion, LoaderCircle } from 'lucide-react';
import type { Artifact, ArtifactClient } from '../../shared/artifacts';
import type { ProjectPreview } from '../../shared/previews';
import { ResultContent } from '../ResultsGallery';
import { MediaReader, SplitImages } from './MediaReader';
import { SourceReader } from './SourceReader';
import { RichText } from '../ui/RichText';
import { availability, failureMessage, sources, toRef } from './model';
import { lineChanges, readTable } from './format';

function usePreview(client: ArtifactClient, item?: Artifact): { data?: ProjectPreview; error?: string } {
  const [value, set] = useState<{ item: Artifact; data?: ProjectPreview; error?: string }>();
  useEffect(() => {
    if (!item || item.availability !== 'available' || !client.getArtifact) {
      set(undefined);
      return;
    }
    let live = true;
    void client.getArtifact(toRef(item)).then(
      data => { if (live) set({ item, data }); },
      error => { if (live) set({ item, error: failureMessage(error) }); },
    );
    return () => { live = false; };
  }, [client, item]);
  if (!item) return {};
  if (item.availability !== 'available') return { error: item.reason || availability[item.availability] };
  if (!client.getArtifact) return { error: tr("当前环境无法读取成果") };
  return value?.item === item ? value : {};
}

function Table({ data }: { data: ProjectPreview }) {
  const { rows, limited, quoted } = useMemo(() => readTable(data.body, data.type === 'text/tsv' ? '\t' : ','), [data]);
  return <>
    {(limited || quoted) && <p className="text-warn px-4 py-2">{limited ? tr("预览最多显示 150 行、40 列。") : tr("末尾的引号未闭合，部分单元格可能不完整。")}</p>}
    <table className="text-left w-full text-xs border-separate border-spacing-0">
      <tbody>{rows.map((row, i) => <tr key={i} className="hover:bg-hover">
        {row.map((cell, j) => <td key={j} className={'whitespace-pre-wrap min-w-24 max-w-72 px-3 py-2 border-b border-line ' +
          (i === 0 ? 'sticky top-0 bg-sidebar font-semibold' : '')}>{cell}</td>)}
      </tr>)}</tbody>
    </table>
  </>;
}

function Content({ data, item }: {data: ProjectPreview; item: Artifact}) {
  if (data.type === 'text/csv' || data.type === 'text/tsv') return <Table data={data}/>;
  if (data.type === 'text/markdown') return <article className="p-6 mx-auto max-w-3xl">
    <RichText text={data.body.slice(0, 48000)}/>
    {data.body.length > 48000 && <p className="text-warn">{tr("仅展示开头部分")}</p>}
  </article>;
  if ((data.type.startsWith('text/') && data.type !== 'text/html') || data.type === 'application/json') {
    if (item.type === 'code' || /\.json$/i.test(item.name)) return <SourceReader body={data.body} json={/\.json$/i.test(item.name)}/>;
    return <pre className="p-4 font-mono leading-5 text-xs whitespace-pre-wrap">{data.body}</pre>;
  }
  if (!/^(image\/|audio\/|video\/|text\/html$|model\/obj$)/.test(data.type)) {
    return <p className="p-6 text-ink-muted">{tr("暂不支持内嵌预览 ")}{item.name}{tr("，可另存后在本机打开。")}</p>;
  }
  if (/^(image|audio|video)\//.test(data.type)) return <MediaReader data={data} name={item.name}/>;
  return <ResultContent data={data} expanded/>;
}

function Pane({ item, value, label }: {item: Artifact; value: ReturnType<typeof usePreview>; label: boolean}) {
  return <div className="flex-1 min-w-0 min-h-0 overflow-auto select-text [overflow-wrap:anywhere]">
    {label && <div className="bg-sidebar font-medium py-1.5 px-3 text-xs text-ink-secondary">{sources[item.source]}</div>}
    {value.error ? <div className="grid place-items-center h-full p-5"><p className="text-ink-secondary text-center space-y-2">
      <FileQuestion className="mx-auto text-ink-muted" size={26}/><span className="block">{value.error}</span></p></div>
      : !value.data ? <LoaderCircle aria-label={tr("读取中")} size={18} className="mx-auto mt-10 motion-safe:animate-spin"/>
      : <>
        {value.data.truncated && <p className="text-warn px-4 py-2">{tr("内容较长，仅显示开头部分。")}</p>}
        <div data-file-material="" className="contents"><Content data={value.data} item={item}/></div>
      </>}
  </div>;
}

function Changes({ old, current }: { old: ProjectPreview; current: ProjectPreview }) {
  const { lines, limited } = useMemo(() => lineChanges(old.body, current.body), [old, current]);
  return <div className="overflow-auto select-text flex-1 min-h-0 text-xs">
    {(limited || old.truncated || current.truncated) && <p className="text-warn py-2 px-3">{tr("仅对比可读取的前 600 行")}</p>}
    {lines.map(({ before, after, content }, i) => <div key={i} className={'flex px-2 py-0.5 font-mono leading-5 ' +
      (before == null ? 'bg-ok-soft text-ok' : after == null ? 'bg-err-soft text-err' : 'text-ink-secondary')}>
      <span className="shrink-0 w-10 text-ink-muted select-none">{before}</span>
      <span className="shrink-0 w-10 text-ink-muted select-none">{after}</span>
      <span className="shrink-0 w-5 select-none">{before == null ? '+' : after == null ? '−' : ''}</span>
      <span className="whitespace-pre-wrap [overflow-wrap:anywhere] min-w-0">{content}</span>
    </div>)}
  </div>;
}

export function Reader({ client, item, other }: {client: ArtifactClient; item: Artifact; other?: Artifact}) {
  const active = usePreview(client, item);
  const compare = usePreview(client, other);
  if (other && compare.data?.type.startsWith('image/') && active.data?.type.startsWith('image/')) {
    return <SplitImages key={other.id + item.id} left={compare.data} right={active.data}/>;
  }
  if (other && compare.data && active.data && [active.data, compare.data].every(p => p.type.startsWith('text/') && p.type !== 'text/html')) {
    return <Changes old={compare.data} current={active.data}/>;
  }
  return <div className="flex flex-1 min-w-0 min-h-0 divide-x divide-line text-[13px]">
    {other && <Pane key={other.id} value={compare} item={other} label/>}
    <Pane key={item.id} value={active} item={item} label={!!other}/>
  </div>;
}
