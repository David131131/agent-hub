import { tr } from '../i18n/index.js';
import { fileManager, trash } from '../shared/platform';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Copy,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { ProjectPins } from './useProjectPins';
import type { ProjectEntry } from '../shared/types';

interface ProjectActionsMenuProps {
  project: ProjectEntry;
  pins?: ProjectPins;
  isElectron: boolean;
  onEdit: (project: ProjectEntry) => void;
  onOpenConfig: (project: ProjectEntry) => void;
  onOpenFinder: (project: ProjectEntry) => void;
  onRemoveRequest: (project: ProjectEntry, mode: 'remove' | 'trash') => void;
  /** Always visible (card view) vs subtle reveal on hover/open (sidebar row). */
  alwaysVisible?: boolean;
}

export function ProjectActionsMenu({
  project,
  pins,
  isElectron,
  onEdit,
  onOpenConfig,
  onOpenFinder,
  onRemoveRequest,
  alwaysVisible = false,
}: ProjectActionsMenuProps) {
  const pinned = pins?.has(project);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (open) {
      setOpen(false);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      const menuWidth = 200;
      const menuHeight = pins ? 285 : 250;
      const left = Math.min(window.innerWidth - menuWidth - 10, Math.max(10, rect.right - menuWidth + 160 > window.innerWidth ? rect.right - menuWidth : rect.left));
      const preferBelow = rect.bottom + 6 + menuHeight <= window.innerHeight;
      const top = preferBelow ? rect.bottom + 6 : Math.max(10, rect.top - menuHeight - 6);
      setCoords({ top, left });
    }
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onScroll = () => setOpen(false);
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  const copyPath = (e: React.MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard.writeText(project.path);
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
      setOpen(false);
    }, 500);
  };

  const act = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    setOpen(false);
    fn();
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        aria-label={tr("项目「{0}」更多操作", project.name)}
        title={tr("更多操作")}
        className={`app-no-drag w-6 h-6 rounded-md flex items-center justify-center shrink-0 transition-opacity cursor-pointer text-ink-muted hover:text-ink hover:bg-active ${
          open || alwaysVisible ? 'opacity-100' : 'opacity-55 group-hover/proj:opacity-100 focus:opacity-100'
        }`}
      >
        <MoreHorizontal className="w-3.5 h-3.5" />
      </button>

      {open
        ? createPortal(
            <div
              ref={menuRef}
              style={{ top: coords.top, left: coords.left }}
              className="app-no-drag fixed z-[80] w-[200px] elevated-panel rounded-xl border border-line p-1 text-[12.5px] animate-fade-up"
              onClick={(e) => e.stopPropagation()}
            >
              {pins && <button
                type="button"
                onClick={act(() => pins.toggle(project))}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-hover text-left cursor-pointer"
              >
                {pinned ? <PinOff size={14}/> : <Pin size={14}/>}
                <span>{pinned ? tr("取消置顶项目") : tr("置顶项目")}</span>
              </button>}
              <button
                type="button"
                onClick={act(() => onEdit(project))}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-hover text-left cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5 shrink-0" />
                <span>{tr("重命名 / 编辑上下文")}</span>
              </button>

              <button
                type="button"
                onClick={act(() => onOpenConfig(project))}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-hover text-left cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                <span>{tr("项目配置")}</span>
              </button>

              {isElectron ? (
                <button
                  type="button"
                  onClick={act(() => onOpenFinder(project))}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-hover text-left cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                  <span>{tr("在{0}中打开", tr(fileManager))}</span>
                </button>
              ) : null}

              <button
                type="button"
                onClick={copyPath}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-hover text-left cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-ok shrink-0" /> : <Copy className="w-3.5 h-3.5 shrink-0" />}
                <span>{copied ? tr("已复制路径") : tr("复制本地路径")}</span>
              </button>

              <div className="my-1 border-t border-line" />

              <button
                type="button"
                onClick={act(() => onRemoveRequest(project, 'remove'))}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-hover text-left cursor-pointer"
              >
                <XCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{tr("从列表移除")}</span>
              </button>

              <button
                type="button"
                onClick={act(() => onRemoveRequest(project, 'trash'))}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-err hover:bg-err-soft text-left cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>{tr("删除（移至{0}）", tr(trash))}</span>
              </button>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
