import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hub, type Plan } from '../src/core/index.js';
import { LeadCoordinator, bindTasks } from '../desktop/electron/coordination.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { reviewRecord } from '../src/core/review.js';
import { makeRepo, tempDir, MockAdapter, git } from './helpers.js';
import type { CoordinationSetup, CoordinationRecord, CoordinationAction } from '../desktop/src/shared/coordination.js';

let dir: string, home: string, projects: ProjectSessions, work: WorkCenter, lead: LeadCoordinator, worker: MockAdapter;
let plan: Plan, cid: string, mid: string;
let confirm: (s: string) => Promise<boolean>;
let fail = false;
const list = () => work.command(dir, { type: 'list' });
async function open() {
  const reviewer = new MockAdapter('claude', () => { throw Error('Unexpected reassignment dispatch'); });
  projects = new ProjectSessions(
    () => {},
    async (path) => Hub.open(path, { adapters: { codex: worker, claude: reviewer } }),
    async () => true,
  );
  await projects.open(dir);
  work = new WorkCenter(projects, async () => {
    throw Error('duplicate delegation confirmation');
  });
  projects.coordinating = (d) => work.isCoordinating(d);
  lead = new LeadCoordinator(projects, work, (s) => confirm(s));
}
async function prepare(message = '给记账应用增加账单搜索') {
  await projects.chat(dir, message);
  const s = projects.states[0];
  cid = s.conversationId;
  mid = s.messages.at(-1)!.id;
  const result = (await act({ type: 'prepare' })) as CoordinationSetup;
  expect(result.suggested.tasks[0].member).toBe('codex');
  return result;
}
function act(input: CoordinationAction) {
  return lead.handle(dir, cid, mid, input);
}
async function finish(id: string) {
  await vi.waitFor(() => expect(work.isCoordinating(dir)).toBe(false), { timeout: 30000 });
  return (await act({ type: 'status', id })) as CoordinationRecord;
}
beforeEach(async () => {
  home = tempDir();
  dir = makeRepo();
  fail = false;
  vi.stubEnv('AGENT_HUB_HOME', home);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ lead: 'codex', enabledAgents: ['codex'], review: false }));
  plan = {
    goal: '账单搜索',
    summary: '增加搜索',
    tasks: [
      {
        id: 'a',
        title: '筛选账单',
        type: 'backend',
        instructions: '新增 search.js',
        acceptance: '能找到午餐',
        dependsOn: [],
      },
    ],
  };
  worker = new MockAdapter(
    'codex',
    (_p, o) => {
      if (o.mode !== 'worker') return { text: JSON.stringify({ reply: '已整理分工', plan }) };
      if (fail) return { ok: false, exitCode: 1, error: 'test failure' };
      if (existsSync(join(o.cwd, 'ProjectsView.tsx'))) {
        const path = join(o.cwd, 'ProjectsView.tsx');
        const source = readFileSync(path, 'utf8')
          .replace('  const [runFilter,', '  const [activeOnly, setActiveOnly]=useState(false);\n  const [runFilter,')
          .replace(
            '{filteredProjects.map((proj) => {',
            "{filteredProjects.filter(p=>!activeOnly || p.path===currentProject?.path || (projectActivities[p.path]??'idle')!=='idle' || sessions[p.path]?.requests?.length).map((proj) => {",
          )
          .replace(
            '{tr("项目工作区")}</h2>',
            '{tr("项目工作区")}</h2><label><input type="checkbox" checked={activeOnly} onChange={e=>setActiveOnly(e.target.checked)}/>只看活跃项目</label>',
          );
        writeFileSync(path, source);
        return { sessionId: randomUUID(), text: '已添加活跃筛选', tokens: 11 };
      }
      writeFileSync(join(o.cwd, 'search.js'), 'export const find = (rows, q) => rows.filter(x => x.includes(q))');
      return { sessionId: randomUUID(), text: '已修改', tokens: 8 };
    },
    { version: 'codex-cli 0.179.0' },
  );
  confirm = async () => true;
  await open();
});
afterEach(async () => {
  work.stopAllCoordinations();
  projects.stopAll();
  await vi.waitFor(() => expect(work.isCoordinating(dir)).toBe(false), { timeout: 30000 });
  vi.unstubAllEnvs();
  for (const p of [home, dir]) rmSync(p, { recursive: true, force: true, maxRetries: 3 });
});
it('honors discussion-only requests even when the Lead proposes work', async () => {
  await projects.chat(dir, '先讨论一下，先别改代码');
  const state = projects.states[0];
  expect(state.messages.at(-1)?.content).toContain('只讨论');
  expect(state.messages.at(-1)?.plan).toBeUndefined();
  expect(worker.calls).toHaveLength(1);
});
it('pins the approval, dispatches once, persists status across reopen and excludes legacy execution', async () => {
  const p = await prepare();
  const action = { type: 'start', revision: p.revision, choice: p.suggested } as const;
  confirm = async (text) => {
    expect(text).toContain('能找到午餐');
    await expect(act(action)).rejects.toThrow(/当前确认/);
    return true;
  };
  const started = (await act(action)) as CoordinationRecord;
  const record = await finish(started.grant.id);
  expect(record.phase, JSON.stringify(record)).toBe('completed');
  expect(record.calls).toBe(1);
  expect(record.tasks[0].round?.files).toEqual(['search.js']);
  expect(existsSync(join(dir, 'search.js'))).toBe(false);
  await open();
  expect(projects.states[0].messages.at(-1)).toMatchObject({
    coordinationId: record.grant.id,
    planDecision: 'executed',
  });
  await expect(act(action)).rejects.toThrow();
  expect(() => projects.coordinationContext(dir, cid).workspace.pendingPlan(mid)).toThrow();
  await expect(lead.handle(dir, cid + 'x', mid, { type: 'status', id: record.grant.id })).rejects.toThrow();
  expect((await finish(record.grant.id)).calls).toBe(1);
  expect(worker.calls).toHaveLength(2);
});
it('allows drafts on a dirty tree but never work; appends without sending or losing previous text', async () => {
  writeFileSync(join(dir, 'scratch.txt'), 'mine');
  const state = list();
  const m = state.members[0];
  const session = work.command(dir, {
    type: 'create',
    member: m.id,
    projectKey: state.projectKey,
    fingerprint: m.fingerprint,
  }).sessions[0];
  work.command(dir, { type: 'draft', id: session.id, projectKey: state.projectKey, text: '保留我的问题' });
  const p = await prepare();
  expect(p.draftOnly).toBe(true);
  const choice = p.suggested;
  choice.tasks[0].sessionId = session.id;
  await expect(act({ type: 'start', choice, revision: p.revision })).rejects.toThrow(/Git/);
  expect(await act({ type: 'draft', choice, revision: p.revision })).toMatchObject({ phase: 'draft', calls: 0 });
  expect(list().sessions[0].draft).toMatch(/保留我的问题[\s\S]*能找到午餐/);
  expect(worker.calls).toHaveLength(1);
});
it.each(['decline', 'edit', 'permission', 'account'])('blocks changes around confirmation: %s', async (mode) => {
  const p = await prepare();
  confirm = async () => {
    if (mode === 'edit') writeFileSync(join(dir, 'mine.txt'), 'keep');
    if (mode === 'permission') await projects.setPermissionMode(dir, 'ask');
    if (mode === 'account')
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ lead: 'codex', enabledAgents: ['codex'], review: false, concurrency: 2 }),
      );
    return mode !== 'decline';
  };
  await expect(act({ type: 'start', choice: p.suggested, revision: p.revision })).rejects.toThrow();
  expect(worker.calls).toHaveLength(1);
  expect(list().sessions).toHaveLength(0);
  expect(projects.states[0].messages.at(-1)!.planDecision).toBe('pending');
});
it('never dispatches a forged recipient, process command, or broken dependency', async () => {
  plan.tasks.push({ ...plan.tasks[0], title: '测试搜索', id: 'b', dependsOn: ['a'] });
  const p = await prepare(),
    choice = p.suggested;
  expect(choice.afterFirst).toBe(true);
  expect(() => bindTasks(plan, p, { ...choice, afterFirst: false })).toThrow();
  expect(() =>
    bindTasks(plan, p, { ...choice, afterFirst: false, combine: false, tasks: choice.tasks.slice(1) }),
  ).toThrow();
  expect(() =>
    validateIpc('hub:coordinate', [
      dir,
      cid,
      mid,
      { type: 'draft', revision: p.revision, choice: { ...choice, command: 'launch' } },
    ]),
  ).toThrow();
  choice.tasks[0].member = 'claude';
  await expect(act({ type: 'start', revision: p.revision, choice })).rejects.toThrow();
  expect(worker.calls).toHaveLength(1);
});
it('turns failure into one editable repair draft without sending a request', async () => {
  const p = await prepare();
  fail = true;
  const rec = (await act({ type: 'start', choice: p.suggested, revision: p.revision })) as CoordinationRecord;
  const record = await finish(rec.grant.id);
  expect(record.phase).toBe('failed');
  const repair = { type: 'repair', taskId: 'a', id: rec.grant.id } as const;
  await act(repair);
  expect(list().sessions[0].draft).toContain('修复草稿');
  await expect(act(repair)).rejects.toThrow();
  expect(worker.calls).toHaveLength(2);
});

// Exercise a real Hub source file only in a disposable repository. No account,
// extra project history, other worker, manual branch name or commit ID needed.
it('proposes the active-project filter against a copy of ProjectsView without changing the source', async () => {
  const source = readFileSync('desktop/src/components/ProjectsView.tsx', 'utf8');
  const src = join(dir, 'ProjectsView.tsx');
  writeFileSync(src, source);
  git(dir, 'add', 'ProjectsView.tsx');
  git(dir, 'commit', '-m', 'add project view');
  plan = {
    goal: '只看活跃项目',
    summary: '保留当前项目',
    tasks: [
      {
        id: 'filter',
        title: '筛选活跃项目',
        agent: 'codex',
        type: 'frontend',
        dependsOn: [],
        instructions: '修改 ProjectsView.tsx，增加筛选开关并保留当前项目。',
        acceptance: '工作中、等待协助和当前项目保留，隐藏其余空闲项目。',
      },
    ],
  };
  const p = await prepare(plan.goal);
  const r = (await act({ type: 'start', choice: p.suggested, revision: p.revision })) as CoordinationRecord;
  const output = await finish(r.grant.id);
  expect(output.phase, output.message).toBe('completed');
  expect(output.calls).toBe(1);
  const round = output.tasks[0].round!;
  const candidate = readFileSync(join(reviewRecord(round.id).target, 'ProjectsView.tsx'), 'utf8');
  expect(candidate).toContain('只看活跃项目');
  expect(candidate).toContain('sessions[p.path]?.requests?.length');
  expect(candidate).toContain('p.path===currentProject?.path');
  expect(candidate).toContain("projectActivities[p.path]??'idle'");
  expect(readFileSync(src, 'utf8')).toBe(source);
  expect(worker.calls).toHaveLength(2);
}, 60000);
it('rejects two independent edits to the same file until ordered', async () => {
  plan.tasks.push({ ...plan.tasks[0], id: 'b', title: '测试', instructions: '修改 SEARCH.js' });
  const setup = await prepare();
  expect(setup.forcedSequence).toContain('相同');
  expect(() => bindTasks(plan, setup, { ...setup.suggested, afterFirst: false })).toThrow();
});
it('blocks a second job, permission change and project removal between worker turns', async () => {
  projects.coordinating = () => true;
  expect(projects.busy).toBe(true);
  expect(() => projects.assertFree(dir)).toThrow();
  await expect(projects.setPermissionMode(dir, 'ask')).rejects.toThrow();
  const remove = vi.fn(async () => undefined);
  await expect(projects.remove(dir, remove)).rejects.toThrow();
  expect(remove).not.toHaveBeenCalled();
});

it('offers a version-bound handoff, confirms only the reviewed text, and never dispatches the new draft', async () => {
  projects.stopAll();
  writeFileSync(join(home, 'config.json'), JSON.stringify({lead:'codex',enabledAgents:['codex','claude'],review:false}));
  await open();
  plan.tasks[0].agent='codex';
  const setup=await prepare();
  expect(setup.advice?.criteria[0]).toMatchObject({state:'planned',acceptance:'能找到午餐'});
  fail=true;
  const {grant}=await act({type:'start',revision:setup.revision,choice:setup.suggested}) as CoordinationRecord;
  const record=await finish(grant.id);
  const offer=record.advice?.offers?.[0];
  expect(offer?.members.map(m=>m.id)).toEqual(['claude']);
  expect(offer?.text).toContain('能找到午餐');
  expect(offer?.text).not.toContain('test failure');
  const command={type:'reassign',id:grant.id,taskId:'a',member:'claude',fingerprint:offer!.members[0].fingerprint,revision:offer!.revision} as const;
  const calls=worker.calls.length;
  await expect(act({...command,revision:'0'.repeat(64)})).rejects.toThrow();
  await expect(act({...command,fingerprint:'0'.repeat(64)})).rejects.toThrow();
  await expect(act({...command,text:'do something else'} as CoordinationAction)).rejects.toThrow();
  const first=list().sessions[0];
  work.command(dir,{type:'draft',projectKey:grant.projectKey,id:first.id,text:'用户的原稿'});
  await expect(act(command)).rejects.toThrow();
  const fresh=(await finish(grant.id)).advice!.offers![0];
  const next={...command,revision:fresh.revision};
  const updated=await act(next) as CoordinationRecord;
  expect(updated.tasks[0].reassigned?.member).toBe('claude');
  expect(updated.advice?.offers ?? []).toEqual([]);
  expect(list().sessions.find(s=>s.id===first.id)?.draft).toBe('用户的原稿');
  expect(list().sessions.find(s=>s.id===updated.tasks[0].reassigned?.sessionId)).toMatchObject({draft:fresh.text,rounds:[]});
  expect(worker.calls).toHaveLength(calls);
  await expect(act(next)).rejects.toThrow();
  await expect(act({type:'repair',id:grant.id,taskId:'a'})).rejects.toThrow();
  expect(list().sessions).toHaveLength(2);
});
