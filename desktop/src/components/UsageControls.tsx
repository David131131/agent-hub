import { LeadModePicker } from './leadRouting';
import { InputSeries } from './briefs/InputTrendPanel';
import { tr, language } from '../i18n/index.js';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChartNoAxesColumn, Clock3, Coins, Repeat2, X, Settings2, RefreshCw } from 'lucide-react';
import {
  applyUsageSettings,
  DEFAULT_USAGE,
  WORK_MODES,
  periodStart,
  usageStages,
  usageTotals,
  repeatedTasks,
  type Forecast,
  type UsageStage,
  type UsagePeriod,
  type UsageRecord,
  type UsageReport,
  type UsageSettings,
} from '../../../src/core/usage';
import type { HubClient } from '../shared/client';
import { agentMeta, supportsRole, type AgentId, type HubConfig } from '../shared/types';
import { TASK_TYPE_LABELS } from '../shared/routing';
import { UsageDetail } from './briefs/UsageDetail';
import { alertNote, hasDetails, validAlert } from './briefs/usage';
import { Button } from './ui/Button';

const modes = { get economy() { return tr("节省"); }, get balanced() { return tr("均衡"); }, get quality() { return tr("高质量"); }, get 'local-first'() { return tr("本地优先"); }, get 'local-only'() { return tr("仅本地"); } };
const periods = { get today() { return tr("今天"); }, get week() { return tr("近 7 天"); }, get month() { return tr("本月"); } };
const kinds: Record<UsageStage, string> = {
  get lead() { return tr("对话与规划"); },
  get meeting() { return tr("全员评审"); },
  get task() { return tr("执行任务"); },
  get adaptive() { return tr("动态复核"); },
  get repair() { return tr("自动修复"); },
  get conflict() { return tr("解决冲突"); },
  get review() { return tr("总结"); },
  get 'tool-test'() { return tr("工具验证"); },
  get consultation() { return tr("成员咨询"); },
  get direct() { return tr("直接执行"); },
  get media() { return tr("媒体与附件"); },
  get handoff() { return tr("交接"); },
  get retry() { return tr("重试"); },
};
const number = (n: number | undefined) => (n === undefined ? '—' : n.toLocaleString(language()));
type State = {
  report?: UsageReport;
  busy: boolean;
  saving: boolean;
  settings: UsageSettings;
  show: () => void;
  save: (patch: Partial<UsageSettings>) => Promise<void>;
  error?: string;
};
const Usage = createContext<State | null>(null);
export const useUsage = () => useContext(Usage);

export function UsageProvider({
  client,
  dir,
  name,
  busy,
  revision,
  config,
  children,
}: {
  client: HubClient;
  dir?: string;
  name?: string;
  busy: boolean;
  revision: number;
  config?: HubConfig;
  children: ReactNode;
}) {
  const [report, setReport] = useState<UsageReport>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [period, select] = useState<UsagePeriod>();
  const [tab, setTab] = useState<Tab>('stage');
  const [tick, refresh] = useState(0);
  const seq = useRef(0);
  const lock = useRef(false);
  const onProgress = useRef<(() => void) | undefined>(undefined);
  // A menu or notification click must reveal its target even in the current project.
  useEffect(() => {
    if (period) return client.onNotification?.(() => select(undefined));
  }, [client, period]);
  useEffect(() => {
    if (!dir) return;
    let stop = false;
    let running = false;
    let queued = false;
    const fetch = async () => {
      if (stop || lock.current) return;
      if (running) {
        queued = true;
        return;
      }
      running = true;
      const n = ++seq.current;
      try {
        const result = await client.getUsage(dir, period);
        if (!stop && n === seq.current) {
          setReport(result);
          setError('');
        }
      } catch (e) {
        if (!stop && n === seq.current) setError((e as Error).message);
      } finally {
        running = false;
        if (queued) {
          queued = false;
          void fetch();
        }
      }
    };
    const whenVisible = () => {
      if (!document.hidden) void fetch();
    };
    // A progress snapshot omits the transcript and meter. Coalesce log bursts into
    // one local read, keeping usage out of the high-frequency workspace channel.
    let pending: number | undefined;
    const invalidate = () => {
      if (pending !== undefined || document.hidden) return;
      pending = window.setTimeout(() => {
        pending = undefined;
        whenVisible();
      }, 300);
    };
    const unsubscribe = client.onUsageChanged?.(changedDir => {
      if (changedDir === dir || (period && tab === 'project')) invalidate();
    });
    if (!unsubscribe && busy && period) onProgress.current = invalidate;
    void fetch();
    const timer = window.setInterval(whenVisible, busy && period ? 5000 : 60000);
    window.addEventListener('focus', whenVisible);
    document.addEventListener('visibilitychange', whenVisible);
    return () => {
      stop = true;
      unsubscribe?.();
      onProgress.current = undefined;
      clearTimeout(pending);
      clearInterval(timer);
      window.removeEventListener('focus', whenVisible);
      document.removeEventListener('visibilitychange', whenVisible);
    };
  }, [client, dir, period, busy, tick, tab === 'project']);
  useEffect(() => {
    onProgress.current?.();
  }, [revision]);
  // Keep the same sidebar mounted while the first project finishes opening.
  const settings = report?.settings ?? DEFAULT_USAGE;
  const save = async (patch: Partial<UsageSettings>) => {
    if (!dir || !config || lock.current || !report) return;
    const next = { ...settings, ...patch };
    if (next.lightAgent && !config.enabledAgents.includes(next.lightAgent)) delete next.lightAgent;
    lock.current = true;
    ++seq.current;
    setSaving(true);
    try {
      await client.saveUsage(dir, next);
      setReport({ ...report, settings: next, settingsInvalid: false });
      setError('');
      refresh((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };
  return (
    <Usage.Provider value={dir && config ? { report, busy, settings, saving, save, error, show: () => select('today') } : null}>
      {children}
      {dir && config && period && (
        <UsageDialog
          name={name ?? '当前项目'}
          dir={dir}
          config={config}
          tab={tab} setTab={setTab}
          period={period}
          select={select}
          refresh={() => refresh((n) => n + 1)}
          close={() => select(undefined)}
        />
      )}
    </Usage.Provider>
  );
}

export function UsageButton() {
  const usage = useUsage();
  if (!usage) return null;
  const { report, settings, show } = usage;
  const reached = settings.dailyLimit > 0 && !!report && report.today >= settings.dailyLimit;
  return (
    <Button
      size="sm"
      variant="ghost"
      className="whitespace-nowrap"
      onClick={show}
      title={report ? tr("用量中心 · ") + modes[settings.mode] + tr("模式 · 今日 ") + report.today + tr(" 次调用") : tr("用量中心")}
    >
      <ChartNoAxesColumn size={15} />
      {tr("用量")}{reached && <span className="w-1.5 h-1.5 rounded-full bg-warn" />}
    </Button>
  );
}

function ModePicker() {
  const { settings, save, busy, saving, report } = useUsage()!;
  return (
    <div aria-label={tr("项目工作模式")} role="group" className="inline-flex shrink-0 max-w-full flex-wrap gap-0.5 rounded-lg bg-hover p-0.5 text-xs">
      {WORK_MODES.map((mode) => (
        <button
          key={mode}
          type="button"
          aria-pressed={settings.mode === mode}
          disabled={busy || saving || !report || report.settingsInvalid}
          onClick={() => void save({ mode })}
          className={
            'px-2.5 py-1 rounded-md cursor-pointer disabled:cursor-default disabled:opacity-70 ' +
            (settings.mode === mode ? 'bg-surface text-ink font-medium shadow-sm' : 'text-ink-muted hover:text-ink')
          }
        >
          {modes[mode]}
        </button>
      ))}
    </div>
  );
}
function modeNote(config: HubConfig) {
  const rounds = config.verification.enabled ? config.verification.maxRepairRounds : 0;
  const mode = config.workMode ?? 'balanced';
  if (mode === 'local-only') return tr("仅向已核实的本机模型派发。通过验证的独立模型可用 Hub 工具执行隔离任务，不转交云端。");
  if (mode === 'local-first') return tr("优先由本机模型对话和总结。不可用时可切换云端，执行与评审也可能调用云端。");
  const label = {
    economy: tr("不召开评审会，精简交接和总结"),
    balanced: tr("按需全员评审，沿用项目设置"),
    quality: tr("新计划默认全员评审，保留更多上下文"),
  }[mode];
  return label + ' · ' + (rounds ? tr("最多修复 ") + rounds + tr(" 轮") : tr("不自动修复"));
}

function range(pair: Forecast['calls'], format: (n: number) => string) {
  const a = format(pair[0]),
    b = format(pair[1]);
  return a === b ? a : a + '–' + b;
}
export function PlanForecast({
  estimate,
  config,
  taskCount,
}: {
  estimate: Forecast;
  config: HubConfig;
  taskCount: number;
}) {
  const usage = useUsage();
  if (!usage) return null;
  const { report, settings, show, error } = usage;
  const left = report && settings.dailyLimit ? Math.max(0, settings.dailyLimit - report.today) : undefined;
  return (
    <section aria-label={tr("计划用量预估")} className="px-4 mt-1 mb-1 text-xs">
      <div className="flex gap-x-4 gap-y-2 items-center flex-wrap justify-between">
        <ModePicker />
        <button className="flex gap-1 items-center text-ink-secondary hover:text-ink cursor-pointer" onClick={show}>
          {!report
            ? tr("读取项目预算")
            : report.settingsInvalid
              ? tr("重新设置预算")
              : left !== undefined
                ? tr("今日还可调用 ") + left + tr(" 次")
                : tr("项目预算不限")}{' '}
          <Settings2 size={13} />
        </button>
      </div>
      <p className="mt-1.5 text-ink-muted">{modeNote(config)}</p>
      <div className="mt-2 flex items-center gap-x-4 gap-y-1.5 flex-wrap text-ink-secondary tabular-nums">
        <span className="inline-flex items-center gap-1">
          <Repeat2 size={13} />
          {tr("预计 ")}{range(estimate.calls, number)}{tr(" 次调用")}
        </span>
        <span className="inline-flex items-center gap-1">
          <Clock3 size={13} />
          {estimate.duration
            ? tr("约 ") + range(estimate.duration, (ms) => String(Math.max(1, Math.ceil(ms / 60000)))) + tr(" 分钟")
            : tr("时长待积累")}
        </span>
        <span className="inline-flex items-center gap-1">
          <Coins size={13} />
          {estimate.tokens ? tr("约 ") + range(estimate.tokens, number) + ' Token' : tr("Token 样本不足")}
        </span>
      </div>
      <p className="mt-1 text-[11px] text-ink-muted">
        {tr("只参考近 30 天同一成员和模型的新任务，至少需要 3 个同类样本。时长与 Token 不含等待、额外复核和修复。")}
      </p>
      {left !== undefined && left < estimate.calls[1] && (
        <p className="mt-1 text-warn" role="alert">
          {left < taskCount ? tr("剩余次数不足以执行全部任务，请先调整预算。") : tr("部分复核或总结可能因预算不足而跳过。")}
        </p>
      )}
      {error && (
        <p className="mt-1 text-err" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

type Tab = 'detail' | 'stage' | 'agent' | 'task' | 'project';
const tabs: Record<Tab, string> = { get stage() { return tr("阶段占比"); }, get detail() { return tr("调用明细"); }, get agent() { return tr("成员"); }, get task() { return tr("任务与阶段"); }, get project() { return tr("全部项目"); } };

function StageUsage({ records }: { records: UsageRecord[] }) {
  return (
    <>
      <p className="text-[11px] text-ink-muted mb-1">
        {tr("仅计算已报告的 Token。每次调用只计入一个阶段，交接后的重试归入重试。")}
      </p>
      <div>
        {usageStages(records).map(({ stage, calls, reported, tokens, share }) => (
          <div key={stage} className="grid grid-cols-[108px_1fr_58px_58px_128px] gap-2 items-center py-2 text-xs tabular-nums">
            <div className="font-medium">
              {kinds[stage]}
              {calls > reported && <p className="text-[10px] text-ink-muted">{calls - reported}{tr(" 次未报告")}</p>}
            </div>
            <div className="bg-hover rounded-full overflow-hidden h-1.5">
              {share !== undefined && <div className="rounded-full h-full bg-activity" style={{ width: 100 * share + '%' }} />}
            </div>
            <span className="text-right font-medium">
              {share === undefined ? '—' : share > 0 && share < 0.001 ? '<0.1%' : (100 * share).toFixed(1) + '%'}
            </span>
            <span className="text-right text-ink-secondary">{calls}{tr(" 次")}</span>
            <span className="text-right font-medium">{tokens === undefined ? tr("未报告") : number(tokens) + ' Token'}</span>
          </div>
        ))}
      </div>
    </>
  );
}

function Statistics({
  tab, setTab,
  records,
  projects,
  dir,
}: {
  records: UsageRecord[];
  tab: Tab;
  setTab: (tab: Tab) => void;
  projects: UsageReport['projects'];
  dir: string;
}) {
  const groups = new Map<string, UsageRecord[]>();
  for (const r of tab === 'agent' || tab === 'task' ? records : []) {
    const key = tab === 'agent' ? r.agent : r.kind === 'task' ? [r.runId, r.taskId].join('/') : r.kind;
    const rows = groups.get(key) ?? [];
    rows.push(r);
    groups.set(key, rows);
  }
  const rows =
    tab === 'project'
      ? projects.map((p) => ({
          ...p,
          id: p.path,
          name: (p.path.split(/[\\/]/).pop() || p.path) + (p.path === dir ? tr(" · 当前") : ''),
          detail: p.path,
          color: 'var(--status-active)',
        }))
      : Array.from(groups, ([id, items]) => {
          const r = items[0],
            agent = agentMeta(r.agent);
          const task = r.taskType ? TASK_TYPE_LABELS[r.taskType].label : tr("任务");
          const retries = items.filter((r) => r.retry).length;
          const detail = tab === 'agent' ? r.agent : r.kind === 'task' ? (r.runId ?? '') : '';
          return {
            id,
            ...usageTotals(items),
            name: tab === 'agent' ? agent.shortName : r.kind === 'task' ? task + ' · ' + r.taskId : kinds[r.kind],
            detail: detail + (retries ? tr(" · 重试 ") + retries + tr(" 次") : ''),
            color: tab === 'agent' ? 'var(--agent-' + agent.color + ')' : 'var(--status-active)',
          };
        });
  rows.sort((a, b) => (b.tokens ?? -1) - (a.tokens ?? -1) || b.calls - a.calls);
  const max = Math.max(1, rows[0]?.tokens ?? 0);
  return (
    <div>
      <div className="flex justify-between gap-2 items-center mb-2">
        <div className="flex gap-4">
          {(Object.keys(tabs) as Tab[]).map((k) => (
            <button
              key={k}
              aria-pressed={tab === k}
              onClick={() => setTab(k)}
              className={
                'py-1 cursor-pointer ' + (k === tab ? 'font-semibold text-ink' : 'text-ink-muted hover:text-ink')
              }
            >
              {tabs[k]}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-ink-muted">{tab==='detail'?tr("最近调用优先"):tr("按已报告 Token 排序")}</span>
      </div>
      <div className={tab==='detail'?'max-h-80 overflow-auto':'max-h-48 overflow-auto'}>
        {tab==='detail' ? <UsageDetail records={records} kinds={kinds}/> : tab === 'stage' && records.length ? (
          <StageUsage records={records} />
        ) : rows.length ? (
          rows.map((r) => (
            <div
              key={r.id}
              title={r.detail}
              className="grid grid-cols-[minmax(120px,1fr)_1fr_64px_98px] gap-3 items-center py-2 text-xs"
            >
              <div className="min-w-0">
                <p className="truncate font-medium">{r.name}</p>
                {r.detail && (tab !== 'agent' || r.detail.includes('重试')) && (
                  <p className="truncate text-[10px] text-ink-muted">{r.detail}</p>
                )}
              </div>
              <div className="bg-hover rounded-full overflow-hidden h-1.5">
                {r.tokens !== undefined && (
                  <div
                    className="rounded-full h-full"
                    style={{ width: (100 * r.tokens) / max + '%', background: r.color }}
                  />
                )}
              </div>
              <span className="text-right tabular-nums text-ink-secondary">{r.calls}{tr(" 次")}</span>
              <span className="text-right tabular-nums font-medium">
                {number(r.tokens)}
                {r.reported < r.calls && r.reported > 0 ? ' *' : ''}
              </span>
            </div>
          ))
        ) : (
          <div className="bg-canvas rounded-xl px-4 py-5 text-center text-ink-muted text-xs">
            {tr("所选时段暂无调用记录")}
          </div>
        )}
      </div>
    </div>
  );
}

function AlertSetting() {
  const {settings,save,saving,report}=useUsage()!;
  const [value,write]=useState(settings.tokenAlert ? String(settings.tokenAlert) : '');
  const valid=/^\d*$/.test(value) && validAlert(Number(value));
  const locked=!valid || !!report?.settingsInvalid || saving || Number(value)===(settings.tokenAlert ?? 0);
  return <form className="space-y-1.5" onSubmit={e=>{
    e.preventDefault();
    if (!locked) void save({tokenAlert:Number(value)});
  }}>
    <div className="flex items-center gap-2">
      <label className="flex-1 font-medium" htmlFor="delegation-token-alert">{tr("新委托默认 Token 提醒")}</label>
      <input id="delegation-token-alert" value={value} aria-invalid={!valid} inputMode="numeric" placeholder={tr("关闭")}
        disabled={saving || report?.settingsInvalid} className="bg-canvas rounded-lg w-32 border border-line px-2 py-1.5 text-xs"
        onChange={e=>write(e.target.value)}/>
      <Button type="submit" size="sm" disabled={locked}>{tr("保存提醒")}</Button>
    </div>
    {!valid && <p role="alert" className="text-xs text-err">{tr("请输入不超过 10 亿的非负整数。")}</p>}
    <p className="text-[11px] text-ink-muted">{tr("留空或填 0 关闭。")}{tr(alertNote)}</p>
  </form>;
}

function Budget({ config }: { config: HubConfig }) {
  const { settings, report, save, saving, busy } = useUsage()!;
  const [value, setValue] = useState(settings.dailyLimit ? String(settings.dailyLimit) : '');
  const valid = !value || (/^[1-9]\d{0,4}$/.test(value) && Number(value) <= 10000);
  const left = settings.dailyLimit ? Math.max(0, settings.dailyLimit - report!.today) : undefined;
  return (
    <section className="border-t border-line pt-4 space-y-3">
      <div className="flex flex-wrap justify-between gap-3 items-center">
        <div className="min-w-[170px] flex-1">
          <div className="font-medium">{tr("项目工作模式")}</div>
          <p className="text-[11px] text-ink-muted mt-1">
            {busy ? tr("执行结束后可更改模式，预算可随时调整。") : modeNote(config)}
          </p>
        </div>
        <ModePicker />
      </div>
      {report?.settingsInvalid && (
        <p role="alert" className="text-warn text-xs">
          {tr("设置文件损坏，已暂停新调用。请重新输入每日上限并保存，留空保存将取消上限。工作模式会重置为均衡。")}
        </p>
      )}
      {settings.mode === 'economy' && (
        <label className="flex justify-between items-center text-xs gap-3">
          <span>{tr("短文案、数据及综合任务的优先成员")}</span>
          <select
            className="p-1.5 bg-hover text-ink rounded-lg max-w-48"
            disabled={busy || saving}
            value={settings.lightAgent && config.enabledAgents.includes(settings.lightAgent) ? settings.lightAgent : ''}
            onChange={(e) => void save({ lightAgent: (e.target.value || undefined) as AgentId | undefined })}
          >
            <option value="">{tr("沿用任务分配")}</option>
            {config.enabledAgents
              .filter((id) => supportsRole(id, 'worker'))
              .map((id) => (
                <option key={id} value={id}>
                  {agentMeta(id).shortName}
                </option>
              ))}
          </select>
        </label>
      )}
      <form
        className="flex gap-2 items-center"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void save({ dailyLimit: Number(value) });
        }}
      >
        <label htmlFor="daily-budget" className="flex-1">
          <span className="font-medium">{tr("每日调用上限")}</span>
          <p className="text-[11px] text-ink-muted mt-1">
            {tr("今天已用 ")}{report!.today}{tr(" 次 · ")}{left === undefined ? tr("未限制") : tr("还可用 ") + left + tr(" 次")}{tr(" · 本地零点重置")}
          </p>
        </label>
        <input
          id="daily-budget"
          className="bg-canvas rounded-lg w-24 border border-line px-2 py-1.5 text-xs"
          value={value}
          inputMode="numeric"
          placeholder={tr("不限")}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={!valid}
        />
        <Button
          size="sm"
          type="submit"
          variant="primary"
          disabled={!valid || saving || (!report?.settingsInvalid && Number(value) === settings.dailyLimit)}
        >
          {tr("保存预算")}
        </Button>
      </form>
      {!valid && (
        <p className="text-err text-xs" role="alert">
          {tr("请输入 1 到 10000 的整数，留空取消限制。")}
        </p>
      )}
      <label className="flex items-start gap-2 text-xs leading-relaxed">
        <input type="checkbox" className="mt-1" checked={!!settings.localReport} disabled={busy || saving || !!report?.settingsInvalid}
          onChange={event=>void save({localReport:event.target.checked})}/>
        <span><span className="font-medium">{tr("单项计划通过后直接显示报告")}</span>
          <span className="block text-ink-muted">{tr("仅在单项任务顺利完成且所有检查均通过时，省去单独的模型总结。保留验收和采纳步骤。")}</span>
        </span>
      </label>
      <LeadModePicker value={settings.leadMode??'smart'} onChange={v=>void save({leadMode:v})}
        disabled={busy || saving || !report || report.settingsInvalid}/>
      <AlertSetting key={settings.tokenAlert ?? 0}/>
    </section>
  );
}

function UsageDialog({
  tab, setTab,
  name,
  dir,
  config,
  period,
  select,
  refresh,
  close,
}: {
  name: string;
  dir: string;
  config: HubConfig;
  tab: Tab;
  setTab: (tab: Tab) => void;
  period: UsagePeriod;
  select: (p: UsagePeriod) => void;
  refresh: () => void;
  close: () => void;
}) {
  const { report, settings, error } = useUsage()!;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const rows = report?.records.filter((r) => r.start >= periodStart(period)) ?? [];
  const inFlight = rows.filter(r => r.inFlight).length;
  const totals = usageTotals(rows);
  const retries = usageTotals(rows.filter((r) => r.retry));
  const top = usageStages(rows)[0];
  const detailed = rows.filter(hasDetails).length;
  const repeated = usageTotals(repeatedTasks(rows));
  const handoffs = rows.filter((r) => r.handoff && !r.retry).length;
  return (
    <dialog
      aria-labelledby="usage-title"
      ref={dialog}
      onCancel={close}
      className="app-no-drag m-auto w-[640px] max-w-[94vw] max-h-[90vh] overflow-y-auto rounded-2xl px-6 py-5 text-ink text-[13px] bg-surface border border-line backdrop:bg-black/25 shadow-2xl"
    >
      <div className="flex gap-3 items-center">
        <h2 id="usage-title" className="font-semibold text-base shrink-0">
          {tr("用量中心")}
        </h2>
        <span className="truncate text-ink-muted mr-auto">{name}</span>
        <button
          className="text-ink-muted hover:text-ink p-1 cursor-pointer"
          onClick={refresh}
          title={tr("刷新用量")}
          aria-label={tr("刷新用量")}
        >
          <RefreshCw size={14} />
        </button>
        <button className="text-ink-muted hover:text-ink p-1 cursor-pointer" onClick={close} aria-label={tr("关闭用量中心")}>
          <X size={18} />
        </button>
      </div>
      <div className="flex gap-2 items-center my-4">
        {(Object.keys(periods) as UsagePeriod[]).map((k) => (
          <button
            key={k}
            aria-pressed={k === period}
            onClick={() => select(k)}
            className={
              'cursor-pointer rounded-lg text-xs px-3 py-1.5 ' +
              (k === period ? 'bg-active text-ink font-medium' : 'text-ink-secondary hover:bg-hover')
            }
          >
            {periods[k]}
          </button>
        ))}
        <span className="text-[11px] text-ink-muted ml-auto">{tr("本机记录 · ")}{modes[settings.mode]}{tr("模式")}</span>
      </div>
      {error && (
        <p role="alert" className="text-err py-2">
          {error}
        </p>
      )}
      {!report && !error && <p>{tr("正在读取本地用量…")}</p>}
      {report && (
        <div className="space-y-4">
          <div className="bg-canvas grid grid-cols-3 gap-2 rounded-xl py-4 px-5 tabular-nums">
            {[
              [tr("项目调用"), number(totals.calls), inFlight ? inFlight + tr(" 次调用中，结束后更新") : tr("其中 ") + handoffs + tr(" 次交接调用")],
              [tr("已报告 Token"), totals.tokens===undefined?tr("未报告"):number(totals.tokens), totals.reported + ' / ' + totals.calls + tr(" 次有数据")],
              [
                tr("重试调用"),
                number(retries.calls),
                retries.calls ? tr("已报告 ") + number(retries.tokens) + ' Token' : tr("未发生重试"),
              ],
            ].map(([title, value, sub]) => (
              <div key={title}>
                <div className="text-xs text-ink-secondary">{title}</div>
                <div className="font-semibold text-[22px] tracking-tight my-0.5 break-all">{value}</div>
                <div className="text-[11px] text-ink-muted">{sub}</div>
              </div>
            ))}
          </div>
          {!!rows.length && <p className="flex flex-wrap gap-x-4 text-xs text-ink-secondary tabular-nums">
            {top?.tokens ? <span>{tr("已报告用量最高　")}<strong className="text-ink">{kinds[top.stage]}</strong> · {number(top.tokens)} Token</span> :
              <span>{tr("暂无可比较的用量")}</span>}
            <span>{tr("有分项数据 ")}{detailed} / {rows.length}{tr(" 次")}</span>
          </p>}
          <InputSeries records={rows} period={period}/>
          <Statistics tab={tab} setTab={setTab} key={dir} dir={dir} projects={report.projects} records={rows} />
          {repeated.calls > 0 && (
            <p className="text-[11px] text-ink-muted">
              {tr("同一任务追加调用 ")}{repeated.calls}{tr(" 次 · 已报告 ")}{number(repeated.tokens)}{' '}
              {tr("Token。包含重试、交接或协助后续做，已计入总量。")}
            </p>
          )}
          {report.incomplete && (
            <p role="alert" className="text-warn text-xs">
              {tr("部分记录暂时无法读取，统计可能不完整。")}
            </p>
          )}
          <Budget config={applyUsageSettings(config, settings)} />
          <p className="text-[11px] leading-relaxed text-ink-muted">
            {tr("每次派发计 1 次。Hub 工具验证和执行按模型请求逐轮计数，达到上限后不再发起下一轮。普通连接测试、额度查询和独立媒体 API 不计入。Token")}
            {rows.some(row=>row.tokenUsage?.scope==='unknown') && <span className="text-warn">{tr("部分原始报告范围不明，可能含此前用量。 ")}</span>}
            {tr("仅合计成员返回的数据，* 表示部分有数据，— 表示未报告或无法计算占比。订阅额度见侧栏。")}
          </p>
        </div>
      )}
    </dialog>
  );
}
