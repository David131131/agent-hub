import { tr } from '../../i18n/index.js';
import { createContext, memo, useContext, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, Maximize2, PencilLine } from 'lucide-react';
import type { Delivery } from '../../shared/types';
import type {
  Artifact,
  ArtifactClient,
  ArtifactFeedbackDraft,
  ArtifactRef,
  DeliverablesProps,
} from '../../shared/artifacts';
import { previewRank } from '../../shared/previews';
import { Button } from '../ui/Button';
import { FeedbackPanel } from './FeedbackPanel';
import { Panel } from './Panel';
import { Reader } from './Reader';
import { failureMessage, sources, toRef, types } from './model';
import { highlightFiles, sameDelivery } from './highlights';

// Typing into chat should not re-render a large preview.
const InlineReader = memo(Reader);

interface Context {
  client: ArtifactClient;
  inspecting?: string;
  dir: string;
  conversationId: string;
  agents: DeliverablesProps['agents'];
  open: (id: string, file: ArtifactRef) => void;
  feedback: (id: string, draft: ArtifactFeedbackDraft) => Promise<void>;
}
export const InlineContext = createContext<Context | undefined>(undefined);

type Ready = (ready: boolean) => void;
export function InlineResults({ runId, delivery, onReady }: { runId: string; delivery?: Delivery; onReady?: Ready }) {
  const env = useContext(InlineContext);
  if (!env?.client.listArtifacts || !env.client.getArtifact || !runId) return null;
  if (
    delivery &&
    (!['completed', 'partial', 'pending'].includes(delivery.outcome) ||
      !delivery.verification.files.some((f) => previewRank(f) <= 5))
  )
    return null;
  return (
    <Mounted
      key={JSON.stringify([env.dir, env.conversationId, runId, delivery?.outcome, delivery?.comparison?.head])}
      env={env}
      runId={runId}
      delivery={delivery}
      onReady={onReady}
    />
  );
}

// Work rounds belong to the project, not necessarily to the selected Lead chat.
// Read at most one visible version. Off-screen cards keep only the index and dimensions.
function Mounted({
  env,
  runId,
  delivery,
  onReady,
}: {
  env: Context;
  runId: string;
  delivery?: Delivery;
  onReady?: Ready;
}) {
  const { client, dir, conversationId } = env;
  const anchor = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [files, setFiles] = useState<Artifact[]>();
  const [index, select] = useState(0);
  const [panel, show] = useState<'large' | 'feedback'>();
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const [explicit, allow] = useState('');
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!anchor.current) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '80px' });
    observer.observe(anchor.current);
    return () => observer.disconnect();
  }, []);
  const pending = delivery ? delivery.outcome === 'pending' : undefined;
  useEffect(() => {
    if (!visible || files || failed) return;
    const query = { dir, runId, ...(pending !== undefined ? { conversationId } : {}) };
    let active = true;
    const timer = setTimeout(() => {
      void client.listArtifacts!(query).then(
        (data) => {
          if (active) setFiles(sameDelivery(data,delivery) ? highlightFiles(data, query, pending) : []);
        },
        () => {
          if (active) setFailed(true);
        },
      );
    }, 70);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [visible, files, client, dir, runId, conversationId, pending, failed, retry]);
  const item = files?.[index];
  const hasFile = !!item;
  useEffect(() => {
    onReady?.(hasFile);
    return () => onReady?.(false);
  }, [onReady, hasFile]);
  if (!item || !files)
    return (
      <div ref={anchor} className={failed ? 'text-xs text-ink-muted' : 'h-px'}>
        {failed && (
          <button
            type="button"
            className="cursor-pointer hover:underline"
            onClick={() => {
              setFailed(false);
              setRetry(retry + 1);
            }}
          >
            {tr("暂时无法读取预览 · 重试")}
          </button>
        )}
      </div>
    );
  const heavy = item.type === 'model' || (item.size ?? Infinity) > 5 * 1024 * 1024;
  const height =
    item.type === 'audio'
      ? 'h-24'
      : item.type === 'document' && (item.size ?? Infinity) < 600
        ? 'h-[clamp(120px,18vh,175px)]'
        : 'h-[clamp(220px,37vh,390px)]';
  const inspecting = env.inspecting === runId;
  const preview = <InlineReader key={item.id} client={client} item={item} />;
  return (
    <div
      ref={anchor}
      data-inline-result={runId}
      className={
        delivery
          ? 'overflow-hidden -mx-4 -mt-4 mb-3 rounded-t-xl border-b border-line text-xs min-w-0'
          : 'rounded-2xl overflow-hidden bg-surface border border-line text-xs text-ink min-w-0'
      }
    >
      <div className="flex items-center px-3 py-2 gap-2">
        <span className="text-ink-muted shrink-0">{types[item.type]}</span>
        <strong className="font-medium truncate mr-auto" title={item.name}>
          {item.name.split('/').pop()}
        </strong>
        {files.length > 1 && (
          <div className="flex items-center tabular-nums shrink-0 text-ink-secondary">
            <Button
              size="sm"
              variant="ghost"
              aria-label={tr("上一项预览")}
              onClick={() => select((index + files.length - 1) % files.length)}
            >
              <ChevronLeft size={14} />
            </Button>
            {index + 1} / {files.length}
            <Button
              size="sm"
              variant="ghost"
              aria-label={tr("下一项预览")}
              onClick={() => select((index + 1) % files.length)}
            >
              <ChevronRight size={14} />
            </Button>
          </div>
        )}
        <Button size="sm" variant="ghost" aria-label={tr("放大预览")} onClick={() => show('large')}>
          <Maximize2 size={14} />
        </Button>
      </div>
      <div className={inspecting ? 'hidden' : 'flex bg-canvas overflow-hidden ' + height +
        ' [@media(max-height:740px)]:!h-16'}>
        {visible && !inspecting &&
          !panel &&
          (heavy && explicit !== item.id ? (
            <Button className="m-auto" onClick={() => allow(item.id)}>
              {tr("加载")}{types[item.type]}{tr("预览")}
            </Button>
          ) : (
            preview
          ))}
      </div>
      <footer className="flex items-center flex-wrap gap-1 px-3 py-1.5">
        <span className="mr-auto text-ink-muted">{sources[item.source]}</span>
        {delivery && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              fail('');
              show('feedback');
            }}
          >
            <PencilLine size={13} />
            {tr("继续修改")}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => env.open(runId, toRef(item))}>
          {tr("在成果中打开")}
          <ArrowUpRight size={14} />
        </Button>
      </footer>
      {panel === 'large' && (
        <Panel wide title={item.name} close={() => show(undefined)}>
          {preview}
        </Panel>
      )}
      {panel === 'feedback' && (
        <FeedbackPanel
          agents={env.agents} client={client} conversationId={conversationId} delivery={delivery}
          item={item}
          busy={busy}
          error={error}
          close={() => {
            if (!busy) show(undefined);
          }}
          submit={async (draft) => {
            if (busy) return;
            wait(true);
            try {
              await env.feedback(runId, draft);
              show(undefined);
            } catch (e) {
              fail(failureMessage(e));
            } finally {
              wait(false);
            }
          }}
        />
      )}
    </div>
  );
}
