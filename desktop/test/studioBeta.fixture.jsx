// Offline host for the real workbench controls. No preload, agent, account or project.
import { createRoot } from 'react-dom/client';
import { WorkbenchProvider, TitleSlot, useWorkbenchTarget, workTarget } from '../src/components/workbench';
import { WorkIdentity } from '../src/components/workbench/WorkIdentity';
import { TeamStudio } from '../src/components/workbench/TeamStudio';
import { TitleBar } from '../src/components/TitleBar';
import { RoundView } from '../src/components/workSessions/RoundView';
import { DeliveryReport } from '../src/components/DeliveryReport';
import { studioBeta } from '../src/i18n/studioBeta';
import { english } from '../src/i18n/strings';
import { tr, setLanguage } from '../src/i18n';

Object.assign(english, studioBeta);
const root = createRoot(document.getElementById('root'));
const log = [];
const state = { lang:'zh-CN', theme:'light', kind:'work', phase:'pending', dir:'project-A',
  reviewed:true, help:true, memberCurrent:true, previous:false, failure:false, old:false, unconfirmed:false };
const en = () => state.lang==='en';
const text = (zh, english) => en() ? english : zh;
const lead = 'claude@Kit', worker = 'codex@Kit';
const config = { lead, reviewer:'gemini', enabledAgents:[lead,worker,'gemini','dsh'],
  agents:{claude:{},codex:{model:'inherited'},[worker]:{model:'gpt-5.4',effort:'high'},gemini:{},dsh:{}} };
const since = Date.now()-42000;
const base = 'a1b2c3d4e5678f901234567890abcdef1234abcd';
const head = '2e1f4a0ba987abcd5678ef901234567890abcdef';
const check = (name,state='passed') => ({name,state});
function round(id,phase,extra={}) {
  return {id,phase,taskId:'work',prompt:text('加上主题切换，保留现有筛选条件。','Add a theme switch and keep the current filters.'),
    started:since,files:[],checks:[],activity:[],message:'',from:base,
    ...(['running','waiting'].includes(phase)?{live:{stage:phase==='waiting'?'queued':'executing',since}}:{}),
    ...(phase==='checking'?{checkProgress:{name:'npm run test',index:1,total:2,started:since+500}}:{}),
    ...(['interrupted','pending','failed'].includes(phase)?{ended:since+30000}:{}),...extra};
}
function work(id,agent,title,last) {
  return {id,title,updated:last.ended??last.started,draft:'',
    member:{id:agent,label:agent,engine:'native',resume:'native',fingerprint:agent},rounds:[last],
    candidateId:last.canReview?last.id:undefined};
}
function permission(id,agent,question,extra) {
  return {id,phase:'waiting',query:{kind:'permission',question},participants:[{agent,title:'Review'}],...extra};
}
function Host() {
  const {dir,phase,kind,reviewed,failure,help,old,previous,unconfirmed}=state;
  const checks=[check('文件完整性'),check('静态入口与本地资源')];
  if(reviewed)checks.push(check('页面验收 · 布局'),check('页面验收 · 主题'),check('页面验收 · 筛选',failure?'failed':'passed'));
  const answer=text('新增了主题切换，筛选条件会保留。\n改动的文件：src/view.tsx\n迁移前请先备份本地数据。',
    'Added a theme switch that keeps the current filters.\nFiles: src/view.tsx\nBack up local data before migrating.');
  const result=phase==='pending' || phase==='failed';
  const version=old?undefined:head;
  const r=round('work-aaaa0001',phase,{...(result?{head:version,canReview:!old,files:['src/view.tsx'],
    checks,verification:failure?'failed':'passed',answer,calls:1,tokens:812,continuity:'verified'}:{}),
    guidance:unconfirmed?[{id:'one',text:'Prior',at:since,status:'rejected'},
      {id:'two',text:'Current',at:since+100,status:'unknown'}]:undefined});
  const s=work('selected',worker,text('优化主题切换与筛选','Theme switching and filters'),r);
  if(previous)s.rounds.unshift(round('work-zzzz0000','pending',{head:base,canReview:true,checks,verification:'passed'}));
  const sessions=[s,
    work('asking',worker,text('保存当前设置','Save current settings'),round('work-bbbb0002',help?'waiting':'running',{live:undefined})),
    work('queued','gemini',text('整理说明','Update the guide'),round('work-cccc0003','waiting')),
    work('recovered','dsh',text('同步颜色','Sync colors'),round('work-dddd0004','interrupted'))];
  const requests=help?[
    permission('allow-native',worker,text('允许读取设置吗？','Allow reading settings?'),{repairId:'work-bbbb0002'}),
    permission('allow-lead',lead,text('允许打开预览吗？','Allow opening a preview?'),{planning:true})]:[];
  const workspace={path:dir,activity:help?'thinking':'idle',messages:[],liveTasks:[],conversationId:'chat-1',
    activeAgent:lead,conversationTitle:text('主线规划','Main plan'),requests};
  const delivery={outcome:'pending',published:false,comparison:old?undefined:{mode:'worktree',base,head},
    verification:{files:['src/view.tsx'],checks,status:failure?'failed':'passed',repairs:[],baseline:[]}};
  const target=kind==='work'?{...workTarget(dir,s,r),live:!r.ended}:{dir,kind,id:kind==='lead'?'chat-1':'chat-2'};
  useWorkbenchTarget(target);
  return <main className="w-full h-full max-w-[960px] mx-auto bg-canvas text-ink text-xs flex flex-col min-w-0">
    <TitleBar project={{path:dir,name:'Notes',isGit:true,isClean:true}} activeTab="chat"
      projectActivity="idle" helpLabel="" hasResult={state.hasResult===true}/>
    <TitleSlot>
      {kind==='work'?<div className="flex-1 flex items-center min-w-0 gap-1">
        <span className="shrink-0 text-ink-muted">{tr("工作")}</span>
        <span className="truncate flex-1 text-[13px] font-medium">{s.title}</span>
        <WorkIdentity session={s} currentMember={state.memberCurrent}/>
      </div>:kind==='lead'?tr("主线"):tr("单独讨论")}
    </TitleSlot>
    <TeamStudio workspace={workspace} sessions={sessions} onOpen={t=>log.push(['open',t])}/>
    <article className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-3">
      {kind==='work'?s.rounds.map((round,i)=><RoundView key={round.id} current={round===r} candidate={s.candidateId===round.id}
        round={round} history={s.rounds} index={i+1} member="Kit" engine="native" review={id=>log.push(['review',id])}
        onInspect={tab=>log.push(['card',round.id,round.head,tab])}/>):kind==='lead'&&state.hasResult?
        <DeliveryReport runId="main-1" delivery={delivery}
          summary={{runId:'main-1',id:'summary',role:'review',reviewer:'claude',content:answer}}
          onInspect={tab=>log.push(['lead',tab])}/>:null}
    </article>
  </main>;
}
function render(patch={}) {
  Object.assign(state,patch);
  setLanguage(state.lang);
  document.documentElement.dataset.theme=state.theme;
  document.getElementById('root').style.width=state.narrow?'480px':'100%';
  root.render(<WorkbenchProvider key={state.lang+state.dir} config={config} dir={state.dir}
    onInspect={t=>log.push(['inspect',t])} onStudioTask={t=>log.push(['locate',t])}><Host/></WorkbenchProvider>);
}
const el=selector=>document.querySelector(selector);
const desk=agent=>el('[data-desk-agent="'+agent+'"]');
const buttons=root=>[...root.querySelectorAll('button')];
const btn=(title,root=document)=>buttons(root).find(b=>b.checkVisibility() &&
  [b.textContent.trim(), b.title, b.ariaLabel].includes(title));
Object.assign(window,{render,log,el,desk,buttons,btn,worker,lead,base,head,has:text=>document.body.innerText.includes(text)});
render();
