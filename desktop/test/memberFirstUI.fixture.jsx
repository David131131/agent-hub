// Local fake host with durable state across React remounts, no real account or network.
import { createRoot } from 'react-dom/client';
import { ConsultationWorkspace } from '../src/components/consultations';
import {useState} from 'react';
import {WorkbenchProvider} from '../src/components/workbench';
import {Sidebar} from '../src/components/Sidebar';
import {TitleBar} from '../src/components/TitleBar';
import {TeamButton,TeamPicker} from '../src/components/TeamPicker';
import {ConversationBar} from '../src/components/ConversationBar';
import {ModelPickerBar} from '../src/components/ModelPickerBar';
import {MemberModel} from '../src/components/workbench/MemberModel';

const root = createRoot(document.getElementById('root'));
const actions = [], delayed = [], flags = {};
const all = type => actions.filter(e=>e.type===type);
const el = selector=>document.querySelector(selector);
const btn = text=>[...(el('dialog[open]')||document).querySelectorAll('button')].find(b=>
  b.checkVisibility({visibilityProperty:true}) && [b.ariaLabel,b.title,b.textContent.trim()].includes(text));
const field = label=>el('[aria-label="'+label+'"]');
const has = text=>document.body.innerText.includes(text);
function change(label,value){
  const node=field(label);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value);
  node.dispatchEvent(new Event(node.nodeName==='SELECT'?'change':'input',{bubbles:true}));
}
const codex = {id:'codex',label:'Codex',engine:'native',resume:'native',fingerprint:'codex-a',liveInput:true};
const claude = {...codex,id:'claude',label:'Claude',fingerprint:'claude-a',liveInput:false};
const gemini = {id:'gemini',name:'Gemini',engine:'native',continuation:'native',fingerprint:'gemini-a',images:true};
const reviewer={...gemini,id:'kimi',name:'Kimi',engine:'api',fingerprint:'kimi-r',continuation:'transcript'};
const first = {id:'run-1',taskId:'filter-1',phase:'pending',message:'候选版本已保存，等待你审阅。',
  prompt:'给项目列表加一个「只看活跃项目」开关，刷新页面后保留我的选择。',ended:1751100001000,started:1751100000000,from:'a2345678d654654',head:'a94d2536bc759fc',
  answer:'已在项目列表顶部添加筛选开关。开启后只显示正在执行或等待协助的项目，刷新页面时会沿用上次选择。',
  activity:['读取项目列表','修改侧边栏','运行筛选回归测试'],files:['src/ProjectList.tsx','test/projectFilter.test.ts'],
  checks:[{name:'项目筛选回归',state:'passed',durationMs:32,detail:'4 项断言全部通过'}],verification:'passed',calls:1,tokens:842,canReview:true};
const work={projectKey:'project-a',revision:1,members:[codex,claude,{...codex,id:'dsh',label:'DSH',blocked:'尚未授权'}],remaining:8,sessions:[
  {id:'filter',member:{...codex,liveInput:undefined},title:'只看活跃项目',draft:'保留我的配色',updated:4,candidateId:first.id,rounds:[first]},
  {id:'second',member:codex,title:'搜索快捷键',draft:'原有草稿',updated:1,rounds:[]},
  {id:'former',member:{...codex,fingerprint:'old'},title:'旧绑定的工作',draft:'',updated:0,rounds:[]},
]};
const consult={projectKey:'discussions-a',revision:1,members:[gemini,reviewer,{...gemini,id:'codex',fingerprint:'read-codex',name:'Codex'},{...gemini,id:'claude',name:'Claude'},{...gemini,id:'dsh',name:'DSH',blocked:'尚未登录'}],topics:[
  {id:'design',member:gemini,title:'空白页引导',draft:'',phase:'idle',updated:3,calls:1,messages:[
    {id:'a1',role:'assistant',text:'建议只保留一个主按钮，其他操作放在次要位置。',at:1751100000100}]},
]};
const wsListeners=new Set(), topicListeners=new Set();
const last=()=>work.sessions[0].rounds.at(-1);
function patch(fn){fn(last(),work);work.revision++;wsListeners.forEach(fn=>fn('A'));}
function reply(){
  consult.topics[0].messages.push({id:'a2',role:'assistant',at:Date.now(),text:'可以增加简短提示。'});
  consult.revision++;
  topicListeners.forEach(fn=>fn('A'));
}

const client = {
  onWorkSessions(fn){wsListeners.add(fn);return ()=>wsListeners.delete(fn);},
  onConsultations(fn){topicListeners.add(fn);return ()=>topicListeners.delete(fn);},
  async consultations(path,command) {
    if(command.type==='list' && flags.offline)throw Error('读取失败');
    if(path!=='A')return {...consult,projectKey:'project-b',topics:[]};
    if(command.type!=='list' && command.projectKey!==consult.projectKey)throw Error('错误的讨论范围');
    if(command.type==='send'){actions.push(command);throw Error('Unexpected live send');}
    if(command.type==='create'){
      actions.push({...command,type:'create-topic'});
      const member=consult.members.find(m=>m.id===command.member);
      consult.topics.unshift({id:'new-topic',member,title:'新问题',messages:[],draft:'',phase:'idle',updated:8,calls:0});
      consult.revision++;
    }
    if(command.type==='stop'){
      actions.push({...command,type:'stop-consult'});
      Object.assign(consult.topics[0],{phase:'idle',requestId:undefined});
      consult.revision++;
    }
    if(command.type==='draft'){consult.topics.find(t=>t.id===command.id).draft=command.text;consult.revision++;}
    return structuredClone(consult);
  },
  async workSessions(path,c) {
    if(path!=='A')return {...work,projectKey:'project-b',sessions:[]};
    if(c.type==='list')return structuredClone(work);
    if(c.projectKey!==work.projectKey)throw Error('旧项目');
    actions.push(c);
    const session=work.sessions.find(s=>s.id===c.id);
    if(c.type==='draft'){
      session.draft=c.text;
    }
    if(c.type==='create'){
      const member=work.members.find(m=>m.id===c.member);
      if(flags.delay)await new Promise(resolve=>delayed.push(resolve));
      if(flags.fail)throw Error('成员信息已更改');
      const newId=all('create').length===1?'new-work':'created-'+all('create').length;
      work.sessions.unshift({id:newId,member,title:'新工作',rounds:[],draft:'',updated:7});
    }
    if(c.type==='rename')session.title=c.title;
    if(c.type==='stop')Object.assign(session.rounds.at(-1),{phase:'stopped',canSteer:false,message:'本轮已停止'});
    work.revision++;
    return structuredClone(work);
  },
};

const projects=[{name:'项目管理工具',path:'A',isGit:true,isClean:true},{name:'工作日志',path:'B',isGit:true}];
const main={id:'lead-A',title:'产品规划',count:0};
const config={
  enabledAgents:['claude','codex','gemini','kimi','dsh'],lead:'claude',reviewer:'codex',review:true,
  agents:{codex:{},claude:{model:'Sonnet',effort:'high'},gemini:{},dsh:{},kimi:{model:'K2',effort:'high'}},
};
function Host(){
  const [dock,setDock]=useState(null);
  const [tab,to]=useState('chat'),[dir,move]=useState('A');
  const [theme,setTheme]=useState('light'),[lead,select]=useState(main);
  const [meeting,toggle]=useState(false);
  const [teamSignal,openTeam]=useState(0);
  const [gitState,setGit]=useState('unchecked');
  const project={...projects.find(p=>p.path===dir),gitState};
  const workspace={path:dir,conversationId:dir==='A'?lead.id:'lead-B',conversationTitle:dir==='A'?lead.title:'工作日志',
    activity:'idle',liveTasks:[],messages:[],requests:[],permissionMode:'ask',config};
  const props={dir,client,workspace,statuses:[]};
  const options={...props,onReview:id=>actions.push({id,type:'review'}),
    onPreview:id=>actions.push({id,type:'preview'}),onAssistance:()=>{}};
  const [panel,inspect]=useState(null);
  const controls={
    id:workspace.conversationId,title:workspace.conversationTitle,canCreate:true,
    async list(){return [main];},
    select:r=>{actions.push({type:'select',...r});select(r);},
    rename:title=>{lead.title=title;select({...lead});},
    create:()=>actions.push({type:'newLead'}),
  };
  Object.assign(window,{setGit,to,move,inspect,theme:v=>{setTheme(v);document.documentElement.dataset.theme=v;}});
  return <WorkbenchProvider config={config} leadReady={true} dir={dir} onInspect={r=>{actions.push({type:'inspect',...r});inspect(panel?null:r);}}
    inspectOpen={!!panel} onTargetChange={r=>window.target=r}>
    <div className="h-full flex bg-canvas text-ink">
      <Sidebar activeTab={tab} onSelectTab={to} currentProject={project} projects={projects} projectActivities={{}}
        sessions={{[dir]:workspace}} onSelectProject={p=>{move(p);to('chat');}} updateBlocker="" opening=""
        onSessionDock={setDock}
        projectTools={<TeamPicker key={dir} snapshot={{effective:config}} statuses={[]} busy={false} openSignal={teamSignal}
          save={async team=>actions.push({type:'saveTeam',team})}/>}
        quotas={[]} runningCount={0} totalCostUsd={0} theme={theme} mascotMode="always"/>
      <main className="flex-1 flex flex-col min-h-0 min-w-0">
        <TitleBar project={project} activeTab={tab} projectActivity="idle" helpLabel=""
          team={(tab==='chat'||tab==='board') && <TeamButton lead={config.lead} onClick={()=>openTeam(n=>n+1)}/>} />
        {tab==='chat'?<div className="flex flex-1 min-h-0">
          <div className="flex-1 min-w-0">

              <ConsultationWorkspace {...props} sessionDock={dock} work={options} onBringBack={()=>{}} onBoard={()=>{}}>
                <ConversationBar {...controls}/>
                <div className="p-6 text-center">
                  <h2 className="text-2xl font-semibold">描述任务或提出问题</h2>
                  <p className="mt-2 text-sm text-ink-secondary">Claude 将先制定计划，待你确认后执行。</p>
                </div>
                <ModelPickerBar config={config} catalogs={[]} meetingEnabled={meeting}
                  onToggleMeeting={()=>toggle(!meeting)} onUpdateAgent={async id=>actions.push({type:'model',id})}/>
              </ConsultationWorkspace>

          </div>
          {panel && <div id="slot"><MemberModel agent="kimi"/></div>}
        </div>:<div data-secondary="">{tab}</div>}
      </main>
    </div>
  </WorkbenchProvider>;
}
Object.assign(window,{all,el,btn,field,change,has,actions,flags,delayed,work,patch,last,reply,consult,
  key:(key,options={})=>(document.activeElement||window).dispatchEvent(new KeyboardEvent('keydown',
    {key,code:key==='k'?'KeyK':key,bubbles:true,cancelable:true,...options})),
  row:name=>[...document.querySelectorAll('aside button')].find(b=>b.innerText.includes(name))});
root.render(<Host/>);
