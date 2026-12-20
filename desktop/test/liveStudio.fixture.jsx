import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { LiveActivity } from '../src/components/LiveActivity';
import { BoardView } from '../src/components/BoardView';
import { MascotModeContext } from '../src/components/pixel/registry';
import { TaskActions } from '../src/components/TaskActions';
import { Pause, Play } from 'lucide-react';

const root = createRoot(document.getElementById('root'));
const now = Date.now();
const record = (agent, id, title, extra = {}) => ({
  task: { id, title, type:'frontend', dependsOn:[], instructions:'' }, agent, reason:'', waveIndex:0, status:'running',
  startedAt:now - 82000, output:'RAW_OUTPUT_ONLY_IN_LOG', filesChanged:[], ...extra,
});
const step = (label, age, files) => ({ time:now-age, label, agent:'codex', files });
const api = record('codex','api','接入作品列表与分类筛选', {
  steps:[step('读取文件',51000), step('编辑文件',32000), step('文件发生变化',14000,['src/gallery.ts','src/filter.ts']),
    step('文件发生变化',6000,['src/gallery.ts']), step('执行命令',1000)],
});
const copy = record('claude','copy','确认首页文案与联系方式',{startedAt:now-720000});
const pause = record('gemini','layout','适配手机和平板布局',{startedAt:now-840000, control:{phase:'paused',reason:'用户已暂停此任务'}});
const quiet = record('kimi','audit','检查页面加载性能',{startedAt:now-540000,lastOutputAt:now-364000});
const queued = record('codex','test','运行页面测试',{status:'queued', waveIndex:1, task:{...api.task,id:'test',title:'运行页面测试',dependsOn:['api']}});
const failed = record('claude','assets','生成项目预览图',{status:'failed',error:'执行超时，PRIVATE_ERROR_DETAIL', durationMs:94000});
const done = record('gemini','theme','整理配色',{status:'done',filesChanged:['src/colors.css'],durationMs:64000,steps:[step('文件发生变化',65000,['obsolete.css'])]});
const help = { id:'ask-copy', runId:'studio', phase:'waiting', created:now-70000,
  participants:[{agent:'claude',taskId:'copy',title:copy.task.title}],query:{kind:'input',question:'首页要展示哪个邮箱？'} };
const config = {lead:'claude',reviewer:'gemini'};
window.events = [];
window.el = selector => document.querySelector(selector);
window.card = id => el('[data-studio-task="'+id+'"]');
window.button = text => [...document.querySelectorAll('button')].find(b => b.innerText.trim()===text);
window.render = ({ board=false, scenario='mixed', mode='always', controls=true, width=760 }={}) => {
  let tasks = [api,copy,pause,quiet,queued,failed,done];
  let requests = [help];
  if (scenario==='waiting') tasks = [copy,pause,queued];
  if (scenario==='paused') { tasks = [pause]; requests = []; }
  if (scenario==='lead') { tasks = []; requests = []; }
  if (scenario==='meeting') { tasks = []; requests = [{...help,participants:[{agent:'claude',title:'评审'}]}]; }
  if (scenario==='control') {
    requests = [];
    tasks = ['pausing','paused','blocked','stopping','disabled','running'].map((phase,i) =>
      record(i % 2 ? 'codex':'claude',phase, '长标题'.repeat(55),{
        startedAt: now - 720000,
        control:{phase,reason:'原因-'+phase,issue:phase==='blocked'?{kind:'timeout',title:'等待授权',detail:'请核对执行权限'}:undefined},
        steps:[step('读取文件',1100,['folder/'.repeat(70)+'file.ts'])],
      }));
    tasks.push(record('gemini','retry','重试任务',{startedAt:now-780000,retries:[{started:false,number:1,reason:'网络中断'}]}));
  }
  const renderTaskControls = controls ? id => {
    if (['assets','theme','test'].includes(id)) return null;
    if (controls === 'real') {
      if (id === 'copy') return null;
      const task = tasks.find(t => t.task.id === id);
      const control = {
        phase: 'running', ...task.control, taskId: id, agent: task.agent, runId: '20261220-000100-e123',
        token: '832cb652-15ef-486c-b390-83c2c38092aa',
        actions: [id === 'layout' ? 'resume' : 'pause', 'handoff', 'stop'],
        targets: [{ agent: 'claude', model: 'Sonnet', service: 'Anthropic' }],
      };
      return <TaskActions key={id} title={task.task.title} control={control} accounts={()=>{}}
        dispatch={async command=>{events.push(command)}}/>;
    }
    const paused = tasks.find(t=>t.task.id===id)?.control?.phase==='paused';
    return <button type="button" data-control={id} onClick={()=>events.push('control-'+id)}
      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-hover text-ink-secondary ml-auto cursor-pointer">
      {paused?<Play size={12}/>:<Pause size={12}/>}{paused?'继续':'暂停'}
    </button>;
  } : undefined;
  const props = {renderTaskControls, onRequest:id=>events.push('request-'+id)};
  const state = { runId:'studio',runMode:'worktree',requests,activity:tasks.length?'running':'thinking',
    phase:tasks.length?'执行第 1/2 批任务':'分析需求',liveTasks:tasks,jobStartedAt:now-680000,messages:[] };
  flushSync(()=>root.render(<MascotModeContext.Provider value={mode}>
    <main style={{ width, maxWidth:'100%', margin:'auto', height:'100vh',paddingTop:16 }}>
      {board ? <BoardView {...props} tasks={tasks} requests={requests} onGoChat={()=>events.push('chat')} isRunning
        runId="studio" mode="worktree" planTitle="个人作品集 · 首页改版" warnings={[]}/> :
        <LiveActivity {...props} state={state} config={config} openBoard={()=>events.push('board')} />}
    </main>
  </MascotModeContext.Provider>));
};
window.render();
