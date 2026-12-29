import { rm } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { downloadRelease, latestRelease, newer, type Release } from './release.js';
import { createStage, installedPath, manualReason, startInstaller, unpackUpdate, verifyBundle } from './macUpdate.js';
import type { UpdateAction, UpdateChannel, UpdateState } from '../src/shared/updates.js';

import { windowsManualReason, windowsStage, verifyWindows, startWindowsInstaller } from './windowsUpdate.js';

const windows = process.platform === 'win32';

interface Options {
  version: string;
  packaged: boolean;
  rollback: boolean;
  readChannel?: () => UpdateChannel;
  saveChannel?: (channel: UpdateChannel) => void;
  publish: (s: UpdateState) => void;
  confirm: (version: string) => boolean;
  assertIdle: () => void;
  quit: () => void;
}

function friendly(err: unknown) {
  const e = err as Error & { code?: string };
  if (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS')
    return '没有写入安装目录的权限，请从发布页手动更新到当前用户可写的目录。';
  if (e.code === 'ENOSPC') return '磁盘空间不足，请清理空间再试。';
  if (e.name === 'TimeoutError') return '连接超时，请检查网络后重试。';
  if (e instanceof TypeError || e instanceof SyntaxError)
    return '未能读取 GitHub 发布信息或下载数据，请检查网络后重试。';
  if (e.message && /^[\u4e00-\u9fff]|^GitHub /.test(e.message)) return e.message;
  return windows ? '安装包读取或校验失败。请重试，或前往 GitHub 发布页。' : '安装包读取或签名验证失败。请重试，或前往 GitHub 发布页。';
}

export class AppUpdates {
  private state: UpdateState;
  private release?: Release;
  private operation?: AbortController;
  private dir?: string;
  private lastProgress = 0;
  private readonly manual?: string;
  constructor(private options: Options) {
    this.manual = (windows ? windowsManualReason : manualReason)(options.packaged, process.arch);
    this.state = {
      current: options.version,
      phase: options.rollback ? 'failed' : 'idle',
      rollback: options.rollback,
      manual: this.manual,
      error: options.rollback ? '新版启动失败，已重新打开原版本。请稍后再试。' : undefined,
    };
  }
  private update(patch: Partial<UpdateState>) {
    this.state = { ...this.state, error: undefined, rollback: false, ...patch };
    this.options.publish(this.state);
  }
  get channel(): UpdateChannel {
    return this.state.channel ??= this.options.readChannel?.() === 'beta' ? 'beta' : 'stable';
  }
  private async choose(channel: UpdateChannel) {
    // Never strand a worker in an installation or race a staged archive.
    if (this.channel === channel || this.installing ||
        (this.operation && this.state.phase !== 'checking')) return this.state;
    this.options.saveChannel?.(channel);
    const staged = this.dir;
    this.dir = undefined;
    this.operation?.abort();
    this.operation = undefined;
    this.release = undefined;
    this.update({channel, phase: 'idle', latest: undefined, checkedAt: undefined,
      size: undefined, received: undefined, notes: undefined, manual: this.manual});
    if (staged) await rm(staged, {recursive: true, force: true}).catch(() => {});
    return this.state;
  }
  get installing() {
    return this.state.phase === 'installing';
  }
  async run(action: Exclude<UpdateAction, 'releases'>) {
    const channel = this.channel;
    if (action === 'status') return this.state;
    if (action === 'useStable' || action === 'useBeta')
      return this.choose(action === 'useBeta' ? 'beta' : 'stable');
    if (action === 'cancel') {
      if (this.state.phase === 'downloading') this.operation?.abort();
      else if (this.state.phase === 'ready' && this.dir && !this.operation) {
        const staged = this.dir;
        this.dir = undefined;
        this.update({ phase: 'available', received: undefined });
        await rm(staged, { recursive: true, force: true }).catch(() => {});
      }
      return this.state;
    }
    if (this.operation || this.installing) return this.state;
    const controller = new AbortController();
    this.operation = controller;
    try {
      if (action === 'check') {
        if (this.state.phase === 'ready') return this.state;
        this.release = undefined;
        this.update({
          phase: 'checking',
          latest: undefined,
          received: undefined,
          size: undefined,
          notes: undefined,
          manual: this.manual,
        });
        const release = await latestRelease(
          process.arch,
          AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
          fetch, channel,
        );
        if (this.operation !== controller) return this.state;
        const checkedAt = Date.now();
        if (!newer(release.version, this.options.version, channel)) {
          this.update({ phase: 'current', latest: release.version, checkedAt });
        } else {
          this.release = release;
          this.update({
            phase: 'available',
            latest: release.version,
            notes: release.notes,
            size: release.asset?.size,
            checkedAt,
            manual:
              this.manual ??
              (!release.asset ? '该版本未提供匹配当前系统和架构 且带校验摘要的 ZIP。请查看发布页。' : undefined),
          });
        }
      } else if (
        action === 'download' &&
        this.state.phase === 'available' &&
        this.release?.asset &&
        !this.state.manual
      ) {
        const { asset, version } = this.release;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60 * 1000)]);
        this.update({ phase: 'downloading', received: 0 });
        this.dir = await (windows ? windowsStage() : createStage());
        await downloadRelease(asset, join(this.dir, 'update.zip'), signal, (n) => {
          if (Date.now() - this.lastProgress > 200 || n === asset.size) {
            this.lastProgress = Date.now();
            this.update({ received: n });
          }
        });
        signal.throwIfAborted();
        this.update({ phase: 'verifying' });
        if (windows) await verifyWindows(this.dir, version, asset.sha256, signal);
        else await unpackUpdate(this.dir, version, process.arch, signal);
        this.update({ phase: 'ready' });
      } else if (action === 'install' && this.state.phase === 'ready' && this.dir && this.release) {
        const { version } = this.release;
        try {
          this.options.assertIdle();
          if (!this.options.confirm(version)) return this.state;
          this.options.assertIdle();
        } catch (err) {
          this.update({ phase: 'ready', error: friendly(err) });
          return this.state;
        }
        this.update({ phase: 'installing' });
        if (!windows) await verifyBundle(join(this.dir, 'Agent Hub.app'), version, process.arch, controller.signal);
        this.options.assertIdle();
        if (windows) await startWindowsInstaller(this.dir, version, this.release.asset!.sha256);
        else await startInstaller(installedPath, this.dir, version);
        this.dir = undefined; // The native helper now owns the staged app.
        this.options.quit();
      }
    } catch (e) {
      if (this.operation !== controller) return this.state;
      if (this.dir) await rm(this.dir, { recursive: true, force: true }).catch(() => {});
      this.dir = undefined;
      this.update(
        controller.signal.aborted
          ? { phase: 'available', received: undefined }
          : { phase: 'failed', checkedAt: Date.now(), error: friendly(e) },
      );
    } finally {
      if (this.operation === controller) this.operation = undefined;
    }
    return this.state;
  }
  dispose() {
    this.operation?.abort();
    if (this.dir)
      try {
        rmSync(this.dir, { recursive: true, force: true, maxRetries: 1 });
      } catch {
        /* Do not interrupt shutdown. */
      }
  }
}
