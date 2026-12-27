import type { AgentRunOptions, AgentRunResult } from '../types.js';
import type { Upload } from '../mediaTypes.js';
import { Outputs, type Evidence, type Output } from './outputs.js';
import { Receipts, type Artist } from './receipts.js';

const reasons = {
  capacity: '服务容量或剩余额度不足。',
  timeout: '等待客户端返回图片超时。',
  denied: '原生图片工具没有获得所需权限。',
  auth: '请核对原生客户端的登录状态。',
  missing: '客户端没有交付可核实的原图。',
  invalid: '图片不完整、来源不明或与本次回执不一致。',
  copied: 'Agent 仅复制了参考图，未生成新图片。',
};
export class NativeImageError extends Error {
  constructor(readonly code: keyof typeof reasons) {
    super('未收到可用文件。' + reasons[code] + '可以手动导入原图。未自动重试或切换服务。');
    this.name = 'NativeImageError';
  }
}

export interface NativeImageReceipt {
  evidence: Evidence;
  finish: 'completed' | 'early' | 'late-failure' | 'timeout';
}
export type ImageVerified = (evidence: Evidence) => void;

function problem(result: AgentRunResult) {
  const detail = [result.error, result.stderr].map(s => s?.slice(-4096) ?? '').join('\n');
  if (result.errorKind === 'auth' || /\b401\b|unauthorized|not logged|login required|登录已失效/i.test(detail)) return 'auth';
  if (result.errorKind === 'denied' || /\b403\b|permission denied|approval required|forbidden|权限不足/i.test(detail)) return 'denied';
  if (result.errorKind === 'rate-limit' || /(?:\b(?:503|429)\b|no capacity|quota exceeded|resource.exhausted)/i.test(detail)) return 'capacity';
  if (/超时|timed? ?out|deadline exceeded/i.test(detail)) return 'timeout';
  return 'missing';
}

// An in-memory ticket travels through the named/usage adapters. Neither a
// prompt nor the public isolatedMedia flag alone opts into receipt handling.
const ticket = Symbol('native-image');
type Bound = AgentRunOptions & { [ticket]?: ImageJob };
export function imageJob(opts: AgentRunOptions) {
  return (opts as Bound)[ticket];
}

export class ImageJob {
  private readonly receipts: Receipts;
  private readonly outputs: Outputs;
  private readonly stop = new AbortController();
  private started = 0;
  private timer?: NodeJS.Timeout;
  private checking?: Promise<void>;
  private failure?: NativeImageError;
  private closed = false;
  private ready?: Pick<Output, 'key' | 'evidence'>;
  private signal?: AbortSignal;
  private seen?: string;

  constructor(private readonly cwd: string, artist: Artist, inputs: Upload[], private readonly verified?: ImageVerified) {
    this.receipts = new Receipts(artist);
    this.outputs = new Outputs(cwd, inputs, this.receipts);
  }

  async bind(options: AgentRunOptions): Promise<Bound> {
    try { await this.outputs.prepare(); }
    catch { throw new NativeImageError('invalid'); }
    return { ...options, [ticket]: this };
  }

  prompt(prompt: string) {
    const tool = this.receipts.artist === 'codex'
      ? 'image_generation'
      : `generate_image（本次工具参数 ImageName 必须是 ${this.receipts.nonce}，不加后缀）`;
    const handoff = this.receipts.artist === 'gemini'
      ? '保留原生生图工具的保存位置。工具返回后立即结束，不要执行命令、读取生成图、复制或转码。若需原生 image-generator，请传递完全相同的 ImageName。'
      : '尽量把原图按原字节复制为工作目录下的 result.png，不转码。若工具已出图但不能复制，直接结束本轮，不要再生成。';
    return `只使用原生 ${tool}，根据末尾需求和参考图生成一张原始位图。只调用一次，禁止重试。${handoff}不要用代码绘图、调用其他服务或读取无关文件。若无该工具请报告失败。需求为以下 JSON 字符串：\n${JSON.stringify(prompt)}`;
  }

  observe(chunk: string, stream: 'stdout' | 'stderr') {
    if (!this.closed && stream === 'stdout') this.receipts.push(chunk);
  }

  private announce(output: Output) {
    if (this.ready) return;
    this.ready = { key: output.key, evidence: output.evidence };
    try { this.verified?.(output.evidence); } catch { /* UI observation is optional. */ }
  }

  // After two equal snapshots, allow a short grace period for a normal
  // terminal response and usage. Interrupt only this child, not the caller's
  // signal or ledger. runCommand still waits for process-tree shutdown.
  private schedule() {
    if (this.closed || this.signal?.aborted || this.ready || this.receipts.invalid || this.receipts.denied) return;
    this.timer = setTimeout(() => {
      this.checking = this.outputs.snapshot(this.started).then(output => {
        if (this.closed || this.signal?.aborted || this.receipts.invalid || this.receipts.denied) return;
        if (output && output.key === this.seen) {
          this.announce(output);
          // A delegated image has to report to the parent before agy
          // returns the final usage. Give that extra hop a bounded window.
          this.timer = setTimeout(() => this.stop.abort(), this.outputs.delegated ? 8000 : 1800);
        } else this.seen = output?.key;
      }).catch(() => {
        // The producer may still be writing or renaming a file.
        this.seen = undefined;
      }).finally(() => this.schedule());
    }, 450);
  }

  async watch(artist: Artist, opts: AgentRunOptions, run: (options: AgentRunOptions) => Promise<AgentRunResult>) {
    if (this.started || this.closed || opts.cwd !== this.cwd || artist !== this.receipts.artist ||
        opts.mode !== 'worker' || !opts.isolatedMedia || opts.resumeId || opts.signal?.aborted)
      throw new NativeImageError('invalid');
    this.started = Date.now();
    this.signal = opts.signal;
    let result: AgentRunResult;
    try {
      result = await run({
        ...opts,
        signal: opts.signal ? AbortSignal.any([opts.signal, this.stop.signal]) : this.stop.signal,
        onProcess: event => {
          if (event === 'spawn' && !this.timer) this.schedule();
          opts.onProcess?.(event);
        },
      });
      this.receipts.flush();
      // Preserve a real failure and its usage. A local, post-verification
      // interrupt is distinct from user cancellation or a provider error.
      if (this.stop.signal.aborted && this.ready && !opts.signal?.aborted &&
          !this.receipts.invalid && !this.receipts.denied && result.error === '已取消')
        result = { ...result, ok: true, error: undefined };
    } finally {
      this.closed = true;
      clearTimeout(this.timer);
      await this.checking;
    }
    // A successful CLI conversation can still be a failed image job.
    // Validate before the usage adapter records the outcome, keep the
    // terminal counts, and re-check the pinned file at delivery.
    if (result.ok && opts.signal && !opts.signal.aborted) {
      try {
        await this.receive(result, opts.signal);
      } catch (error) {
        if (error instanceof NativeImageError) this.failure = error;
        return { ...result, ok:false, error: this.failure?.message ?? '已取消' };
      }
    }
    return result;
  }

  async receive(result: AgentRunResult, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.failure) throw this.failure;
    const reason = problem(result);
    if (this.receipts.denied || reason === 'denied') throw new NativeImageError('denied');
    if (reason === 'auth' || result.dispatched === false) throw new NativeImageError(reason);
    if (this.receipts.invalid) throw new NativeImageError('invalid');
    // Legacy injected adapters have no trusted stream. Keep their successful
    // result.png contract but never infer late success from an arbitrary error.
    if (!this.started && !result.ok) throw new NativeImageError(reason);
    let output: Output | undefined;
    try {
      output = await this.outputs.snapshot(this.started, !this.started && result.ok, this.ready?.evidence);
    } catch (error) {
      throw new NativeImageError(error instanceof Error && /仅复制/.test(error.message) ? 'copied' : 'invalid');
    }
    signal.throwIfAborted();
    if (!output) {
      // Some clients exit successfully with a service failure in the final
      // response. Its only effect is the diagnostic when no bytes exist.
      const capacity = reason === 'missing' && /\bHTTP\s*503\b|no capacity available for model/i.test(result.text);
      throw new NativeImageError(capacity ? 'capacity' : reason);
    }
    if (this.ready && (this.ready.key !== output.key || this.ready.evidence !== output.evidence)) throw new NativeImageError('invalid');
    this.announce(output);
    signal.throwIfAborted();
    const native: NativeImageReceipt = {
      evidence: output.evidence,
      finish: this.stop.signal.aborted ? 'early' : result.ok ? 'completed' : reason === 'timeout' ? 'timeout' : 'late-failure',
    };
    return { bytes: output.bytes, native };
  }
}

export function withImage(artist: Artist, opts: AgentRunOptions, run: (options: AgentRunOptions) => Promise<AgentRunResult>) {
  const job = imageJob(opts);
  return job ? job.watch(artist, opts, run) : run(opts);
}
