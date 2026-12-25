import { tr } from '../../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { Camera, Play, RotateCw, Square, Terminal } from 'lucide-react';
import type { RuntimeDetection, RuntimeStatus } from '../../shared/runtime';
import type { HubClient } from '../../shared/client';
import type { PreviewSource } from '../../shared/previews';
import type { DeliverablesProps } from '../../shared/artifacts';
import { CheckButton, ChecksPanel, supportsChecks } from '../checks';
import type { CheckClient } from '../../shared/checks';
import { DesktopChecks } from '../desktopChecks/DesktopChecks';
import { Button } from '../ui/Button';
import { failureMessage } from '../deliverables/model';
import { Panel, selectStyle } from '../deliverables/Panel';

const phases = {
  get checking() { return tr("检查环境中"); }, get confirming() { return tr("等待确认"); }, get starting() { return tr("启动中"); }, get running() { return tr("正在运行"); },
  get failed() { return tr("启动失败"); }, get stopping() { return tr("正在停止"); }, get stopped() { return tr("已停止"); }, get exited() { return tr("已退出"); },
};
type Props = Pick<DeliverablesProps, 'client' | 'onFeedback' | 'conversationId'> & {
  source: PreviewSource;
  close: () => void;
  onRepair?: (id: string) => void;
};

export function RuntimeConsole(props: Props) {
  return <RuntimeSession key={JSON.stringify([props.source.dir, props.source.runId, props.conversationId])} {...props}/>;
}

function RuntimeSession({ client, onFeedback, source, close, conversationId, onRepair }: Props) {
  const [options, setOptions] = useState<RuntimeDetection[]>([]);
  const [index, select] = useState(0);
  const current = options[index];
  const [state, set] = useState<RuntimeStatus>();
  const [busy, busyLabel] = useState(tr("检查环境中"));
  const [error, fail] = useState('');
  const quit = useRef(close);
  quit.current = close;
  const [attachLog, setAttachLog] = useState(false);
  const [logs, seeLogs] = useState(false);
  const [docs, showDocs] = useState(false);
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState('');
  const [enableDesktop, setEnableDesktop] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const electron = state?.kind === 'electron' && state.phase === 'running' && !state.web;
  const showDesktop = electron && inspecting;
  const [checks, setChecks] = useState(false);
  const checksClient = client as typeof client & CheckClient;
  const mount = useRef<HTMLDivElement>(null);
  const id = useRef('');
  const alive = useRef(true);
  const lock = useRef(false);
  const { dir, runId } = source;
  const active = !!state && !['failed', 'exited', 'stopped'].includes(state.phase);
  const visible = state?.web && state.phase === 'running' && !logs && (!busy || busy === '添加到草稿');
  const canCheck = !!page && visible && supportsChecks(checksClient);
  const checking = canCheck && checks;
  useEffect(() => {
    alive.current = true;
    let live = true;
    client.detectRuntime!({ dir, runId }).then(
      list => { if (live) { setOptions(list); select(Math.max(0, list.findIndex(d => !d.unavailable))); } },
      e => { if (live) fail(failureMessage(e)); },
    ).finally(() => { if (live) busyLabel(''); });
    return () => {
      live = false;
      alive.current = false;
      if (id.current) void client.stopRuntime?.(id.current).catch(() => {});
    };
  }, [client, dir, runId]);

  useEffect(() => {
    if (!active || !state || busy || !client.getRuntimeStatus) return;
    let live = true;
    let timer: number;
    async function poll(instance: string) {
      try {
        const status = await client.getRuntimeStatus!(instance);
        if (live && id.current === instance && status.id === instance) {
          if (['exited', 'failed', 'stopped'].includes(status.phase)) id.current = '';
          set(status);
        }
      } catch (e) {
        if (live) fail(failureMessage(e));
      }
      if (live) timer = window.setTimeout(() => void poll(instance), 1000);
    }
    timer = window.setTimeout(() => void poll(state.id), 700);
    return () => { live = false; clearTimeout(timer); };
  }, [client, active, state?.id, busy]);

  useEffect(() => {
    const el = mount.current;
    if (!visible || !el || !state || !client.showRuntime) return;
    let live = true;
    const token = crypto.randomUUID();
    const bounds = () => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    };
    const exit = (key: string, message: string) => {
      if (!live || key !== token) return;
      if (!message) { quit.current(); return; }
      fail(failureMessage(message));
      setAttachLog(false);
      seeLogs(true);
    };
    const off = (client as Pick<HubClient, 'onPageExit'>).onPageExit?.(exit);
    const resize = () => {
      if (live) void client.resizePage?.(token, bounds()).catch(e => exit(token, failureMessage(e)));
    };
    const observer = new ResizeObserver(resize);
    const hide = () => { void client.closePage?.(token).catch(() => {}); };
    void client.showRuntime(state.id, token, bounds(), docs).then(() => {
      if (!live) return hide();
      setPage(token);
      observer.observe(el);
      // A centered phone viewport can move without changing its own width.
      if (el.parentElement) observer.observe(el.parentElement);
      window.addEventListener('resize', resize);
    }, e => exit(token, failureMessage(e)));
    return () => {
      live = false;
      off?.();
      observer.disconnect();
      window.removeEventListener('resize', resize);
      setPage('');
      setChecks(false);
      hide();
    };
  }, [visible, client, docs, state?.id]);

  async function act(label: string, job: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    busyLabel(label);
    fail('');
    try { await job(); }
    catch (e) { fail(failureMessage(e)); }
    finally { lock.current = false; busyLabel(''); }
  }
  async function stop() {
    if (!id.current) return;
    setInspecting(false);
    const stopping = id.current;
    id.current = '';
    try { await client.stopRuntime!(stopping); }
    catch (e) { id.current = stopping; throw e; }
    set(s => s && { ...s, phase: 'stopped' });
  }
  const launch = () => act(active ? tr("正在重启") : tr("等待启动确认"), async () => {
    await stop();
    if (!alive.current) return;
    const list = await client.detectRuntime!(source);
    if (!alive.current) return;
    const next = list.find(d => d.kind === current.kind && d.entry === current.entry);
    if (!next || next.unavailable) throw new Error(next?.unavailable || tr("入口已更改，请重新检测。"));
    if (next.fingerprint !== current.fingerprint) {
      setOptions(list);
      select(list.indexOf(next));
      throw new Error(tr("项目配置已变化，请核对后再次启动。"));
    }
    const optIn = next.kind === 'electron' && enableDesktop;
    const s = await client.startRuntime!({ ...source, kind: next.kind, fingerprint: next.fingerprint,
      ...(optIn ? { desktop: true } : {}) });
    if (!alive.current) return client.stopRuntime!(s.id);
    id.current = ['exited','failed','stopped'].includes(s.phase) ? '' : s.id;
    setDesktop(optIn);
    setInspecting(optIn);
    setEnableDesktop(false);
    seeLogs(false);
    showDocs(false);
    setAttachLog(false);
    set(s);
  });
  const diagnostic = error || state?.error || current?.unavailable ||
    (state?.phase === 'failed' && tr("启动失败，原因未记录。请查看运行日志。"));
  const showLog = !!state && (logs || !state.web || !active);
  function feedback(image: boolean) {
    void act('添加到草稿', async () => {
      const bytes = image && page ? await client.capturePage!(page) : undefined;
      if (!alive.current) return;
      const text = [current?.title, current?.entry, runId ? tr("候选版本 ") + runId : tr("当前项目"),
        image ? tr("请根据运行截图调整界面。") : diagnostic || (attachLog ? tr("请检查以下运行日志。") : tr("请检查本次试运行。")),
        !image && showLog && attachLog && state?.logs.slice(-20).join('\n').slice(-2500)].filter(Boolean).join('\n');
      await onFeedback({ text, attachment: bytes ? new File([new Uint8Array(bytes)], 'preview.png', { type: 'image/png' }) : undefined });
      if (alive.current) close();
    });
  }
  return <Panel title={tr("运行控制台")} wide close={close}>
    <div className="flex flex-wrap items-center gap-2">
      {!!options.length && <select aria-label={tr("运行入口")} className={selectStyle + ' max-w-60'} value={index}
        disabled={!!busy || active} onChange={e => { select(+e.target.value); set(undefined); setAttachLog(false); setEnableDesktop(false); fail(''); }}>
        {options.map((d,i) => <option key={i} value={i}>{d.title} · {d.entry}</option>)}
      </select>}
      <span role="status" className={'text-xs ' + (state?.phase === 'running' ? 'text-ok' : 'text-ink-secondary')}>
        {busy || (electron ? tr("进程已启动") : state ? phases[state.phase] : current?.unavailable ? tr("环境未就绪") : current ? tr("等待启动") : tr("没有可用入口"))}
        {state?.web && state.phase === 'running' && (state.port ? ' · 127.0.0.1:' + state.port : tr(" · 端口未记录"))}
        {state?.exitCode != null ? tr(" · 退出码 ") + state.exitCode : state?.phase === 'exited' && tr(" · 退出码未记录")}
      </span>
      <div className="flex-1"/>
      {current?.kind === 'electron' && !active && client.startDesktopCheck &&
        <label className="flex gap-1.5 items-center text-xs cursor-pointer">
          <input type="checkbox" disabled={!!busy} checked={enableDesktop} onChange={e => setEnableDesktop(e.target.checked)}/>
          {tr("启用桌面验收")}
        </label>}
      {electron && !showDesktop && <Button size="sm" disabled={!!busy} onClick={() => setInspecting(true)}>{tr("桌面验收")}</Button>}
      {!active && <Button size="sm" disabled={!!busy} onClick={() => void act(tr("重新检测"), async () => {
        setOptions(await client.detectRuntime!(source)); setEnableDesktop(false); select(0); set(undefined);
      })}><RotateCw size={13}/>{tr("重新检测")}</Button>}
      {current && <Button disabled={checking || !!busy || !!current.unavailable || (active && state?.phase !== 'running')} size="sm" variant="primary" onClick={launch}>
        <Play size={13}/>{active ? tr("重新启动") : current.kind === 'electron' ? tr("试运行应用") : tr("启动运行")}
      </Button>}
      {active && <Button size="sm" variant="danger" disabled={!!busy || state?.phase === 'stopping'} onClick={() => void act(tr("停止中"), stop)}><Square size={12}/>{state?.phase === 'confirming' || state?.phase === 'starting' ? tr("取消启动") : tr("停止运行")}</Button>}
    </div>
    {diagnostic && <div role="alert" className="rounded-lg p-3 text-warn bg-warn-soft text-xs break-all">{diagnostic}</div>}
    {showDesktop && state ? <DesktopChecks key={state.id} conversationId={conversationId}
      onRepair={onRepair && (key => void act(tr("停止试运行"), async () => {
        await stop();
        if (alive.current) onRepair(key);
      }))}
      runtime={state} enabled={desktop} close={() => setInspecting(false)} source={source} client={client}
      onFeedback={async draft => {
        await onFeedback(draft);
        if (alive.current && id.current === state.id) quit.current();
      }}/> : visible ? <div className="flex flex-1 min-h-0 min-w-0 rounded-xl bg-hover overflow-hidden">
      <div className="flex-1 min-w-0 h-full">
        <div ref={mount} data-preview-viewport="" className="mx-auto h-full max-w-full" style={{ width: width || '100%' }} />
      </div>
      {checking && <ChecksPanel key={page} token={page} client={checksClient} source={source}
        close={() => setChecks(false)} onFeedback={async draft => {
          await onFeedback(draft);
          if (alive.current) quit.current();
        }}/>}
    </div> : state && showLog ?
      <pre className="terminal-surface p-4 rounded-xl overflow-auto flex-1 text-xs whitespace-pre-wrap break-all select-text">
        {[state.command || tr("命令未记录"), ...(state.logs.length ? state.logs.slice(-150) : [tr("暂无日志")])].join('\n')}
      </pre>
      : <div className="flex-1 overflow-auto text-ink-secondary bg-canvas rounded-xl p-5 space-y-3">
        <p className="text-sm text-ink font-semibold">{runId ? tr("待审阅版本") : tr("当前项目")} · {current?.title ?? tr("运行环境")}</p>
        {current && !current.details?.length && <p>{tr("环境详情未记录")}</p>}
        {current?.details?.map((line,i) => <p key={i} className="break-all">{line}</p>)}
        {current ? <p>{tr("请仅运行可信的项目。项目代码可能读写本机文件、访问数据库和网络。启动前请核对命令和目录。")}</p>
          : !busy && <p>{tr("请检查项目入口和本地依赖，或改用静态成果预览。")}</p>}
      </div>}
    <div className="flex flex-wrap gap-2 items-center text-xs text-ink-muted">
      {state?.web && active && !checking && <>
        {canCheck && <CheckButton disabled={!!busy} onClick={() => setChecks(true)}/>}
        <select className={selectStyle} aria-label={tr("预览尺寸")} value={width} onChange={e => setWidth(+e.target.value)}>
          <option value={0}>{tr("桌面")}</option><option value={768}>{tr("平板")}</option><option value={390}>{tr("手机")}</option>
        </select>
        {state.docsPath && <Button size="sm" onClick={() => showDocs(!docs)}>{docs ? tr("返回页面") : tr("API 文档")}</Button>}
        {client.capturePage && page && <Button size="sm" disabled={!!busy} onClick={() => feedback(true)}><Camera size={14}/>{tr("截图到草稿")}</Button>}
        <Button size="sm" onClick={() => { seeLogs(!logs); setAttachLog(false); fail(''); }}><Terminal size={14}/>{logs ? tr("返回页面") : tr("运行日志")}</Button>
      </>}
      <span className="flex-1">{tr("关闭控制台将停止本次试运行")}</span>
      {!showDesktop && showLog && !!state?.logs.length && <label className="flex gap-1 items-center cursor-pointer">
        <input type="checkbox" checked={attachLog} onChange={e => setAttachLog(e.target.checked)}/>{tr("附带末尾 20 行日志")}
      </label>}
      {!showDesktop && !checking && (diagnostic || (showLog && state?.logs.length)) ? <Button size="sm" disabled={!!busy} onClick={() => feedback(false)}>{tr("反馈到草稿")}</Button> : null}
    </div>
  </Panel>;
}
