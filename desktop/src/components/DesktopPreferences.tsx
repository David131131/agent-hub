import { language, setLanguage, subscribeLanguage, tr, type Language } from '../i18n/index.js';
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Activity, AlertCircle, ChevronRight, Clock, Folder, KeyRound, Languages, Monitor, Plus } from 'lucide-react';
import type { HubClient } from '../shared/client';
import type { DesktopCommand, DesktopIssue, DesktopStatus, DiagnosticPhase, QuietTask } from '../shared/desktop';
import type { ProjectEntry, WorkspaceState } from '../shared/types';
import { Button } from './ui/Button';

const issueText: Record<DesktopIssue, string> = {
  get unexpected() { return tr("上次没有正常退出"); },
  get renderer() { return tr("界面进程意外退出"); },
  get memory() { return tr("进程内存不足"); },
  get utility() { return tr("辅助进程意外退出"); },
  get main() { return tr("主进程遇到异常"); },
};
const phaseText: Record<DiagnosticPhase, string> = {
  get idle() { return tr("空闲"); }, get thinking() { return tr("规划"); }, get meeting() { return tr("讨论"); }, get running() { return tr("执行"); }, get reviewing() { return tr("评审"); }, get mixed() { return tr("多个阶段"); },
};
interface Controls {
  status: DesktopStatus;
  change: (action: DesktopCommand) => Promise<boolean>;
  saving: boolean;
  error: string;
}
const Context = createContext<Controls | undefined>(undefined);
export function DesktopProvider({
  client,
  initial,
  children,
  quotaChanged,
}: {
  client: HubClient;
  initial?: DesktopStatus;
  children: ReactNode;
  quotaChanged: () => void;
}) {
  const [status, setStatus] = useState<DesktopStatus | undefined>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const prior = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    if (!client.desktop) return;
    let alive = true,
      received = false;
    const off = client.onDesktopStatus?.((value) => {
      received = true;
      setStatus(value);
    });
    if (!initial) void client
      .desktop('status')
      .then((value) => {
        if (alive && !received) setStatus(value);
      })
      .catch(() => {});
    return () => {
      alive = false;
      off?.();
    };
  }, [client, initial]);
  useEffect(() => {
    if (status?.language) setLanguage(status.language);
  }, [status?.language]);
  useEffect(() => {
    if (!status) return;
    const before = prior.current;
    prior.current = status.claude;
    if (before !== undefined && before !== status.claude) quotaChanged();
  }, [status, quotaChanged]);
  async function change(action: DesktopCommand) {
    if (lock.current || !client.desktop) return false;
    lock.current = true;
    setSaving(true);
    setError('');
    try {
      setStatus(await client.desktop(action));
      return true;
    } catch (err) {
      setError(
        (err instanceof Error ? err.message : tr("设置未保存，请重试。")).replace(
          /^Error invoking remote method '[^']+': (?:Error: )?/,
          '',
        ),
      );
      return false;
    } finally {
      setSaving(false);
      lock.current = false;
    }
  }
  return <Context.Provider value={status ? { status, change, saving, error } : undefined}>{children}</Context.Provider>;
}

export function LanguagePicker() {
  const controls = useContext(Context);
  const selected = useSyncExternalStore(subscribeLanguage, language);
  const [failed, setFailed] = useState(false);
  const change = (next: Language) => {
    if (controls) {
      void controls.change(next === 'en' ? 'languageEn' : 'languageZh').then(ok => setFailed(!ok));
      return;
    }
    if (window.agentHub?.desktop) return setFailed(true);
    try {
      localStorage.setItem('agent-hub-language', next);
      setLanguage(next);
      setFailed(false);
    } catch { setFailed(true); }
  };
  return <div className="app-no-drag">
    <label className="flex items-center gap-2 text-xs text-ink-secondary">
      <Languages size={15} className="shrink-0" />
      <span>{selected === 'en' ? 'Language' : '语言'}</span>
      <select className="ml-auto rounded-md px-2 py-1.5 bg-hover text-ink cursor-pointer"
        aria-label="Language / 语言" value={selected} disabled={controls?.saving}
        onChange={e => change(e.target.value === 'zh-CN' ? 'zh-CN' : 'en')}>
        <option lang="en" value="en">English</option>
        <option lang="zh-CN" value="zh-CN">简体中文</option>
      </select>
    </label>
    {failed && <p className="text-xs text-err" role="alert">{tr("无法保存语言设置")}</p>}
  </div>;
}

const keepDraftsKey='agent-hub:save-new-lead-drafts';
export function saveNewLeadDrafts(){
  try{return localStorage.getItem(keepDraftsKey)==='1';}catch{return false;}
}

export function DraftPreference(){
  const [enabled,set]=useState(saveNewLeadDrafts);
  const [failed,fail]=useState(false);
  const label=tr("本机保存新主线草稿");
  return <div className="px-2 pb-2">
    <div className="flex gap-2 items-center justify-between text-ink-secondary"
      title={tr("仅保存文字，发送或清空后删除。已保存的草稿继续保留至发送或清空。")}>
      <span>{label}</span>
      <Toggle label={label} enabled={enabled} disabled={false} click={()=>{
        try {
          localStorage.setItem(keepDraftsKey,enabled?'0':'1');
          set(!enabled);
          fail(false);
        } catch {fail(true);}
      }}/>
    </div>
    {failed && <p className="text-xs text-err" role="alert">{tr("无法保存草稿偏好")}</p>}
  </div>;
}

function Toggle({
  label,
  enabled,
  disabled,
  click,
}: {
  label: string;
  enabled: boolean;
  disabled: boolean;
  click: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      disabled={disabled}
      onClick={click}
      className={
        'relative h-5 w-9 shrink-0 rounded-full cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-45 disabled:cursor-not-allowed ' +
        (enabled ? 'bg-accent' : 'bg-ink-muted/40')
      }
    >
      <span
        className={
          'block size-4 rounded-full shadow-sm transition-transform ' +
          (enabled ? 'translate-x-[18px] bg-accent-ink' : 'translate-x-0.5 bg-surface')
        }
      />
    </button>
  );
}
export function DesktopPreferences({ accountOnly = false }: { accountOnly?: boolean }) {
  const controls = useContext(Context);
  if (!controls) return null;
  const { status, change, saving, error } = controls;
  return (
    <section
      className="surface-card rounded-2xl px-5 divide-y divide-line"
      aria-label={accountOnly ? tr("额度查询授权") : tr("桌面偏好")}
    >
      {!accountOnly && (
        <div className="flex items-center gap-3 py-4">
          <Monitor size={17} className="text-ink-secondary shrink-0" />
          <div className="flex-1">
            <h3 className="text-[13px] font-semibold">{tr("登录电脑时启动 Agent Hub")}</h3>
            <p className="text-xs text-ink-muted mt-1">
              {status.launchSupported
                ? tr("仅在本机生效。启动后回到上次对话，中断的任务需要手动恢复。")
                : tr("仅安装版支持登录启动。开发模式不会更改系统登录项。")}
            </p>
          </div>
          <Toggle
            label={tr("登录电脑时启动 Agent Hub")}
            enabled={status.launch}
            disabled={saving || !status.launchSupported}
            click={() => change(status.launch ? 'launchOff' : 'launchOn')}
          />
        </div>
      )}
      <div className="flex items-center gap-3 py-4">
        <KeyRound size={17} className="text-ink-secondary shrink-0" />
        <div className="flex-1">
          <h3 className="text-[13px] font-semibold">{tr("查询 Claude 订阅额度")}</h3>
          <p className="text-xs leading-5 text-ink-muted mt-1">
            {status.claude
              ? tr("已授权在本机读取 Claude Code 登录凭证，向 Anthropic 查询剩余额度。关闭后立即停止查询。")
              : tr("默认关闭。授权后才会读取本机 Claude Code 登录凭证并向 Anthropic 查询额度。关闭不影响对话。")}
          </p>
        </div>
        <Toggle
          label={tr("查询 Claude 订阅额度")}
          enabled={status.claude}
          disabled={saving}
          click={() => change(status.claude ? 'disableClaude' : 'enableClaude')}
        />
      </div>
      {!accountOnly && (
        <details className="group py-3.5 text-xs text-ink-secondary">
          <summary className="cursor-pointer flex gap-3 items-center">
            <Activity size={17} />
            {tr("本机异常记录")}
            <span className="ml-auto text-ink-muted">{status.diagnostics.length}{tr(" 条")}</span>
            <ChevronRight size={14} className="group-open:rotate-90" />
          </summary>
          <p className="my-2 text-ink-muted">
            {tr("仅在本机保留最近 12 条。异常退出时显示最后记录的阶段、运行项目数和启动时长。不会记录路径、对话或凭证。")}
          </p>
          {status.diagnostics
            .slice()
            .reverse()
            .map((d, i) => (
              <div key={i} className="flex flex-wrap gap-3 py-1 tabular-nums">
                <time>{new Date(d.at).toLocaleString()}</time>
                <span>{issueText[d.issue]}</span>
                <span>{d.active}{tr(" 个项目运行中")}</span>
                {d.phase && <span>{phaseText[d.phase]}</span>}
                {d.uptimeMinutes !== undefined && (
                  <span>{tr("启动后 ")}{d.uptimeMinutes ? d.uptimeMinutes + tr(" 分钟") : tr("不足 1 分钟")}</span>
                )}
                {d.code !== undefined && <span>{tr("退出码 ")}{d.code}</span>}
              </div>
            ))}
        </details>
      )}
      {error && (
        <div role="alert" className="py-3 text-xs text-err">
          {error}
        </div>
      )}
    </section>
  );
}

export function DesktopBanner({ active, inspect }: { active: WorkspaceState; inspect: (target: QuietTask) => void }) {
  const controls = useContext(Context);
  if (!controls) return null;
  const { status, change } = controls;
  const problem = status.problem;
  const quiet = status.quiet.filter((t) => t.path === active.path && t.conversationId === active.conversationId);
  if (!problem && !quiet.length) return null;
  const title = active.liveTasks.find((t) => t.task.id === quiet[0]?.taskId)?.task.title;
  return (
    <div
      role="status"
      className="shrink-0 flex items-center gap-3 mx-4 my-1.5 px-3 py-2 text-xs text-warn bg-warn-soft rounded-xl"
    >
      {problem ? (
        <>
          <AlertCircle size={15} className="shrink-0" />
          <span className="flex-1">
            {issueText[problem.issue]}。
            {problem.issue === 'unexpected' ? tr("请先检查项目历史和中断现场，确认后再恢复。") : tr("请检查当前任务进度。")}{' '}
            {tr("未自动重新执行。可在全局配置查看本机记录。")}
          </span>
          <Button variant="ghost" size="sm" onClick={() => change('acknowledge')}>
            {tr("知道了")}
          </Button>
        </>
      ) : (
        <>
          <Clock size={15} className="shrink-0" />
          <span className="flex-1">
            {quiet.length > 1
              ? quiet.length + tr(" 项任务")
              : title
                ? '「' + title.slice(0, 36) + (title.length > 36 ? '…' : '') + '」'
                : tr("当前任务")}
            {tr("超过 5 分钟没有新输出。任务仍在运行，部分工具会在结束时返回结果。")}
          </span>
          <Button variant="ghost" size="sm" onClick={() => inspect(quiet[0])}>
            {quiet[0].taskId ? tr("查看日志") : active.activity === 'reviewing' ? tr("查看看板") : tr("返回对话")}
          </Button>
        </>
      )}
    </div>
  );
}

export function NewTaskDialog({
  projects,
  sessions,
  pick,
  create,
  close,
}: {
  projects: ProjectEntry[];
  sessions: Record<string, WorkspaceState>;
  pick: (path: string) => void;
  create: () => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={close}
      aria-label={tr("新建任务")}
      className="app-no-drag m-auto w-[440px] rounded-2xl border border-line shadow-xl text-ink bg-surface p-5 backdrop:bg-black/25"
    >
      <h2 className="text-[16px] font-semibold">{tr("新建任务")}</h2>
      <p className="mt-1 mb-3 text-xs text-ink-muted">{tr("选择项目开始新对话。当前记录会保留，发送后才开始工作。")}</p>
      <div className="max-h-[45vh] overflow-y-auto">
        {projects.map((p) => {
          const s = sessions[p.path];
          const busy = s && (s.activity !== 'idle' || !!s.requests?.length);
          return (
            <button
              key={p.path}
              disabled={busy}
              onClick={() => pick(p.path)}
              title={p.path}
              className="flex w-full gap-3 text-[13px] py-2.5 px-2 items-center cursor-pointer hover:bg-hover disabled:opacity-60 disabled:cursor-not-allowed rounded-lg"
            >
              <Folder size={16} className="shrink-0 text-ink-muted" />
              <span className="truncate">{p.name}</span>
              <span className="shrink-0 ml-auto text-xs text-ink-muted">
                {busy ? s?.requests?.length ? tr("请先处理协助") : tr("执行中") : <ChevronRight size={15} />}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex justify-between border-t border-line pt-3 mt-3">
        <Button variant="ghost" onClick={create}>
          <Plus size={15} />
          {tr("新建或导入项目")}
        </Button>
        <Button onClick={close}>{tr("取消")}</Button>
      </div>
    </dialog>
  );
}
