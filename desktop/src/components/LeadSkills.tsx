import {useEffect,useState} from 'react';
import { SlidersHorizontal } from 'lucide-react';
import {language} from '../i18n/index';
import type {LeadSkill, SkillPreferences} from '../../../src/core/leadSkills/index.js';

const names: Record<LeadSkill,[string,string]> = {
  strategy:['执行策略','Execution strategy'],team:['成员分工','Team assignments'],
  tokens:['精简上下文','Context efficiency'],continuous:['连续开发','Continuous development'],
  quality:['验收与复核','Checks and review'],recovery:['遇阻处理','Blockers'],
  memory:['历史与约定','Project context'],communication:['回复方式','Communication'],
  'artifact-handoff':['成果交接','Artifact handoff'],
  'verification-planner':['验收规划','Verification planning'],
  'efficient-validation':['批量验收','Batch validation'],
  'targeted-repair':['定向修复','Targeted repairs'],
  'verification-ownership':['验收分工','Verification roles'],
  'validation-scope':['验收范围','Validation scope'],
  'progress-detection':['进展判断','Progress signals'],
  'context-efficiency':['材料精简','Focused context'],
  'native-validation':['原生自测','Native self-checks'],
};
export function LeadSkills(){
  const bridge=window.agentHub?.leadSkills;
  const [prefs,set]=useState<SkillPreferences>();
  const [state,mark]=useState<'read'|'error'|'saving'|'saved'|'dirty'|'invalid'>('read');
  const en=language()==='en';
  useEffect(()=>{
    let live=true;
    if(bridge)void bridge().then(v=>{if(live)set(v)}).catch(()=>{if(live)mark('error')});
    return ()=>{live=false};
  },[bridge]);
  if(!bridge)return null;
  const change=(v:SkillPreferences)=>{set(v);mark('dirty')};
  async function save(){
    if(!prefs||!bridge||state==='saving')return;
    mark('saving');
    try {set(await bridge(prefs));mark('saved')}catch{mark('invalid')}
  }
  return <details className="surface-card rounded-2xl px-5 py-4 text-[13px]">
    <summary className="cursor-pointer font-semibold">
      <SlidersHorizontal className="inline mx-1" size={15}/> Lead Skills
      {prefs && <span className="ml-2 font-normal text-ink-secondary">{Object.keys(names).length-prefs.disabled.length} / {Object.keys(names).length}</span>}
    </summary>
    <p className="mt-3 text-ink-secondary">{en?'The lead selects relevant instructions locally. Changes apply to future planning across all projects. Native tools and permissions stay unchanged.':'负责人按需选用本机内置指引。保存后对所有项目后续规划生效，各家原生工具和权限保持不变。'}</p>
    {state==='error'&&<div role="alert">{en?'Could not read saved preferences.':'无法读取已保存的偏好。'}</div>}
    {prefs && <fieldset className="mt-4 space-y-3" disabled={state==='saving'}>
      <div className="grid grid-cols-2 gap-3">
        {(Object.keys(names) as LeadSkill[]).map(id=><label key={id} className="flex items-center gap-2">
          <input className="accent-current w-4 h-4" type="checkbox" checked={!prefs.disabled.includes(id)}
            onChange={e=>change({...prefs,disabled:e.target.checked?prefs.disabled.filter(i=>i!==id):[...prefs.disabled,id]})}/>
          {names[id][en?1:0]}
        </label>)}
      </div>
      <label className="block text-ink-secondary">
        {en?'Preferences are sent to the lead. Leave out secrets.':'偏好会随规划请求发送给负责人，请勿填写密钥或隐私信息。'}
        <textarea className="block w-full mt-1 rounded-lg bg-transparent border p-2 text-ink" rows={2} value={prefs.preference} maxLength={500}
          placeholder={en?'For example, keep replies to three sentences.':'例如，工作总结尽量保持在三句话内。'}
          onChange={e=>change({...prefs,preference:e.target.value})}/>
      </label>
      <div className="flex gap-3 items-center">
        <button className="px-3 py-1.5 border rounded-lg disabled:opacity-50" type="button" disabled={state!=='dirty'&&state!=='invalid'} onClick={()=>void save()}>{en?'Save skills':'保存技能设置'}</button>
        <span role="status">{state==='saved'?(en?'Saved':'已保存'):state==='invalid'?(en?'Could not save. Check the text for sensitive information.':'未能保存，请检查是否有敏感信息。'):''}</span>
        <span className="ml-auto text-ink-secondary">{prefs.preference.length} / 500</span>
      </div>
    </fieldset>}
  </details>
}
