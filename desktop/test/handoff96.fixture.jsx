// In-memory project with no preload. Any dispatch or unexpected write fails the test.
import {createRoot} from 'react-dom/client';
import {ConsultationWorkspace} from '../src/components/consultations';
import {setLanguage} from '../src/i18n/index';
import {english} from '../src/i18n/strings';
import {handoff96} from '../src/i18n/handoff96';
Object.assign(english,handoff96);

const source = [
  'diff --git a/src/projects.ts b/src/projects.ts', '--- a/src/projects.ts', '+++ b/src/projects.ts',
  '@@ -1,5 +1,5 @@', ' export function active(projects) {',
  '   const visible = projects.filter(p => !p.archived);',
  '   const newest = visible.sort((a,b) => b.modified - a.modified);',
  '-  return newest;', '+  return newest.filter(p => p.active);', ' }',
].join('\n');
const patches={
  'src/projects.ts':{text:source,truncated:false},
  'src/next.ts':{text:'@@ -10 +10 @@\n-old\n+new\n+unfinished',truncated:true},
  'test/setup.ts':{text:'-before\n+after',truncated:false},
  'test/fourth.ts':{text:'+fourth',truncated:false},
  'test/local.ts':{text:'@@ -1,2 +1,2 @@\n const password = "example";\n-ok\n+yes',truncated:false},
};
const member={id:'codex',label:'Codex',engine:'native',resume:'native',fingerprint:'test-author'};
const reviewer={id:'gemini',name:'Gemini',model:'Gemini',engine:'native',fingerprint:'test-reviewer'};
const round={id:'run',taskId:'task',phase:'pending',head:'a94d2536bc759fc',from:'a2345678d654654',started:1,ended:30001,
  prompt:'只展示活跃项目，保持列表原有顺序。',answer:'已添加活跃项目筛选。',activity:[],message:'候选已保留。',
  files:[...Object.keys(patches),'.env','src/auth.js'],checks:[{name:'筛选测试',state:'passed'}],canReview:true};
const session={id:'filter',member,title:'项目列表筛选',draft:'',updated:1,candidateId:round.id,rounds:[round]};
const state={projectKey:'test',revision:1,members:[member],remaining:1,sessions:[session]};
const reads=[],drafts=[],commands=[],root=createRoot(document.getElementById('root'));
const client={
  onConsultations(){return ()=>{};}, onWorkSessions(){return ()=>{};},
  async consultations(dir,cmd){
    if (cmd.type!=='list') throw Error('Unexpected consultation');
    return {projectKey:'test',revision:1,topics:[],members:[reviewer]};
  },
  async workSessions(dir,cmd){
    commands.push(cmd.type);
    if(cmd.type!=='list' && cmd.type!=='pinReview') throw Error('Unexpected command');
    return structuredClone(state);
  },
  async filePatch(id,name){
    reads.push(name);
    if(id!==round.id || !Object.hasOwn(patches,name)) throw Error('Invalid selection');
    return patches[name];
  },
};
const focus={id:session.id,nonce:1};
function render(lang) {
  setLanguage(lang);
  const props={dir:'app',client,workspace:{path:'app',activity:'idle',liveTasks:[],messages:[]},statuses:[]};
  const work={...props,focus,onReview:()=>{},onAssistance:()=>{},
    onConsultDraft:async (id,text,fingerprint,key,origin)=>drafts.push({id,text,fingerprint,key,origin})};
  root.render(<main className="h-full bg-canvas text-ink">
    <ConsultationWorkspace key={lang} {...props} work={work} onBoard={()=>{}} onBringBack={()=>{}}>
      <div>Agent Hub</div>
    </ConsultationWorkspace>
  </main>);
}
const el=selector=>document.querySelector(selector);
const field=name=>el('[aria-label="'+name+'"]');
function change(name,value) {
  const input=field(name);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,value);
  input.dispatchEvent(new Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}));
}
Object.assign(window,{reads,drafts,commands,el,field,change,render,
  btn:label=>[...(el('dialog[open]')||document).querySelectorAll('button')].find(b=>
    b.getClientRects().length && [b.ariaLabel,b.textContent.trim()].includes(label)),
  has:text=>el('dialog[open]')?.innerText.includes(text),
  theme:value=>document.documentElement.dataset.theme=value,
});
render('zh-CN');
