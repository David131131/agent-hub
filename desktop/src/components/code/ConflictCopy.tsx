import { useRef, useState } from 'react';
import { tr } from '../../i18n';
import { relativeFile } from '../editor/model';
import { Button } from '../ui/Button';
import { detail, type FileBook, type BufferTab } from './book';

// Never move the original editor buffer onto the changed disk revision.
// Copying opens an unsaved tab. Creation still uses the exclusive save path.
export function ConflictCopy({book,tab,compare,done}:{
  book:FileBook; tab:BufferTab; compare?:()=>void; done:()=>void;
}) {
  const [path,set]=useState<string>();
  const [busy,wait]=useState(false);
  const [error,warn]=useState('');
  const lock=useRef(false);
  const valid=!!path && relativeFile(path) && path!==tab.path;
  const copy=async ()=>{
    if (!valid || lock.current || book.loading || tab.saving) return;
    lock.current=true;
    wait(true);
    warn('');
    try { await book.create(path,tab); done(); }
    catch(e) { warn(detail(e)); }
    finally { lock.current=false; wait(false); }
  };
  if (path===undefined) return <div className="mt-1 text-ink flex flex-wrap gap-1">
    {compare && <Button size="sm" disabled={book.loading} onClick={compare}>{tr("对比两份内容")}</Button>}
    <Button size="sm" disabled={book.loading} onClick={()=>set('')}>{tr("将编辑保留为新文件")}</Button>
  </div>;
  return <form className="mt-2 space-y-1 text-ink" onSubmit={e=>{e.preventDefault();void copy();}}>
    <p>{tr("新标签保留编辑内容。保存前不会创建文件，磁盘上的原件保持不变。")}</p>
    <div className="flex flex-wrap gap-1">
      <input type="text" autoFocus maxLength={1024} required aria-label={tr("新文件的相对路径")}
        className="flex-1 min-w-20 px-1.5 py-1 text-xs bg-surface border border-line rounded-md"
        value={path} onChange={e=>{set(e.target.value);warn('');}} disabled={busy}/>
      <Button size="sm" type="button" disabled={busy} onClick={()=>{set(undefined);warn('');}}>{tr("取消")}</Button>
      <Button size="sm" type="submit" disabled={busy || !valid}>{tr("复制到新标签")}</Button>
    </div>
    {(error || (path && !valid)) && <p className="text-err" role="alert">{error || tr("请填写不同的项目相对路径。")}</p>}
  </form>;
}
