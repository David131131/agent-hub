import { tr } from '../../i18n/index.js';
import { useEffect, useState } from 'react';
import { Image as ImageIcon, ZoomIn, ZoomOut } from 'lucide-react';
import type { ProjectPreview } from '../../shared/previews';
import type { Artifact, ArtifactClient } from '../../shared/artifacts';
import { Button } from '../ui/Button';
import { toRef } from './model';

function useMediaUrl(data?: ProjectPreview) {
  const [url, set] = useState('');
  useEffect(() => {
    if (!data) return;
    let local = '';
    try {
      const bytes = Uint8Array.from(atob(data.body), c => c.charCodeAt(0));
      local = URL.createObjectURL(new Blob([bytes], { type: data.type }));
      set(local);
    } catch { set(''); }
    return () => { if (local) URL.revokeObjectURL(local); };
  }, [data]);
  return url;
}

export function Thumbnail({ item, client }: { item: Artifact; client: ArtifactClient }) {
  const [node, ref] = useState<HTMLSpanElement | null>(null);
  const [data, set] = useState<ProjectPreview>();
  useEffect(() => {
    if (!node || !client.getArtifact || item.availability !== 'available' || !item.size || item.size > 1024 * 1024) return;
    let visible = false;
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (!visible) set(undefined);
      else void client.getArtifact!(toRef(item)).then(p => {
        if (visible && p.type.startsWith('image/')) set(p);
      }, () => {});
    });
    observer.observe(node);
    return () => { visible = false; observer.disconnect(); };
  }, [node, item, client]);
  const url = useMediaUrl(data);
  return <span ref={ref} className="grid place-items-center h-14 w-full rounded overflow-hidden">
    {url && data ? <img src={url} alt="" className="w-full h-14 object-cover"/> : <ImageIcon size={24} className="text-gemini"/>}
  </span>;
}

export function MediaReader({ data, name }: {data: ProjectPreview; name: string}) {
  const url = useMediaUrl(data);
  const [zoom, set] = useState(100);
  const [failed, fail] = useState(false);
  if (failed || !url) return <p className="text-center p-6 text-ink-secondary">{tr("此格式无法播放或显示，可另存后在本机查看。")}</p>;
  if (data.type.startsWith('audio/')) return <div className="grid h-full place-items-center px-5">
    <audio controls aria-label={name} src={url} className="w-full max-w-lg" onError={() => fail(true)}/>
  </div>;
  if (data.type.startsWith('video/')) return <video controls src={url} className="w-full h-full" aria-label={name} onError={() => fail(true)}/>;
  return <div className="h-full flex flex-col">
    <div className="flex-1 min-h-0 overflow-auto bg-hover">
      <div className="grid place-items-center min-w-full min-h-full" style={{width: zoom + '%', height: zoom + '%'}}>
        <img className="w-full h-full min-h-0 min-w-0 object-contain" src={url} alt={name} onError={() => fail(true)}/>
      </div>
    </div>
    <div className="flex items-center justify-center gap-2 p-1">
      <Button size="sm" variant="ghost" aria-label={tr("缩小")} disabled={zoom <= 100} onClick={() => set(zoom - 50)}><ZoomOut size={14}/></Button>
      <button className="text-xs cursor-pointer tabular-nums" title={tr("还原尺寸")} onClick={() => set(100)}>{zoom}%</button>
      <Button size="sm" variant="ghost" aria-label={tr("放大")} disabled={zoom >= 400} onClick={() => set(zoom + 50)}><ZoomIn size={14}/></Button>
    </div>
  </div>;
}

export function SplitImages({ left, right }: {left: ProjectPreview; right: ProjectPreview}) {
  const [ratio, split] = useState(50);
  const a = useMediaUrl(left);
  const b = useMediaUrl(right);
  const [failed, fail] = useState(false);
  if (failed) return <p className="p-4 text-xs text-err">{tr("图片加载失败，请重新选择对比版本。")}</p>;
  return <div className="relative flex-1 min-h-0 bg-hover overflow-hidden">
    {a && <img src={a} alt={tr("对照图片")} onError={() => fail(true)} className="absolute inset-0 w-full h-full object-contain"
      style={{ clipPath: 'inset(0 ' + (100 - ratio) + '% 0 0)' }}/>}
    {b && <img src={b} alt={tr("选中图片")} onError={() => fail(true)} className="absolute inset-0 w-full h-full object-contain"
      style={{ clipPath: 'inset(0 0 0 ' + ratio + '%)' }}/>}
    <span className="absolute inset-y-0 w-px bg-white shadow-[0_0_2px_black]" style={{left: ratio + '%'}}>
      <span className="absolute top-1/2 -translate-1/2 bg-white text-neutral-700 shadow-lg rounded-full px-2 py-1.5">↔</span>
    </span>
    <input type="range" aria-label={tr("图片对比分割线")} className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
      value={ratio} min={0} max={100} onChange={e => split(+e.target.value)}/>
  </div>;
}
