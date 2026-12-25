import { tr } from '../i18n/index.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Plus, UsersRound, X } from 'lucide-react';
import {
  AGENT_IDS,
  TASK_TYPES,
  isLocalAgent,
  isProvider,
  memberId,
  modelSettings,
  providerId,
  roster,
  supportsRole,
  type ProviderId,
  type AgentId,
  type AgentSnapshot,
  type ConfigSnapshot,
  type TeamSettings,
} from '../shared/types';
import { agentDisplay, agentMeta, TASK_TYPE_LABELS } from '../shared/routing';
import { useUsage } from './UsageControls';
import { AgentDot } from './ui/Icons';
import { Button } from './ui/Button';
import { EngineBadge, EnginePanel } from './engines/EnginePanel';
import { canExecute, engineAction, memberEngine, teamSignature, type ChangeEngine, type EngineMap } from './engines/model';

export function projectSettings(snapshot: ConfigSnapshot): TeamSettings {
  const { lead, reviewer, enabledAgents, concurrency, parallelWorkers, compactContext, review } = snapshot.effective;
  return {
    lead,
    reviewer,
    enabledAgents,
    concurrency,
    parallelWorkers,
    compactContext,
    review,
    agents: snapshot.team?.agents,
    routing: snapshot.team?.routing,
  };
}

export function TeamButton({ lead, highlighted, onClick }: {
  lead: AgentId;
  highlighted?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      data-highlighted={highlighted ? 'true' : undefined}
      className={`app-no-drag flex items-center gap-1.5 rounded-lg text-xs px-2.5 h-7 whitespace-nowrap cursor-pointer transition-all ${
        highlighted
          ? 'bg-hover text-ink ring-2 ring-line-strong team-picker-highlight'
          : 'text-ink-secondary hover:bg-hover hover:text-ink'
      }`}
      title={tr("项目团队 · ") + agentDisplay(lead).shortName + tr(" 负责")}
      onClick={onClick}
    >
      <UsersRound size={14} />{tr(" 团队")}
    </button>
  );
}

export function TeamPicker({
  snapshot,
  statuses,
  busy,
  save,
  openSignal = 0,
  highlighted = false,
  onOpen,
  engines,
  onHubEngine,
}: {
  snapshot: ConfigSnapshot;
  statuses: AgentSnapshot[];
  busy: boolean;
  save: (team: TeamSettings | null) => Promise<void>;
  openSignal?: number;
  highlighted?: boolean;
  onOpen?: () => void;
  engines?: EngineMap;
  onHubEngine?: ChangeEngine;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  const handledSignal = useRef(openSignal);
  const saved = projectSettings(snapshot);
  const [edits, setDraft] = useState<TeamSettings>();
  const draft = edits ?? saved;
  const [pending, setPending] = useState<{ id: AgentId; enabling: boolean }>();
  const changing = useRef(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const config = snapshot.effective;
  const [adding, setAdding] = useState(false);
  const [source, setSource] = useState<ProviderId>(AGENT_IDS[0]);
  const [label, setLabel] = useState('');
  const members = roster(draft.enabledAgents, draft.agents);
  const disabledProviders = new Set(statuses.filter(s => s.disabled).map(s => providerId(s.id)));
  const accountDisabled = (id: AgentId) => disabledProviders.has(providerId(id));
  const optionLabel = (id: AgentId) => agentDisplay(id).name + (accountDisabled(id) ? tr(" · 账号已关闭") : '');
  const statusFor = (id: AgentId) => statuses.find(s => s.id === id) ?? statuses.find(s => s.id === providerId(id));
  const connected = (id: AgentId) => {
    const s = statusFor(id);
    // Local aliases can reference a different model from the provider's default.
    return !accountDisabled(id) && s?.installed && s.auth === 'ok' && (!isLocalAgent(id) || s.id === id);
  };
  const localOnly = useUsage()?.settings.mode === 'local-only' || config.workMode === 'local-only';
  const showLeadOptions = !localOnly && accountDisabled(saved.lead);
  const connectedLeads = showLeadOptions ? draft.enabledAgents.filter(id => supportsRole(id, 'lead') && connected(id)) : [];
  const dirty = (adding && !!label.trim()) || (!!edits && teamSignature(draft) !== teamSignature(saved));
  const locked = busy || saving || !!pending;
  const workers = draft.enabledAgents.filter(id => canExecute(id, engines));
  const hasHub = workers.some(id => memberEngine(id, engines).kind === 'hub');
  const invalidRoute = TASK_TYPES.some(type => {
    const id = draft.routing?.[type];
    return id && !workers.includes(id);
  });
  const changeEngine = async (id: AgentId) => {
    const action = engineAction(id, saved, engines);
    if (!action || !onHubEngine || !draft.enabledAgents.includes(id) || changing.current || locked || dirty) return;
    changing.current = true;
    setPending({ id, enabling: action === 'enable' });
    setError('');
    // Only the parent's refreshed snapshot and engine map can confer execution rights.
    setDraft(undefined);
    try {
      await onHubEngine(id, action === 'enable');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      changing.current = false;
      setPending(undefined);
    }
  };
  const addMember = () => {
    try {
      const id = memberId(source, label);
      if (members.some((m) => agentMeta(m).shortName.toLowerCase() === agentMeta(id).shortName.toLowerCase()))
        throw new Error(tr("成员名称已存在，请使用其他名称。"));
      if (members.length >= 24) throw new Error(tr("一个项目最多可设置 24 个成员。"));
      setDraft({ ...draft, enabledAgents: [...draft.enabledAgents, id], agents: { ...draft.agents, [id]: {} } });
      setError('');
      setLabel('');
      setAdding(false);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  // A native close event is queued until the next frame. A quick reopen
  // must not be swallowed by the previous dialog's pending event.
  const closeModal = () => {
    dialog.current?.close();
    setOpen(false);
  };
  const apply = async (team: TeamSettings | null) => {
    if (locked || changing.current || (team && invalidRoute)) return;
    setSaving(true);
    setError('');
    try {
      await save(team);
      closeModal();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const toggle = (id: AgentId, remove = false) => {
    if (showLeadOptions && id === draft.lead) {
      setError(tr("请先选择其他负责人，再移除当前负责人。"));
      return;
    }
    const enabled = draft.enabledAgents.includes(id);
    const next = members.filter((a) => (a === id ? !enabled && !remove : draft.enabledAgents.includes(a)));
    if (!next.length) {
      setError(tr("请至少保留一个启用的成员。"));
      return;
    }
    const agents = { ...draft.agents };
    if (remove) delete agents[id];
    else if (!isProvider(id)) agents[id] ??= {};
    const routing = { ...draft.routing };
    for (const type of TASK_TYPES) if (routing[type] === id && !next.includes(id)) delete routing[type];
    setError('');
    setDraft({
      ...draft,
      agents,
      routing,
      enabledAgents: next as TeamSettings['enabledAgents'],
      lead: next.includes(draft.lead) ? draft.lead : next[0],
      reviewer: next.includes(draft.reviewer) ? draft.reviewer : next[0],
    });
  };
  const openModal = () => {
    setDraft(undefined);
    setAdding(false);
    setLabel('');
    setSource(providerId(config.lead));
    setError('');
    onOpen?.();
    setOpen(true);
  };
  useEffect(() => {
    if (openSignal && openSignal !== handledSignal.current) {
      handledSignal.current = openSignal;
      openModal();
    }
  }, [openSignal]);
  return (
    <>
      <TeamButton lead={config.lead} highlighted={highlighted} onClick={openModal} />
      {open && <dialog
        ref={dialog}
        onClose={(e) => { if (e.currentTarget === dialog.current && !e.currentTarget.open) setOpen(false); }}
        aria-label={tr("项目团队")}
        className="app-no-drag m-auto w-[540px] max-w-[94vw] max-h-[90vh] overflow-y-auto rounded-2xl px-5 pt-5 text-ink text-[13px] bg-surface border border-line backdrop:bg-black/25 shadow-2xl"
      >
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-base font-semibold">{tr("项目团队")}</h2>
          <button
            aria-label={tr("关闭项目团队")}
            onClick={closeModal}
            className="p-1 hover:bg-hover rounded-md cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>
        <p className="text-ink-muted text-xs mb-4">{tr("只在本机为当前项目保存。切换负责人会保留对话记录。")}</p>
        {draft.enabledAgents.some((id) => agentMeta(id).connection === 'api') && (
          <p className="mb-3 text-xs text-warn leading-5">{tr("API 成员会将对话和项目上下文发送至对应服务，测试与调用可能单独计费。")}</p>
        )}
        {draft.enabledAgents.some((id) => providerId(id) === 'dsh') && (
          <p className="mb-3 bg-hover rounded-lg p-2.5 text-xs text-ink-secondary">
            {tr("DSH 按 DeepSeek API 用量单独计费，包括自动分配与全员评审。")}
          </p>
        )}
        <fieldset disabled={locked} className="min-w-0 space-y-4 disabled:opacity-65">
          {showLeadOptions && (
            <div className="rounded-xl bg-hover p-3 text-xs space-y-2">
              <p className="text-warn">{agentMeta(saved.lead).name}{tr(" 账号已关闭")}</p>
              {connectedLeads.length ? (
                <>
                  <p>{tr("选择已连接的负责人，再点「保存团队」生效。")}</p>
                  <div role="group" aria-label={tr("已连接的负责人")} className="flex flex-wrap gap-2">
                    {connectedLeads.map(id => (
                      <Button key={id} type="button" size="sm" aria-pressed={draft.lead === id}
                        variant={draft.lead === id ? 'primary' : 'secondary'}
                        onClick={() => {
                          setDraft({ ...draft, lead: id });
                          setError('');
                        }}>
                        {agentDisplay(id).name}
                      </Button>
                    ))}
                  </div>
                </>
              ) : (
                <p>{tr("团队中暂无已连接的负责人。请在下方勾选已连接的成员，或先到「模型与连接」连接账号。")}</p>
              )}
            </div>
          )}
          {engines && onHubEngine && (
            <EnginePanel engines={engines} saved={saved} enabled={draft.enabledAgents}
              dirty={dirty} pending={pending} change={id => void changeEngine(id)}/>
          )}
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium">{draft.enabledAgents.length === 1 ? tr("已启用 1 位成员") : tr("已启用 {0} 位成员", draft.enabledAgents.length)}</span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                if (adding) setLabel('');
                setAdding(!adding);
                setError('');
              }}
            >
              {adding ? <><X size={14}/>{tr(" 取消添加")}</> : <><Plus size={14}/>{tr(" 添加成员")}</>}
            </Button>
          </div>
          {adding && (
            <div className="rounded-xl bg-hover p-3">
              <div className="flex gap-2 items-center">
                <select
                  aria-label={tr("使用账号")}
                  value={source}
                  onChange={(e) => setSource(e.target.value as ProviderId)}
                  className="max-w-36 bg-surface border border-line rounded-lg p-2"
                >
                  {AGENT_IDS.map((id) => (
                    <option value={id} key={id}>
                      {optionLabel(id)}
                    </option>
                  ))}
                </select>
                <input
                  autoFocus
                  aria-label={tr("成员名称")}
                  placeholder={tr("成员名，例如后端工程师")}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      addMember();
                    }
                  }}
                  className="min-w-0 flex-1 bg-surface border border-line rounded-lg px-2.5 py-2"
                />
                <Button variant="secondary" disabled={!label.trim()} size="sm" onClick={addMember}>
                  {tr("添加")}
                </Button>
              </div>
              <p className="mt-2 text-[11px] text-ink-muted">
                {tr("共用 ")}{agentDisplay(source).name}{tr(" 的登录和额度。保存后可在对话框下方单独选择模型。")}
              </p>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            {members.map((id) => {
              const selected = draft.enabledAgents.includes(id);
              const disabled = accountDisabled(id);
              const s = statusFor(id);
              const custom = !isProvider(id);
              const engine = engines && memberEngine(id, engines);
              return (
                <div className="min-w-0 relative" key={id}>
                  <button
                    title={agentDisplay(id).name}
                    aria-pressed={selected}
                    onClick={() => toggle(id)}
                    disabled={selected && draft.enabledAgents.length === 1}
                    className={
                      'w-full text-left p-3 rounded-xl border cursor-pointer transition-colors ' +
                      (selected ? 'bg-canvas border-line-strong' : 'border-line opacity-60')
                    }
                  >
                    <div
                      className={'flex items-center gap-1.5 font-medium mb-1 ' + (custom && !selected ? 'pr-4' : '')}
                    >
                      <AgentDot agent={id} size="sm" />
                      <span className="truncate">{agentDisplay(id).shortName}</span>
                      {engines && <EngineBadge id={id} engines={engines}/>}
                      {selected && <Check size={14} className={'ml-auto shrink-0 text-ok ' + (custom ? 'mr-4' : '')} />}
                    </div>
                    <div className="text-[11px] text-ink-muted truncate">
                      {custom && agentDisplay(providerId(id)).shortName + ' · '}
                      {showLeadOptions && !selected && connected(id) && tr("已连接 · ")}
                      {disabled ? <span className="text-warn">{tr("账号已关闭")}</span> : !selected
                        ? (providerId(id) === 'dsh' || agentMeta(id).connection === 'api')
                          ? tr("未启用 · API 单独计费")
                          : tr("未启用")
                        : !s?.installed
                          ? agentMeta(id).connection ? tr("请先连接") : tr("未安装")
                          : s.auth === 'missing'
                            ? agentMeta(id).connection ? tr("尚未连接") : tr("未登录")
                            : engine?.model || modelSettings(config.agents, id).model || (agentMeta(id).connection ? tr("连接默认模型") : tr("CLI 默认模型"))}
                    </div>
                    {selected && !disabled && s?.pingTarget && s.auth === 'ok' && (
                      <div className="text-[11px] text-ink-secondary mt-0.5 truncate">
                        {s.pingPassed && s.pingTarget === id
                          ? tr("已验证 · ") + (s.pingModel || modelSettings(config.agents, id).model || tr("默认模型"))
                          : tr("账号可用 · 此成员未单独验证")}
                      </div>
                    )}
                    {!engines && !supportsRole(id, 'worker') && (
                      <div className="text-[11px] text-ink-secondary mt-0.5">{tr("只读 · 规划与评审")}</div>
                    )}
                    {selected && !disabled && engine?.reason && engine.kind !== 'candidate' && engine.kind !== 'hub' && (
                      <div className="text-[11px] text-ink-secondary mt-0.5 break-all line-clamp-2" title={engine.reason}>
                        {engine.reason}
                      </div>
                    )}
                  </button>
                  {custom && (
                    <button
                      type="button"
                      aria-label={tr("移除成员 ") + agentMeta(id).shortName}
                      title={tr("移除成员，保留历史记录")}
                      onClick={() => toggle(id, true)}
                      className="absolute right-1.5 top-2 rounded-md p-1 text-ink-muted hover:bg-active hover:text-ink cursor-pointer"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-3">
            {(['lead', 'reviewer'] as const).map((role) => (
              <label key={role} className="space-y-1.5">
                <span className="block text-xs text-ink-secondary">
                  {role === 'lead' ? tr("负责人 · Lead") : tr("交付总结")}
                </span>
                <select
                  value={role === 'reviewer' && !draft.review ? '' : draft[role]}
                  onChange={(e) => {
                    const value = e.target.value as AgentId;
                    setError('');
                    setDraft({
                      ...draft,
                      [role]: value || draft.lead,
                      review: role === 'reviewer' ? !!value : draft.review,
                    });
                  }}
                  className="w-full bg-canvas border border-line rounded-lg p-2"
                >
                  {draft.enabledAgents
                    .filter((id) => supportsRole(id, role === 'lead' ? 'lead' : 'review'))
                    .map((id) => (
                      <option key={id} value={id} disabled={accountDisabled(id)}>
                        {optionLabel(id)}
                      </option>
                    ))}
                  {role === 'reviewer' && <option value="">{tr("关闭模型总结")}</option>}
                </select>
              </label>
            ))}
          </div>
          {(members.some(id => !isProvider(id)) || invalidRoute || hasHub) && (
            <details className="rounded-xl bg-hover px-3 py-2.5">
              <summary className="cursor-pointer text-xs font-medium">
                {tr("按任务类型指定优先成员")}
                {Object.keys(draft.routing ?? {}).length
                  ? tr(" · 已设置 ") + Object.keys(draft.routing ?? {}).length + tr(" 项")
                  : ''}
              </summary>
              <p className="mt-2 text-xs text-ink-muted">
                {tr("仅影响当前项目。执行前仍可在计划卡上调整分工。")}
                {hasHub && workers.some(id => supportsRole(id, 'worker')) &&
                  tr("混合团队默认使用原生引擎。需要 Hub 执行时，请指定对应成员。")}
              </p>
              <div className="grid grid-cols-2 gap-2 pt-3">
                {TASK_TYPES.map((type) => (
                  <label className="flex gap-2 items-center min-w-0 text-xs" key={type}>
                    <span className="shrink-0">{TASK_TYPE_LABELS[type].label}</span>
                    <select
                      className="flex-1 min-w-0 bg-surface border border-line rounded-lg p-1.5 truncate"
                      aria-label={TASK_TYPE_LABELS[type].label + tr("优先成员")}
                      value={draft.routing?.[type] ?? ''}
                      onChange={(e) => {
                        const routing = { ...draft.routing };
                        if (e.target.value) routing[type] = e.target.value as AgentId;
                        else delete routing[type];
                        setDraft({ ...draft, routing });
                      }}
                    >
                      <option value="">{tr("跟随配置")}</option>
                      {draft.routing?.[type] && !workers.includes(draft.routing[type]) && (
                        <option disabled value={draft.routing[type]}>{agentMeta(draft.routing[type]).name}{tr(" · 不可执行")}</option>
                      )}
                      {workers.map((id) => (
                        <option value={id} key={id}>
                          {optionLabel(id)}{memberEngine(id, engines).kind === 'hub' ? ' · Hub' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </details>
          )}
          <div className="rounded-xl border border-line divide-y divide-line px-3">
            <label className="flex items-center justify-between py-2.5">
              {tr("同时执行上限")}
              <select
                className="bg-hover rounded-md p-1"
                value={draft.concurrency}
                onChange={(e) => setDraft({ ...draft, concurrency: Number(e.target.value) })}
              >
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={n}>
                    {n}{tr(" 项")}
                  </option>
                ))}
              </select>
            </label>
            {(['parallelWorkers', 'compactContext'] as const).map((key) => (
              <label key={key} className="flex items-center gap-3 py-3">
                <span className="flex-1">
                  {key === 'parallelWorkers' ? tr("优先使用同模型子代理") : tr("精简上下文")}
                  <span className="block text-[11px] text-ink-muted mt-1">
                    {key === 'parallelWorkers'
                      ? tr("同批分给同一模型的任务独立运行，共用该账号额度。")
                      : tr("按依赖传递交接摘要，缩短历史和项目说明，保留完整日志。")}
                  </span>
                </span>
                <input
                  className="size-4"
                  type="checkbox"
                  checked={draft[key]}
                  onChange={() => setDraft({ ...draft, [key]: !draft[key] })}
                />
              </label>
            ))}
          </div>
          <p className="text-xs text-ink-muted">
            {hasHub ? tr("额度用尽时，任务不会在原生引擎与 Hub 引擎之间自动转交。") : tr("额度用尽时，任务只会交接给已启用的其他账号。")}
          </p>
        </fieldset>
        <div className="sticky bottom-0 z-10 bg-surface flex flex-wrap items-center justify-end gap-2 mt-3 py-3 border-t border-line">
          {busy && <p className="text-warn text-xs w-full">{tr("当前任务结束后可修改团队。")}</p>}
          {(error || invalidRoute) && (
            <p role="alert" className="w-full text-err text-xs max-h-16 overflow-auto break-all">
              {error || tr("优先成员已不可执行，请在「按任务类型指定优先成员」中重新选择。")}
            </p>
          )}
          {snapshot.team && (
            <button
              disabled={locked}
              onClick={() => void apply(null)}
              title={tr("移除这个项目的本机团队和模型选择，重新使用配置文件")}
              className="mr-auto text-xs text-ink-muted hover:text-ink cursor-pointer"
            >
              {tr("恢复跟随配置")}
            </button>
          )}
          <Button size="sm" variant="secondary" onClick={closeModal}>
            {tr("取消")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={locked || invalidRoute || (adding && !!label.trim())}
            onClick={() => void apply(draft)}
          >
            {saving ? tr("保存中…") : tr("保存团队")}
          </Button>
        </div>
      </dialog>}
    </>
  );
}
