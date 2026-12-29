// Run after desktop:build on macOS. Only the native window is simulated.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync, mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, handlers, sender, dialog } from './electron-stub.mjs';

const main = resolve('desktop/dist-electron/main.mjs');
assert.ok(existsSync(main), '请在仓库根目录先运行 npm run desktop:build');
assert.equal(process.platform, 'darwin', '这份桌面外壳模拟针对 macOS');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-hub-smoke-')));
const data = join(root, 'data');
const projectsDir = join(root, 'projects');
const agents = Object.fromEntries(
  ['claude', 'codex', 'gemini', 'kimi', 'dsh'].map((id) => [id, { bin: join(root, 'no-cli-' + id) }]),
);
for (const key of Object.keys(process.env)) {
  if (!['PATH', 'TMPDIR', 'LANG', 'LC_ALL'].includes(key)) delete process.env[key];
}
Object.assign(process.env, { HOME: root, AGENT_HUB_HOME: data, npm_config_offline: 'true' });
globalThis.fetch = async () => {
  throw Error('测试禁止使用外部连接');
};
// The default-name login path must always select our isolated fixture.
process.env.PATH = root + ':' + process.env.PATH;
mkdirSync(data);
writeFileSync(join(data, 'config.json'), JSON.stringify({ agents, projectsDir }));
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return { shortCircuit: true, url: new URL('./electron-stub.mjs', import.meta.url).href };
    }
    return nextResolve(specifier, context);
  },
});
const services = ['compatible', 'qwen', 'minimax', 'glm', 'grok', 'doubao'];
const invoke = (name, ...args) => handlers.get('hub:' + name)({ sender, senderFrame: sender.mainFrame }, ...args);
const check = async (name, test) => {
  try {
    await test();
    console.log('PASS', name);
  } catch (err) {
    process.exitCode = 1;
    console.error('FAIL', name, err.message);
  }
};
try {
  await import(pathToFileURL(main).href);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await invoke('getMeta')).projectsDir, projectsDir);
  assert.equal((await invoke('listProjects')).length, 0);
  await check('首次检测返回 CLI、本地模型和自定义接口', async () => {
    const statuses = await invoke('detectAgents', false, undefined);
    for (const id of [...Object.keys(agents), 'ollama', 'lmstudio', ...services]) {
      const item = statuses.find((s) => s.id === id);
      assert.ok(item, '缺少 ' + id);
      assert.notEqual(item.auth, 'ok');
      if (!agents[id]) assert.equal(item.loginCommandText, '');
      else assert.ok(item.loginCommandText);
    }
  });
  await check('未登录也可以新建并进入项目', async () => {
    const p = await invoke('createProject', { name: 'sample', initGit: false });
    const result = await invoke('openProject', p.path);
    assert.equal(result.project.path, p.path);
    const overview = await invoke('projectOverview');
    assert.deepEqual(overview.runs, []);
    assert.deepEqual(
      overview.projects.map((item) => item.path),
      [p.path],
    );
    assert.equal(result.leadReady, false);
  });
  await check('Mac 目录确认仅接受选择的原目录，取消、误选或替换不会导入',async()=>{
    const dir=join(root,'external'),other=join(root,'other');
    mkdirSync(dir);
    mkdirSync(other);
    writeFileSync(join(dir,'PROJECT.md'),'keep me');
    const importFolder=()=>invoke('createProject',{name:'external',existingDir:dir,initGit:false});
    const choose=cb=>{dialog.showOpenDialog=async(_win,opt)=>{
      assert.equal(opt.defaultPath,dir);
      assert.deepEqual(opt.properties,['openDirectory','dontAddToRecent']);
      const file=cb();
      return {canceled:!file,filePaths:file?[file]:[]};
    }};
    try {
      choose(()=>undefined);
      await assert.rejects(importFolder());
      choose(()=>other);
      await assert.rejects(importFolder());
      assert.ok(!(await invoke('projectOverview')).projects.some(p=>p.path===dir||p.path===other));
      choose(()=>dir);
      const project=await importFolder();
      assert.equal(project.path,dir);
      assert.equal(readFileSync(join(dir,'PROJECT.md'),'utf8'),'keep me');
      const opened=await invoke('openProject',dir);
      const key=opened.project.projectKey;
      assert.ok(key);
      const confirm=()=>invoke('confirmProjectFolder',dir,key);
      assert.equal(await confirm(),true);
      choose(()=>undefined);
      assert.equal(await confirm(),false);
      choose(()=>other);
      await assert.rejects(confirm());
      choose(()=>{renameSync(dir,dir+'-old');mkdirSync(dir);return dir;});
      await assert.rejects(confirm());
      await assert.rejects(confirm());
      assert.equal(readFileSync(join(dir+'-old','PROJECT.md'),'utf8'),'keep me');
    }finally{delete dialog.showOpenDialog;}
  });
  await check('没有 API 配置时返回未连接状态', async () => {
    for (const id of services) {
      const status = await invoke('testAgent', id, undefined);
      assert.equal(status.id, id);
      assert.equal(status.loginCommandText, '');
      assert.notEqual(status.auth, 'ok');
    }
  });
  await check('单个 CLI 可用时，实际测试与免调用检测分开', async () => {
    writeFileSync(
      agents.codex.bin,
      `#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 1.0' ;;
  login) echo 'Logged in using fixture' ;;
  exec)
    case "$PWD" in */agent-hub-ping-*) ;; *) exit 25 ;; esac
    cat >/dev/null
    while [ "$#" -gt 1 ]; do
      if [ "$1" = "-o" ]; then echo 'OK' > "$2"; exit 0; fi
      shift
    done
    exit 1 ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o700 },
    );
    const detected = await invoke('detectAgents', false);
    const codex = detected.find((s) => s.id === 'codex');
    assert.equal(codex.auth, 'ok');
    assert.ok(!codex.pingPassed);
    const tested = await invoke('detectAgents', true);
    assert.deepEqual(
      tested.filter((s) => s.pingPassed).map((s) => s.id),
      ['codex'],
    );
    assert.ok((await invoke('openProject', join(projectsDir, 'sample'))).leadReady);
  });
  await check('全局关闭后不检测、不测试、不查额度，重新开启不改项目团队', async () => {
    const path = join(projectsDir, 'sample');
    const before = (await invoke('openProject', path)).config.effective;
    const changes = [];
    const original = sender.send;
    sender.send = (topic,...args) => { if (topic === 'hub:connectionChange') changes.push(args); };
    try {
      assert.ok((await invoke('connectionAction','codex','disable')).ok);
      assert.equal((await invoke('openProject',path)).leadReady,false);
      assert.equal((await invoke('detectAgents',true,path)).find(s=>s.id==='codex').disabled,true);
      await assert.rejects(invoke('testAgent','codex',path),/已关闭/);
      assert.deepEqual(await invoke('getQuotas', true, path, ['codex']), []);
      assert.equal((await invoke('connectionAction','codex','inspect')).status.auth,'ok');
      assert.equal(await invoke('connectionProgress','codex'),null);
      await assert.rejects(invoke('connectionAction','codex@person','enable'), /参数/);
      assert.ok((await invoke('connectionAction','codex','enable')).ok);
      const restored = await invoke('openProject',path);
      assert.equal(restored.leadReady,true);
      assert.deepEqual(restored.config.effective,before);
      assert.deepEqual(changes,[['codex',true],['codex',false]]);
      assert.equal((await invoke('testAgent','codex',path)).pingTarget,'codex');
    } finally { sender.send = original; }
  });
  await check('原生连接使用独立目录，取消不启用，成功后仅复查、不自动测试', async () => {
    const config = join(data, 'config.json');
    const original = readFileSync(config, 'utf8');
    assert.equal(process.env.PATH.split(':')[0], root);
    writeFileSync(join(root,'codex'), `#!/bin/sh
case "$*" in
  --version) echo 'codex-cli 1.0' ;;
  'login status')
    if [ -f "$HOME/signed-in" ]; then echo 'Logged in'; else echo 'Not logged in'; exit 1; fi ;;
  login)
    case "$PWD" in */hub-connect-*) ;; *) exit 3 ;; esac
    echo 'https://invalid.test/?secret=fixture' >&2
    echo "$PWD" > "$HOME/login-at"
    if [ ! -f "$HOME/allow" ]; then exec /bin/sleep 30; fi
    touch "$HOME/signed-in" ;;
  *) touch "$HOME/unexpected"; exit 5 ;;
esac
`,{mode:0o700});
    writeFileSync(config,JSON.stringify({agents:{...agents,codex:{bin:'codex'}},projectsDir}));
    const act = action => invoke('connectionAction','codex',action);
    try {
      assert.equal((await act('disable')).ok,true);
      assert.equal((await act('inspect')).status.auth,'missing');
      const pending=act('login');
      const marker=join(root,'login-at');
      for(let tries=0; tries<150 && !existsSync(marker); tries++)
        await new Promise(resolve=>setTimeout(resolve,20));
      const progress = await invoke('connectionProgress','codex');
      await act('cancel');
      assert.equal((await pending).ok,false);
      assert.ok(existsSync(marker));
      assert.ok(progress?.message);
      assert.doesNotMatch(JSON.stringify(progress), /invalid|secret|fixture|https:/);
      assert.equal(existsSync(readFileSync(marker,'utf8').trim()),false);
      assert.equal((await act('enable')).ok,false);
      writeFileSync(join(root,'allow'),'');
      const result=await act('login');
      assert.ok(result.ok);
      assert.doesNotMatch(JSON.stringify(result),/invalid|secret|fixture|https:/);
      assert.equal(await invoke('connectionProgress','codex'),null);
      assert.equal((await act('enable')).status.auth,'ok');
      assert.equal(existsSync(join(root,'unexpected')),false);
    } finally { writeFileSync(config,original); }
  });
  await check('新手向导只允许当前窗口选定存放位置，拦截重复和过时请求', async () => {
    const dest=join(root,'first-run-parent');
    mkdirSync(dest);
    const original=sender.mainFrame;
    try {
      const report=await invoke('setupCheck');
      assert.equal(report.storage,'ready');
      assert.doesNotMatch(JSON.stringify(report),/agent-hub-smoke/);
      await assert.rejects(invoke('setupCheck',dest));
      await assert.rejects(invoke('createStarter',{dir:dest}));
      let finish, opened=0;
      dialog.showOpenDialog=(_win,opt)=>{
        opened++;
        assert.ok(opt.properties.includes('openDirectory'));
        return new Promise(resolve=>{finish=resolve;});
      };
      const first=invoke('createStarter');
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(opened,1);
      assert.deepEqual(await invoke('createStarter'),{ok:false,reason:'busy'});
      assert.equal(opened,1);
      sender.mainFrame={isDestroyed:()=>false};
      finish({canceled:false,filePaths:[dest]});
      assert.deepEqual(await first,{ok:false,reason:'cancelled'});
      assert.equal(existsSync(join(dest,'Agent-Hub-Starter')),false);
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dest,data]});
      assert.deepEqual(await invoke('createStarter'),{ok:false,reason:'location'});
      dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]});
      assert.deepEqual(await invoke('createStarter'),{ok:false,reason:'cancelled'});
    } finally { sender.mainFrame=original; delete dialog.showOpenDialog; }
  });
  await check('Git 初始化中断后允许原目录续建一次，保留用户内容与团队', async () => {
    const previousPath = process.env.PATH;
    writeFileSync(join(root, 'git'), '#!/bin/sh\n[ "$1" = "--version" ] || exit 13\necho "git version 2.43.0"\n', {
      mode: 0o700,
    });
    process.env.PATH = root + ':' + previousPath;
    const team = { lead: 'codex', enabledAgents: ['codex'] };
    try {
      const partial = await invoke('createProject', { name: 'partial', initGit: true, context: 'note' }, team);
      assert.match(partial.setupError, /Git/);
      assert.equal(partial.path, join(projectsDir, 'partial'));
      const note = join(partial.path, 'PROJECT.md');
      assert.match(readFileSync(note, 'utf8'), /note/);
      writeFileSync(note, 'user content');
      const input = { name: 'partial', existingDir: partial.path, initGit: false };
      const project = await invoke('createProject', input, team);
      assert.equal(project.path, partial.path);
      assert.equal(readFileSync(note, 'utf8'), 'user content');
      await assert.rejects(invoke('createProject', input, team), /保留原团队/);
      assert.deepEqual((await invoke('openProject', project.path)).config.effective.enabledAgents, ['codex']);
    } finally {
      process.env.PATH = previousPath;
    }
  });
} finally {
  app.emit('will-quit');
  rmSync(root, { recursive: true, force: true });
}
