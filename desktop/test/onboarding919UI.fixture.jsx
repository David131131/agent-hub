// Browser-only fixture with a simulated account service. No preload or real account access.
import { StrictMode, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { SetupGuide } from '../src/components/SetupGuide';
import { SetupReadiness } from '../src/components/gettingStarted/SetupReadiness';
import { MascotModeContext } from '../src/components/pixel/registry';
import { language, setLanguage, subscribeLanguage } from '../src/i18n';
import { english } from '../src/i18n/strings';
import { onboarding919 } from '../src/i18n/onboarding919';
Object.assign(english, onboarding919);

const root = createRoot(document.getElementById('root'));
const events = [];
const initial = ['claude','codex','gemini','dsh','kimi'];
let opts, nonce = 0, resolve;
const mark = (type, id) => events.push({ type, id });
const all = type => events.filter(event=>event.type===type);
const state = (id, extra) => ({ id, installed: true, auth:'ok', loginHint:'PRIVATE', detail:'/private/PRIVATE', ...extra });
const defaults = () => [
  state('claude', { installed:false, auth:'missing' }),
  state('codex', { pingTarget:'codex', pingPassed:true }),
  state('gemini', { auth:'missing' }),
  state('dsh', { disabled:true }),
  state('kimi', { auth:'unknown' }),
];
const client = {
  async setupCheck() {
    const git = opts.git;
    mark('environment', git.state);
    if (opts.hold==='environment') await new Promise(r=>{resolve=r});
    return { git, moveToApplications:false, storage:'ready' };
  },
  async gitInstructions() { mark('instructions'); },
  async testAgent(id) {
    mark('test', id);
    const reply = state(id,{pingTarget:id, pingPassed:true, ...opts.test});
    if (opts.hold==='test') await new Promise(r=>{resolve=r});
    return reply;
  },
  async connectionAction(id,type) {
    mark(type,id);
    const status=opts.statuses.find(s=>s.id===id);
    if (type==='inspect') return {ok:true,status};
    if (type==='disable' || type==='enable') {
      opts.changed={id,disabled:type==='disable'};
      return {ok:true,status:{...status, ...opts.changed}};
    }
    throw Error('Unexpected account operation');
  },
};
async function refresh(ping) {
  mark('refresh', ping);
  if (opts.hold==='refresh') await new Promise(r=>{resolve=r});
  if (opts.refreshError) throw Error('PRIVATE');
  patch({statuses:opts.statuses.map(s=>s.id===opts.changed?.id ? {...s, ...opts.changed} : {...s})});
}
async function onSample(verified) {
  mark('sample',verified);
  if (opts.hold==='sample') await new Promise(r=>{resolve=r});
  if (opts.sampleError) throw Object.assign(new Error(opts.sampleError), { name: opts.safe ? 'StarterError' : 'Error' });
}
function Example() {
  const locale=useSyncExternalStore(subscribeLanguage,language);
  const { dir, enabled, preferred, statuses, scanning, firstRun, initialAgent, localOnly, config } = opts;
  return <MascotModeContext.Provider value={opts.mascots ?? 'always'}>
    <SetupGuide key={nonce} {...{dir, enabled, preferred, statuses, scanning, firstRun, initialAgent, localOnly, config}}
      client={client} refresh={refresh} onSample={opts.hideSample?undefined:onSample}
      connections={tab=>mark('connections',tab)} dismiss={()=>mark('dismiss')} finish={id=>mark('finish',id)}
      onSelectAgent={id=>mark('choice',id)}
      environment={revision=>opts.git
        ? <SetupReadiness revision={revision} client={client} node={{source:'managed',node:'24',npm:'11'}}
            retry={async()=>mark('runtime')}/>
        : <details data-diagnostics="" className="text-xs border-y border-line text-ink-secondary py-2">
        <summary>{locale === 'en' ? 'Environment · Ready' : '本机环境 · 已就绪'}</summary>
        <div className="py-2">Node.js · Git</div>
      </details>}/>
    </MascotModeContext.Provider>;
}
function patch(partial) {
  opts={...opts,...partial};
  document.documentElement.dataset.theme=opts.dark?'dark':'light';
  if (partial.locale) setLanguage(opts.locale);
  root.render(<StrictMode><Example/></StrictMode>);
}
function start(partial={}) {
  nonce++;
  events.length=0;
  const enabled=partial.enabled ?? initial;
  const config={enabledAgents:enabled, agents:Object.fromEntries(enabled.map(id=>[id,{}])), lead:'claude', reviewer:'codex'};
  opts={enabled, statuses:defaults(), preferred:'claude', config};
  patch({locale:'zh-CN',...partial});
}
const el = selector=>document.querySelector(selector);
const inDialog = query=>[...document.querySelectorAll('dialog[open]')].at(-1).querySelectorAll(query);
const btn = text=>[...inDialog('button')].find(b=>[b.ariaLabel, b.textContent.trim()].includes(text));
const chosen = ()=>el('[data-onboarding-agent][aria-pressed=true]')?.dataset.onboardingAgent;
const choice = id=>[...document.querySelectorAll('[data-onboarding-agent]')].find(b=>b.dataset.onboardingAgent===id);
const has = text=>document.body.innerText.includes(text);
const buttons = ()=>[...inDialog('button')].map(b=>b.innerText);
const update = (id, values) => patch({statuses:opts.statuses.map(s=>s.id===id?{...s,...values}:s)});
Object.assign(window,{el,btn,buttons,start,patch,all,choice,chosen,has,events,defaults,update,settle:()=>resolve(),state});
start({scanning:true,statuses:[],locale:'en'});
