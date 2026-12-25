import { tr } from '../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronUp, LockKeyholeOpen, ShieldCheck, ShieldQuestion, type LucideIcon } from 'lucide-react';
import { PERMISSION_MODES } from '../../../src/core/permissionModes';
import type { PermissionMode, WorkspaceState } from '../shared/types';

const choices: Record<PermissionMode, { name: string; hint: string; icon: LucideIcon }> = {
  ask: {
    get name() { return tr("请求批准"); },
    get hint() { return tr("每次使用 Hub 工具或调用原生 Agent 执行任务前请求批准。原生 Agent 内部的操作遵循各自的权限设置。"); },
    icon: ShieldQuestion,
  },
  auto: {
    get name() { return tr("自动批准"); },
    get hint() { return tr("确认计划后允许常规操作。Hub 工具在隔离副本内工作，Git 和运行检查仍需批准。"); },
    icon: ShieldCheck,
  },
  full: {
    get name() { return tr("完全访问权限"); },
    get hint() { return tr("原生 Agent 可按自身能力操作本机。Hub 工具仍限隔离副本，启动进程需批准。退出应用后失效。"); },
    icon: LockKeyholeOpen,
  },
};

export function PermissionPicker({
  project,
  workspace,
  opening,
  onChange,
}: {
  project?: string;
  workspace?: WorkspaceState;
  opening: boolean;
  onChange: (mode: PermissionMode) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const mode = workspace?.permissionMode ?? 'auto';
  const { name, icon: Icon } = choices[mode];
  const busy = !!workspace && workspace.activity !== 'idle';
  const disabled = saving || !workspace || busy || opening;

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const outside = (event: Event) => {
      if (!container.current?.contains(event.target as Node)) close();
    };
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        trigger.current?.focus();
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const items = Array.from(menu.current?.querySelectorAll('button') ?? []);
        const i = items.findIndex((el) => el === document.activeElement);
        items[(i + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length]?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', keys);
    window.addEventListener('blur', close);
    menu.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', keys);
      window.removeEventListener('blur', close);
    };
  }, [open]);

  async function select(next: PermissionMode) {
    setOpen(false);
    trigger.current?.focus();
    if (disabled || mode === next) return;
    setSaving(true);
    try {
      await onChange(next);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="relative app-no-drag mb-1" ref={container}>
      <button
        ref={trigger}
        type="button"
        aria-label={workspace ? tr("Agent 权限，") + name : tr("Agent 权限，请先选择项目")}
        aria-haspopup="menu"
        aria-expanded={open}
        title={!workspace ? tr("请先选择项目") : busy ? tr("工作中，请在结束或停止后切换权限") : tr("切换当前项目的 Agent 权限")}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        className={`flex items-center gap-2 text-[12px] font-medium px-2 h-8 w-full rounded-lg transition-colors cursor-pointer disabled:cursor-default ${mode === 'full' ? 'text-warn bg-warn-soft' : 'text-ink-secondary hover:bg-hover hover:text-ink'} ${open ? 'bg-hover' : ''}`}
      >
        <Icon size={15} />
        <span>{workspace ? name : tr("Agent 权限")}</span>
        <span className="ml-auto text-[10px] opacity-75">
          {busy ? (workspace?.requests?.length ? tr("待协助") : tr("工作中")) : !workspace ? tr("未选项目") : saving ? tr("确认中") : ''}
        </span>
        {!disabled && <ChevronUp size={13} className={open ? 'rotate-180' : ''} />}
      </button>
      {open && !disabled && (
        <div
          role="menu"
          aria-label={tr("Agent 权限")}
          ref={menu}
          className="absolute bottom-full mb-1.5 left-0 z-50 w-[318px] max-h-[calc(100vh-105px)] overflow-auto elevated-panel rounded-2xl border border-line p-1.5 shadow-xl"
        >
          <div className="flex items-center gap-3 px-2.5 py-2 text-[12px]">
            <span className="shrink-0 font-semibold">{tr("Agent 权限")}</span>
            <span className="ml-auto truncate text-ink-muted">{project}</span>
          </div>
          {PERMISSION_MODES.map((id) => {
            const { name, hint, icon: Glyph } = choices[id];
            const current = mode === id;
            return (
              <button
                key={id}
                type="button"
                role="menuitemradio"
                aria-label={name}
                aria-checked={current}
                onClick={() => void select(id)}
                className={`grid w-full grid-cols-[16px_1fr_16px] items-start gap-2.5 text-left py-2.5 px-2.5 rounded-xl cursor-pointer hover:bg-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-line-strong focus:outline-none ${current ? 'bg-hover' : ''}`}
              >
                <Glyph size={16} className={id === 'full' ? 'text-warn mt-0.5' : 'text-ink-secondary mt-0.5'} />
                <span className="block">
                  <span className="block text-[13px] leading-5 font-medium">{name}</span>
                  <span className="block text-[11.5px] leading-[17px] mt-0.5 text-ink-muted">{hint}</span>
                </span>
                {current && <Check size={15} className="mt-0.5" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
