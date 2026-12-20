#!/usr/bin/env node
import { categories } from '../core/memory.js';
import { readMemory } from '../core/memoryStore.js';
import { applyUsageSettings } from '../core/usage.js';
import { meteredAdapters, usageReport, usageSettings } from '../core/usageStore.js';
import { periodStart, usageTotals, type UsagePeriod } from '../core/usage.js';
import { prepareDshKeyFile } from '../core/adapters/dsh.js';
import { printProgress } from './progress.js';
import { Command } from 'commander';
import { createRequire } from 'node:module';
import pc from 'picocolors';
import { writeFile, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { MODES, type MediaMode, mediaAgent, provider } from '../core/mediaTypes.js';
import { generateMedia } from '../core/media.js';
import { loadUploads } from '../core/attachments.js';
import { createInterface } from 'node:readline/promises';
import { runInteractive } from '../core/exec.js';
import {
  AGENT_IDS,
  isAgentId,
  createAdapters,
  createProject,
  Hub,
  TeamUnavailableError,
  agentMeta,
  providerId,
  loadConfig,
  projectConfig,
  decideProjectConfig,
  userConfigPath,
  writeDefaultConfig,
  type AgentId,
} from '../core/index.js';
import { chatLoop, retryFailedTasks, runOnce } from './session.js';
import * as ui from './ui.js';

const program = new Command();
program
  .name('agent-hub')
  .description('和所选 Lead 对话，把任务分给项目团队中的 Agent。')
  .version(createRequire(import.meta.url)('../../package.json').version);

program
  .command('memory')
  .description('查看本项目已确认的长期记忆，无需启动 Agent')
  .option('-d, --dir <path>', '项目目录', process.cwd())
  .option('--json', '输出包含记忆原文的 JSON')
  .action((opts: { dir: string; json?: boolean }) => {
    const book = readMemory(resolve(opts.dir));
    if (opts.json) return console.log(JSON.stringify(book));
    console.log('项目记忆 · ' + (book.enabled ? '已启用' : '已暂停') + ' · ' + book.items.length + ' 条');
    for (const item of book.items) {
      const flags = [categories[item.category], item.pinned && '置顶', !item.enabled && '已暂停'].filter(Boolean);
      console.log(flags.join(' · ') + '  ' + JSON.stringify(item.text));
    }
  });

program
  .command('usage')
  .description('查看当前项目的本地 Agent 调用统计')
  .option('-d, --dir <path>', '项目目录', process.cwd())
  .option('--period <range>', 'today、week（近七天）或 month（本月）', 'today')
  .option('--json', '输出 JSON')
  .action(async (opts: { dir: string; period: UsagePeriod; json?: boolean }) => {
    if (!['today', 'week', 'month'].includes(opts.period)) throw new Error('时间范围应为 today、week 或 month');
    const { records, settings, today, incomplete, settingsInvalid } = await usageReport(resolve(opts.dir), opts.period);
    if (settingsInvalid) throw new Error('请先在用量中心重新保存项目预算。');
    const rows = records.filter((r) => r.start >= periodStart(opts.period));
    const stats = usageTotals(rows);
    const agents = [...new Set(rows.map((r) => r.agent))].map((agent) => ({
      agent,
      ...usageTotals(rows.filter((r) => r.agent === agent)),
    }));
    if (opts.json)
      return console.log(JSON.stringify({ period: opts.period, settings, today, incomplete, ...stats, agents }));
    console.log(
      '调用 ' + stats.calls + ' 次 · 已报告 Token ' + (stats.tokens ?? '暂无') + '（' + stats.reported + ' 次有数据）',
    );
    console.log('今日调用 ' + today + ' / ' + (settings.dailyLimit || '不限'));
    for (const a of agents) console.log(a.agent + ' · ' + a.calls + ' 次 · ' + (a.tokens ?? '暂无') + ' Token');
    if (incomplete) console.log('部分记录无法读取。');
  });

function asAgent(name: string): AgentId {
  if (!(AGENT_IDS as readonly string[]).includes(name)) {
    throw new Error(`不认识的 agent：${name}（可选：${AGENT_IDS.join(', ')}）`);
  }
  return name as AgentId;
}

const attach = (cmd: Command) =>
  cmd.option(
    '-f, --file <path>',
    '本轮附件，可重复指定（音视频与 Office 由 Gemini 解析）',
    (p: string, old: string[]) => [...old, p],
    [] as string[],
  );
interface SessionFlags {
  file?: string[];
  dir: string;
  yes?: boolean;
  inPlace?: boolean;
  verbose?: boolean;
  review?: boolean;
  adaptive?: boolean;
  ping?: boolean;
}

const sessionFlags = (cmd: Command) =>
  attach(cmd)
    .option('-d, --dir <path>', '项目目录', process.cwd())
    .option('-y, --yes', '信任此项目并直接执行计划及本机验收命令')
    .option('--in-place', '允许直接修改非 Git 或有未提交改动的目录')
    .option('-v, --verbose', '实时显示 agent 的原始输出')
    .option('--adaptive', '允许 Lead 在隔离任务的批次间调整后续计划')
    .option('--no-adaptive', '本次关闭动态计划调整')
    .option('--review', '本次执行后调用总结人（默认沿用团队设置）')
    .option('--no-review', '跳过执行后的审查总结')
    .option('--ping', '启动时测试每个 agent 是否已登录（会消耗少量额度）');

const sessionOpts = (f: SessionFlags) => ({
  adaptive: f.adaptive,
  inPlace: !!f.inPlace,
  yes: !!f.yes,
  verbose: !!f.verbose,
  review: f.review,
});

sessionFlags(program.command('chat', { isDefault: true }).description('进入对话（默认命令）'))
  .argument('[message...]', '第一句话（可选）')
  .action(async (message: string[], f: SessionFlags) => {
    const hub = await Hub.open(f.dir, { ping: f.ping });
    const files = await loadUploads(f.file ?? [], 'chat');
    await chatLoop(
      hub,
      { ...sessionOpts(f), files },
      message.join(' ') || (files.length ? '请分析附件并总结要点。' : undefined),
    );
  });

sessionFlags(program.command('run').description('一次性：Lead 出计划 → 你确认 → 执行'))
  .argument('<goal...>', '要做的事')
  .action(async (goal: string[], f: SessionFlags) => {
    const hub = await Hub.open(f.dir, { ping: f.ping });
    await runOnce(hub, goal.join(' '), { ...sessionOpts(f), files: await loadUploads(f.file ?? [], 'chat') });
  });

program
  .command('retry')
  .description('在新隔离副本里重跑失败及被跳过的任务，保留已交付的成果')
  .argument('<runId>', '历史运行编号')
  .option('-d, --dir <path>', '原项目目录', process.cwd())
  .option('-y, --yes', '信任此项目并直接执行任务及本机验收命令')
  .option('-v, --verbose', '实时显示 agent 的原始输出')
  .option('--adaptive', '允许 Lead 在隔离任务的批次间调整后续计划')
  .option('--no-adaptive', '本次关闭动态计划调整')
  .option('--review', '本次执行后调用总结人（默认沿用团队设置）')
  .option('--no-review', '跳过执行后的审查总结')
  .action(async (runId: string, f: SessionFlags) => {
    const hub = await Hub.open(f.dir);
    await retryFailedTasks(hub, runId, sessionOpts(f));
  });

attach(program.command('plan'))
  .description('只看 Lead 会怎么拆分和分配，不执行')
  .argument('<goal...>', '要做的事')
  .option('-d, --dir <path>', '项目目录', process.cwd())
  .action(async (goal: string[], f: { dir: string; file?: string[] }) => {
    const hub = await Hub.open(f.dir);
    await runOnce(hub, goal.join(' '), {
      files: await loadUploads(f.file ?? [], 'chat'),
      yes: false,
      verbose: false,
      review: false,
      planOnly: true,
    });
  });

attach(program.command('create'))
  .argument(
    '<mode>',
    Object.keys(MODES)
      .filter((m) => m !== 'chat')
      .join(' | '),
  )
  .argument('<prompt...>', '创作描述')
  .description('创作图片、视频、3D 模型或音乐，默认保存到当前目录')
  .option('--agent <name>', '本地渲染时负责设计的 Agent', 'codex')
  .option('--confirm-api', '确认向所选 API 发送描述和参考图并单独计费')
  .option('-o, --out <path>', '输出文件名，不覆盖现有文件')
  .action(
    async (
      mode: MediaMode,
      prompt: string[],
      f: { agent: string; file: string[]; out?: string; confirmApi?: boolean },
    ) => {
      if (!Object.hasOwn(MODES, mode) || mode === 'chat')
        throw new Error('未知创作模式，运行 agent-hub create --help 查看。');
      if (provider(mode) && !f.confirmApi)
        throw new Error('API 会独立计费并接收描述和参考图。确认后请加 --confirm-api。');
      const target = f.out && resolve(f.out);
      if (
        target &&
        (await access(target).then(
          () => true,
          () => false,
        ))
      )
        throw new Error('输出文件已存在，请换个文件名。');
      const files = await loadUploads(f.file, mode);
      const config = loadConfig(process.cwd());
      if (!isAgentId(f.agent)) throw new Error('未知的项目成员。');
      if (usageSettings(process.cwd()).mode === 'local-only') throw new Error('仅本地模式不调用媒体创作服务。');
      const agent = mediaAgent(mode, f.agent, config.enabledAgents);
      if (!provider(mode) && !agent) throw new Error('请先在团队中启用相应的创作成员。');
      const adapters = meteredAdapters(process.cwd(), createAdapters(config));
      const ac = new AbortController();
      const stop = () => ac.abort();
      process.once('SIGINT', stop);
      try {
        const output = await generateMedia(
          prompt.join(' '),
          { mode, files, agent, confirmApi: f.confirmApi },
          adapters,
          ac.signal,
        );
        const file = target || join(process.cwd(), `agent-hub-${Date.now()}.${output.ext}`);
        await writeFile(file, output.bytes, { flag: 'wx', mode: 0o600 });
        ui.ok(`${output.source} · ${file}（${output.ext}）`);
      } finally {
        process.off('SIGINT', stop);
      }
    },
  );

program
  .command('doctor')
  .description('检查已注册的 Agent 是否已安装、已登录')
  .option('--ping', '发一个很小的测试请求，确认真的能用（会消耗少量额度）')
  .action(async (f: { ping?: boolean }) => {
    const config = loadConfig(process.cwd());
    const adapters = createAdapters(config);
    if (f.ping) ui.info('每个已启用的服务会收到一次测试请求，可能产生费用。');
    const statuses = await Hub.detect(adapters, !!f.ping, applyUsageSettings(config,usageSettings(process.cwd())).enabledAgents);
    const hints = Object.fromEntries(AGENT_IDS.map(id => [id, adapters[id].installCommand])) as Record<AgentId, string>;
    ui.printStatuses(statuses, hints);
    ui.info(`\n配置文件：${userConfigPath()}（agent-hub config --init 生成）`);
  });

program
  .command('progress [runId]')
  .description('查看运行记录，默认显示最近一次执行')
  .option('-w, --watch', '每 3 秒刷新，退出查看不会停止任务')
  .action((id: string | undefined, opts: { watch?: boolean }) => printProgress(id, !!opts.watch));

program
  .command('login')
  .description('登录官方 CLI 账号或配置 DSH 的 API Key')
  .argument('<agent>', AGENT_IDS.join(' | '))
  .action(async (name: string) => {
    const adapter = createAdapters(loadConfig())[asAgent(name)];
    if (!adapter.installCommand) throw new Error(adapter.loginCommand().hint);
    if (adapter.id === 'dsh') prepareDshKeyFile();
    const { cmd, args, hint } = adapter.loginCommand();
    ui.info(hint);
    const code = await runInteractive(cmd, args);
    if (code === null) ui.error(`无法启动 ${cmd}，请先安装：agent-hub install ${name}`);
  });

program
  .command('install')
  .description('安装某个 agent 的官方命令行工具')
  .argument('<agent>', AGENT_IDS.join(' | '))
  .action(async (name: string) => {
    const adapter = createAdapters(loadConfig())[asAgent(name)];
    if (!adapter.installCommand) throw new Error(adapter.loginCommand().hint);
    console.log(`将运行：${pc.bold(adapter.installCommand)}`);
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question('继续吗？[y/N] ')).trim();
    rl.close();
    if (!/^y(es)?$/i.test(answer)) return ui.info('已取消。');
    const code = process.platform === 'win32'
      ? await runInteractive('powershell.exe', ['-NoProfile', '-Command', adapter.installCommand])
      : await runInteractive('/bin/sh', ['-c', adapter.installCommand]);
    if (code === 0) ui.ok(`安装完成。接着运行：agent-hub login ${name}`);
    else ui.error(`安装命令退出码 ${code}。可以把上面的命令复制到终端里手动运行。`);
  });

program
  .command('new')
  .description('新建一个项目文件夹（自带 git，agent 可以并行工作）')
  .argument('<name>', '项目名')
  .action(async (name: string) => {
    const dir = await createProject(name, loadConfig());
    ui.ok(`已创建 ${dir}`);
    ui.info(`开始：cd "${dir}" && agent-hub`);
  });

program.command('trust')
  .description('检查当前版本的项目执行设置，确认信任或撤销信任')
  .option('-d, --dir <path>','项目目录',process.cwd())
  .option('--revoke','撤销对这份配置的信任')
  .action(async (flags:{dir:string;revoke?:boolean})=>{
    const dir=resolve(flags.dir);
    const {trust}=projectConfig(dir);
    if(!trust){ui.info('此项目没有需要授权的执行配置。');return;}
    if(flags.revoke) {decideProjectConfig(dir,trust.fingerprint,false);ui.ok('已切换到限制模式。');return;}
    ui.info(JSON.stringify(join(dir,'.agent-hub.json'))+'\n'+trust.fields.map(f=>JSON.stringify(f)).join('\n'));
    if(trust.status==='trusted'){ui.info('已信任当前配置。');return;}
    if(!process.stdin.isTTY)throw new Error('请从交互式终端确认信任。');
    const rl=createInterface({input:process.stdin,output:process.stdout});
    try {
      const ok=await rl.question('这些选项可以指定本机执行的程序、参数和权限。已检查并信任这份配置？[y/N] ');
      const accept=/^y(es)?$/i.test(ok.trim());
      decideProjectConfig(dir,trust.fingerprint,accept);
      ui.info(accept?'已信任当前版本的配置。':'已保留限制模式。');
    } finally {rl.close();}
  });

program.hook('preAction',(_program,cmd)=>{
  if(!['chat','plan','run','retry','create','doctor','config'].includes(cmd.name()))return;
  const {trust}=projectConfig(resolve(cmd.opts().dir??process.cwd()));
  if(trust && trust.status!=='trusted')ui.warn('项目执行设置尚未授权，已忽略受限字段。请检查 .agent-hub.json 后在该目录运行 agent-hub trust。');
});

program
  .command('config')
  .description('查看或生成配置文件（改分配规则、并发数、模型等）')
  .option('--init', '生成一份带全部默认值的配置文件')
  .option('--force', '和 --init 一起用：覆盖已有配置')
  .action((f: { init?: boolean; force?: boolean }) => {
    if (f.init) ui.ok(`配置文件：${writeDefaultConfig(!!f.force)}`);
    console.log(JSON.stringify(loadConfig(process.cwd()), null, 2));
  });

program.parseAsync().catch((e: Error) => {
  if (e instanceof TeamUnavailableError) {
    ui.error((e.localOnly ? e.message : '没有已就绪的团队成员。') + '请在项目目录运行 agent-hub doctor 检查连接。');
    const accounts = e.members.filter(s => !agentMeta(s.id).connection);
    const cli = accounts.find(s => s.installed) ?? accounts[0];
    if (cli) {
      const id = providerId(cli.id);
      ui.info(cli.installed
        ? '请运行 agent-hub login ' + id
        : '请先运行 agent-hub install ' + id + '，再运行 agent-hub login ' + id);
    } else if (!e.localOnly && e.members.length) {
      ui.info('配置方法请运行 agent-hub login ' + providerId(e.members[0].id));
    }
  } else ui.error(e.message);
  process.exit(1);
});
