import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Eraser, OctagonPause, Plus, SquareTerminal, X } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { DeveloperClient, ProjectScope } from '../../shared/development';
import type { CodeLocation } from '../../shared/editor';
import { tr } from '../../i18n';
import { IconButton } from '../editor/Controls';
import { diagnosticLocation } from './navigation';

interface Shell {
  id: string;
  n: number;
  state: 'opening' | 'open' | 'closed' | 'denied';
  code?: number;
  terminal?: Terminal;
}
type Props = {
  client: DeveloperClient;
  scope: ProjectScope;
  visible: boolean;
  active: (count: number) => void;
  jump: (at: CodeLocation) => void;
};

export default function Terminals({ client, scope, visible, active, jump }: Props) {
  const seq = useRef(0);
  const [tabs, set] = useState<Shell[]>([]);
  const [id, select] = useState('');
  const selected = tabs.find((t) => t.id === id);
  const count = tabs.filter((t) => t.state === 'opening' || t.state === 'open').length;
  useLayoutEffect(() => {
    active(count);
  }, [count, active]);
  function start() {
    if (tabs.length >= 4 || !visible) return;
    const tab: Shell = { id: crypto.randomUUID(), n: ++seq.current, state: 'opening' };
    set((list) => [...list, tab]);
    select(tab.id);
  }
  function remove(tab: Shell) {
    if (tab.state === 'open' && !window.confirm(tr('关闭这个终端并结束其中运行的进程？'))) return;
    const rest = tabs.filter((t) => t.id !== tab.id);
    set(rest);
    if (id === tab.id) select(rest.at(-1)?.id ?? '');
  }
  function update(tab: Shell) {
    set((list) => list.map((t) => (t.id === tab.id ? { ...tab } : t)));
  }
  return (
    <section
      data-ade-terminal=""
      className="ade-tool"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.code === 'Backquote') return;
        e.stopPropagation();
      }}
    >
      {!tabs.length ? (
        <div className="ade-empty">
          <SquareTerminal size={22} strokeWidth={1.5} />
          <button className="ade-action primary" onClick={start}>
            <Plus size={14} />
            {tr('新建终端')}
          </button>
          <span>{tr('在当前项目中手动输入命令，终端输出不会发给 Agent。')}</span>
        </div>
      ) : (
        <>
          <div className="ade-actions">
            <div className="flex min-w-0 overflow-x-auto gap-1">
              {tabs.map((tab) => (
                <div key={tab.id} className={'flex items-center rounded-md ' + (tab.id === id ? 'bg-active' : '')}>
                  <button
                    className="ade-action shrink-0"
                    aria-pressed={tab.id === id}
                    onClick={() => {
                      if (selected === tab) tab.terminal?.focus();
                      else select(tab.id);
                    }}
                  >
                    <span className={'ade-dot ' + (tab.state === 'open' ? 'running' : '')} />
                    {tr('终端 {0}', tab.n)}
                  </button>
                  <IconButton label={tr('关闭终端 {0}', tab.n)} onClick={() => remove(tab)}>
                    <X size={12} />
                  </IconButton>
                </div>
              ))}
            </div>
            <IconButton label={tr('新建终端')} onClick={start} disabled={tabs.length >= 4}>
              <Plus size={15} />
            </IconButton>
            {selected && (
              <div className="flex items-center ml-auto shrink-0">
                <IconButton
                  label={tr('中断命令')}
                  disabled={selected.state !== 'open'}
                  onClick={() => {
                    void client.terminal?.({ ...scope, id, type: 'input', data: '\x03' }).catch(() => {});
                    selected.terminal?.focus();
                  }}
                >
                  <OctagonPause size={14} />
                </IconButton>
                <IconButton label={tr('清屏')} onClick={() => selected.terminal?.clear()}>
                  <Eraser size={14} />
                </IconButton>
              </div>
            )}
          </div>
          {tabs.map((tab) => (
            <Console key={tab.id} active={tab.id === id && visible} {...{ client, scope, tab, update, jump }} />
          ))}
        </>
      )}
    </section>
  );
}

function Console({
  client,
  scope,
  tab,
  active,
  update,
  jump,
}: Pick<Props, 'client' | 'scope' | 'jump'> & {
  tab: Shell;
  active: boolean;
  update: (tab: Shell) => void;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const fit = useRef<FitAddon | undefined>(undefined);
  const latest = useRef({ active, jump });
  useLayoutEffect(() => {
    latest.current = { active, jump };
  });
  const { id } = tab;
  useEffect(() => {
    if (!client.onTerminal || !client.terminal || !mount.current) return;
    let alive = true,
      ready = false,
      manualUntil = 0,
      done = false;
    const element = mount.current;
    const send = client.terminal;
    const term = new Terminal({
      fontFamily: '"SF Mono", Menlo, Consolas, monospace',
      fontSize: 12,
      lineHeight: 1.22,
      scrollback: 2200,
      cursorBlink: true,
      allowProposedApi: false,
      allowTransparency: false,
      macOptionIsMeta: true,
      theme: {
        background: '#141518',
        foreground: '#e4e4e7',
        cursor: '#e4e4e7',
        selectionBackground: '#395278',
        blue: '#91aef3',
        red: '#fd8880',
      },
    });
    const layout = (fit.current = new FitAddon());
    term.loadAddon(layout);
    term.open(element);
    const resize = () => {
      if (!alive || !element.clientWidth || element.clientHeight < 20) return;
      layout.fit();
    };
    resize();
    const dimensions = () => ({
      cols: Math.min(500, Math.max(2, term.cols)),
      rows: Math.max(1, Math.min(180, term.rows)),
    });
    const observation = new ResizeObserver(resize);
    observation.observe(element);
    const frame = () => {
      if (latest.current.active) term.focus();
    };
    const previous = { ...tab, terminal: term };
    function finish(code?: number) {
      if (done || !alive) return;
      done = true;
      term.options.disableStdin = true;
      update({ ...previous, state: 'closed', code });
    }
    const off = client.onTerminal((event) => {
      if (!alive || event.id !== id) return;
      if (event.type === 'exit') {
        if (ready) finish(event.code);
        else if (event.code !== undefined) finish(event.code);
        return;
      }
      if (!done)
        term.write(event.data, () => {
          if (alive && !done) void send({ ...scope, id, type: 'ack', count: event.data.length }).catch(() => {});
        });
    });
    term.onResize(() => {
      if (ready && !done) void send({ ...scope, id, type: 'resize', ...dimensions() }).catch(() => finish());
    });
    // An escape sequence or clipboard query in process output is not a
    // keystroke. Allow data only following a real local input gesture.
    const gesture = (event: Event) => {
      if (!event.isTrusted) return;
      if (event.type === 'paste') {
        const text = (event as ClipboardEvent).clipboardData?.getData('text') || '';
        if (
          text.length > 32768 ||
          (/[\r\n\x1b]/.test(text) && !window.confirm(tr('粘贴内容可能执行多条命令。确认粘贴？')))
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
      }
      manualUntil = performance.now() + 80;
    };
    const events = ['keydown', 'keypress', 'compositionend', 'beforeinput', 'input', 'paste'];
    for (const name of events) element.addEventListener(name, gesture, true);
    term.onData((data) => {
      if (
        !alive ||
        !ready ||
        done ||
        !latest.current.active ||
        !data ||
        data.length > 32768 ||
        performance.now() > manualUntil
      )
        return;
      void send({ ...scope, id, type: 'input', data }).catch(() => finish());
    });
    term.registerLinkProvider({
      provideLinks(line, callback) {
        const value = term.buffer.active.getLine(line - 1)?.translateToString(true);
        const at = value && diagnosticLocation(value, scope.dir);
        if (!at || !value) return callback(undefined);
        const offset = value.indexOf(at.path);
        if (offset === -1) return callback(undefined);
        callback([
          {
            text: at.path,
            range: { start: { x: offset + 1, y: line }, end: { x: offset + at.path.length, y: line } },
            activate: () => {
              if (alive && latest.current.active) latest.current.jump(at);
            },
          },
        ]);
      },
    });
    // React's strict-mode probe unmounts before this microtask. An abandoned
    // approval can only close its own terminal, never a subsequent tab.
    queueMicrotask(async () => {
      if (!alive) return;
      const ok = await send({ ...scope, id, type: 'open', ...dimensions() }).catch(() => false);
      if (!alive) {
        if (ok) void send({ ...scope, id, type: 'close' }).catch(() => {});
        return;
      }
      if (done) return;
      if (!ok) {
        done = true;
        term.options.disableStdin = true;
        update({ ...previous, state: 'denied' });
        return;
      }
      ready = true;
      update({ ...previous, state: 'open' });
      resize();
      frame();
    });
    return () => {
      alive = false;
      off();
      observation.disconnect();
      for (const name of events) element.removeEventListener(name, gesture, true);
      term.dispose();
      void send({ ...scope, id, type: 'close' }).catch(() => {});
    };
  }, [client, scope, id]);
  // Move input only after this tab's element is visible, before the first
  // paint. A keystroke immediately after switching must not hit the old PTY.
  useLayoutEffect(() => {
    if (active && tab.terminal) {
      fit.current?.fit();
      tab.terminal.focus();
    }
  }, [active, tab.terminal]);
  return (
    <div hidden={!active} className="ade-console">
      <div ref={mount} className="min-h-0 flex-1 overflow-hidden" data-pty={tab.n} />
      {tab.state !== 'open' && (
        <div role="status" className="text-xs text-zinc-300 p-1">
          {tab.state === 'opening'
            ? tr('等待确认')
            : tab.state === 'denied'
              ? tr('终端未获批准或不可用。')
              : tab.code === undefined
                ? tr('终端已关闭')
                : tr('命令行已退出 · 退出码 {0}', tab.code)}
        </div>
      )}
    </div>
  );
}
