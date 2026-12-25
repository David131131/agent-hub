// Standalone renderer fixture. No preload, project files, credentials or network calls.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { ConsultationWorkspace } from '../src/components/consultations';
import { WorkbenchProvider } from '../src/components/workbench';
import { Sidebar } from '../src/components/Sidebar';
import { TitleBar } from '../src/components/TitleBar';
import { ConversationBar } from '../src/components/ConversationBar';
import { english } from '../src/i18n/strings';
import { workbench95 } from '../src/i18n/workbench95';
import { setLanguage, language } from '../src/i18n';

// Exercise the integration dictionary before the host imports it.
Object.assign(english,workbench95);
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
const projects=[{name:'项目管理工具',path:'A',isGit:true,isClean:true},{name:'工作日志',path:'B',isGit:true}];
const config={enabledAgents:['claude','codex','gemini'],lead:'claude',reviewer:'gemini',
  agents:{codex:{},claude:{},gemini:{}}};
const member={id:'codex',label:'Codex',engine:'native',resume:'native',fingerprint:'codex-a'};
const sessions=[{id:'filter',member,title:'只看活跃项目',draft:'',updated:4,
  rounds:[{phase:'running',id:'r1',taskId:'ui',prompt:'验证列表的搜索排序',started:Date.now(),files:[],checks:[],message:'读取项目列表',activity:['读取项目列表','验证搜索结果排序']}]}];
const topics=[{id:'design',member:{id:'gemini',name:'Gemini',engine:'native',fingerprint:'g'},
  title:'空白页引导',draft:'',phase:'queued',updated:3,calls:1,messages:[]}];
const client={
  onConsultations(){return ()=>{};},
  onWorkSessions(){return ()=>{};},
  async consultations(dir,cmd) {
    if(cmd.type!=='list')throw Error('Unexpected consultation');
    return {projectKey:'A',revision:1,members:[topics[0].member],topics};
  },
  async workSessions(dir,cmd){
    if(cmd.type!=='list')throw Error('Unexpected work');
    return {projectKey:'A',revision:1,members:[member],sessions};
  },
};
const api={
  async search(request) {
    actions.push({type:'search',...request});
    if(request.query==='slow')await new Promise(resolve=>delayed.push(resolve));
    if(flags.fail){delete flags.fail;throw Error('本地索引读取失败');}
    const en=language()==='en';
    const projects=en?['Release notes','Portfolio','Desktop app']:['工作日志','个人作品集','项目管理工具'];
    const titles=en?['Improve search ranking','Design keyboard navigation','Compare search layouts','Search experiments']:
      ['优化跨项目搜索排序','设计会话切换快捷键','比较搜索结果布局','搜索交互实验'];
    const excerpts=en?['Prioritize matching titles and recent messages.','Press Enter to open a selected result.',
      'Show the project name next to each match.','']:['搜索时优先匹配标题和近期消息。','回车打开已选中的会话。',
      '在搜索结果中直接标出项目名称。',''];
    const members=['Codex','Claude','Gemini'];
    const hits=Array.from({length:53},(_,i)=>({
      dir:'/projects/'+i,projectKey:'project-'+i,projectName:projects[i%3],kind:['work','lead','consult','project'][i%4],
      id:'session-'+i,title:request.query==='slow'?'stale':titles[i%4],member:i%4===3?undefined:members[i%3],
      snippet:excerpts[i%4],status:['waiting','review','running','idle','interrupted','failed'][i%6],
      updatedAt:Date.now()-i*86400000,matchId:'match-'+i,
    })).filter(row=>(!request.kind||row.kind===request.kind)&&(!request.member||row.member===request.member)&&
      (!request.status||row.status===request.status)&&(!request.since||row.updatedAt>=request.since)&&request.query!=='empty');
    const offset=request.offset||0;
    return {rows:hits.slice(offset,offset+50),total:hits.length,members,incomplete:request.query==='partial'};
  },
  async open(hit) {
    actions.push({type:'open',...hit});
    if(flags.hold)await new Promise(resolve=>delayed.push(resolve));
    if(flags.missing){delete flags.missing;throw Error('项目已移动，请重新选择。');}
  },
  action(id){actions.push({type:'action',id});},
};
function Host() {
  const [dir,move]=useState('A'),[tab,to]=useState('chat'),[dock,setDock]=useState(null);
  const [theme,setTheme]=useState('light'),[lang,setLang]=useState('zh-CN');
  const project=projects.find(p=>p.path===dir);
  const task=(agent,id,title)=>({agent,status:'running',task:{id,title},steps:[]});
  const workspace={path:dir,conversationId:'lead-A',conversationTitle:'产品规划',activity:'running',messages:[],
    liveTasks:[task('codex','rank','确认排序规则'),task('claude','shortcuts','测试键盘快捷键')],runId:'plan',
    requests:[{id:'help',runId:'plan',phase:'waiting',query:{kind:'input',question:'先显示最近会话还是已置顶会话？'},
      participants:[{taskId:'rank',agent:'codex',title:'确认排序规则'}]}],permissionMode:'ask',config};
  const props={dir,client,workspace,statuses:[]};
  const controls={id:'lead-A',title:'产品规划',canCreate:true,
    async list(q){return [{id:'past',title:'设计评审',snippet:'减少重复授权，支持键盘导航',count:3,
      updatedAt:'2026-01-05T12:00:00Z',matchId:'m-2'}].filter(row=>row.snippet.includes(q||''));},
    select:row=>actions.push({type:'select',...row})};
  Object.assign(window,{move,theme:value=>{document.documentElement.dataset.theme=value;setTheme(value);},
    lang:value=>{setLanguage(value);setLang(value);}});
  return <WorkbenchProvider onTargetChange={value=>window.target=value} key={lang+dir} dir={dir} config={config} globalSearch={api}
    onStudioTask={target=>actions.push({type:'locate',...target})}>
    <div className="h-full flex bg-canvas text-ink">
      <Sidebar activeTab={tab} onSelectTab={to} currentProject={project} projects={projects} projectActivities={{}}
        sessions={{[dir]:workspace}} onSelectProject={move} updateBlocker="" opening="" onSessionDock={setDock}
        quotas={[]} runningCount={0} totalCostUsd={0} theme={theme} mascotMode="always"/>
      <main className="flex-1 flex flex-col min-h-0 min-w-0">
        {project && <>
          <TitleBar project={project} activeTab={tab} projectActivity="running" helpLabel=""/>
          <ConsultationWorkspace {...props} sessionDock={dock} work={props} onBringBack={()=>{}} onBoard={()=>{}}>
            <ConversationBar {...controls}/>
            <div className="p-5 text-ink-secondary">产品规划</div>
          </ConsultationWorkspace>
        </>}
      </main>
    </div>
  </WorkbenchProvider>;
}
Object.assign(window,{all,el,btn,field,change,has,actions,flags,delayed,
  key:(key,options={})=>(document.activeElement||window).dispatchEvent(new KeyboardEvent('keydown',
    {key,code:key==='k'?'KeyK':key,bubbles:true,cancelable:true,...options})),
  options:()=>Array.from(document.querySelectorAll('[role=option]'))});
root.render(<Host/>);
