// Local renderer fixture. No preload, provider, repository or system clipboard.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { setLanguage } from '../src/i18n';
import { english } from '../src/i18n/strings';
import { communityBeta } from '../src/i18n/communityBeta';
import { CommunitySettings } from '../src/components/community';
import { SetupGuide } from '../src/components/SetupGuide';
import { BoardView } from '../src/components/BoardView';

Object.assign(english,communityBeta);
const root=createRoot(document.getElementById('root'));
const events=[];
const counts=type=>events.filter(e=>e.type===type);
const el=selector=>document.querySelector(selector);
const has=text=>document.body.innerText.includes(text);
let seq=0;
let state;
let release;
async function call(type,value) {
  events.push({type,value});
  if (state.hold===type) await new Promise(done=>{release=done});
  if (state.fail===type) throw Error('PRIVATE_HOST_ERROR');
}
Object.defineProperty(navigator,'clipboard',{value:{writeText:text=>call('copy',text)}});
const records=()=>{
  const index={group:'index',bytes:92160,count:12,removableBytes:81920,removableCount:10,token:'PRIVATE_INDEX'};
  return {
    groups:state.empty ? []:[
      {...index,...state.index},{group:'trials',bytes:1048576,count:2,token:'PRIVATE_TRIAL',removableCount:1,removableBytes:65536},
      {...index,group:'recovery'},{group:'history',bytes:5035008,count:42},{group:'media',bytes:886784,count:6},
      {group:'logs',count:1,bytes:100},{group:'workspaces',count:2,bytes:6291456},{group:'cache',count:3,bytes:0},
    ], incomplete:!!state.partial,busy:!!state.busy,
  };
};
function host() {
  return {
    async communityInfo() {
      const info={version:'1.0.0-beta.2',platform:'darwin',arch:'arm64',language:state.en?'en':'zh-CN',channel:'beta',
        path:'PRIVATE_PATH',diagnostics:state.empty?[]:[{issue:'renderer',active:3,phase:'running',code:2,raw:'PRIVATE_LOG'}]};
      await call('info');
      return info;
    },
    async communityOpen(link){await call('open',link)},
    async communityExport(text){await call('export',text);return !state.cancel},
    async communityStorage(action){
      const data=records();
      await call(action.type,action);
      if (action.type==='clean' && !state.cancel)
        data.result={group:action.token==='PRIVATE_INDEX'?'index':'trials',removed:1,skipped:1,bytes:65536};
      return data;
    },
  };
}
const agents=['claude','codex','gemini','dsh','kimi'];
function Guide({client}) {
  return <SetupGuide client={client} firstRun={!state.returning} dir={state.dir} enabled={agents} preferred="codex"
    statuses={agents.map(id=>({id,installed:id==='codex',auth:id==='codex'?'ok':'missing',detail:'PRIVATE',loginHint:'PRIVATE'}))}
    onOpenExisting={()=>call('existing')} onSample={()=>call('sample')} finish={()=>call('finish')}
    refresh={()=>call('scan')} connections={()=>call('connections')} dismiss={()=>call('dismiss')}/>;
}

function Studio() {
  const t=(zh,en)=>state.en?en:zh;
  const now=Date.now();
  const task=(agent,id,title,files,done,dependsOn=[])=>({
    agent,task:{id,title,type:agent==='dsh'?'testing':'frontend',dependsOn,instructions:''},
    waveIndex:dependsOn.length?1:0,status:done?'done':'running',startedAt:now-(done?109000:38000),
    durationMs:done?64000:undefined,output:'',filesChanged:files,reason:'',
    steps:[
      {time:now-(done?65000:26000),agent,label:'读取文件'},
      {time:now-(done?46000:4000),agent,label:'文件发生变化',files},
    ],
  });
  const tasks=[
    task('claude','layout',t('设计电台卡片','Style the station cards'),['index.html','radio.css'],true),
    task('gemini','search',t('按名称搜索电台','Filter stations by name'),['stations.ts','search.ts'],true),
    task('codex','player',t('连接播放与暂停按钮','Wire up play and pause'),['player.ts','controls.ts'],false,['layout']),
    task('dsh','keys',t('测试搜索框与空格快捷键','Test Space in the search box'),['search.test.ts','keys.test.ts'],!state.pair,['search']),
  ];
  return <BoardView runId="pine-radio" mode="worktree" warnings={[]} isRunning
    planTitle={t('松间电台 · 频道搜索与播放控制','Pine Radio · Station search and playback')}
    tasks={state.single?[{...tasks[0],steps:tasks[0].steps.slice(0,1),filesChanged:['main.css'],retries:[{started:true,number:1}]}]:tasks} onGoChat={()=>call('chat')} onRequest={id=>call('request',id)}/>;
}

function show(options={}) {
  state=options;
  setLanguage(state.en?'en':'zh-CN');
  document.documentElement.dataset.theme=state.dark?'dark':'light';
  const client=host();
  root.render(<StrictMode><main key={++seq} className="h-full bg-canvas text-ink overflow-y-auto">
    {state.studio?<Studio/>:state.guide?<Guide client={client}/>:<div style={{width:state.width??640,maxWidth:'100%',padding:16,margin:'auto'}}>
      <CommunitySettings client={state.offline?{}:client}/>
    </div>}
  </main></StrictMode>);
}
Object.assign(window,{el,has,show,counts,events,patch:values=>Object.assign(state,values),settle:()=>release()});
show();
