import { expect, it } from 'vitest';
import { checkPlayer } from '../desktop/electron/batch914/media.js';
import { Interactions } from '../desktop/electron/validation915/index.js';
import type { BrowserProbe } from '../desktop/electron/checks/contract.js';

// The extended volume check runs between the two transport clicks. A broken
// volume handler can leave sound off even though 'pause' only relabels the UI.
async function experiment(restore:boolean,realPause:boolean) {
  const signal=new AbortController().signal;
  let playing=false;
  let sound=false;
  let showsPause=false;
  let volume=60;
  const clicks:string[]=[];
  const beforePause:number[]=[];
  const activity=async()=>playing&&sound?2:1;
  const wc={
    isAudioMuted:()=>true,isDestroyed:()=>false,isCurrentlyAudible:()=>false,
    on:()=>{},off:()=>{},session:{isPersistent:()=>false},
    async executeJavaScriptInIsolatedWorld(world:number,[{code}]:{code:string}[]) {
      if(world===17414)return {count:0,interactive:true};
      if(code.includes('hub.offline.hit'))return 'open';
      if(code.endsWith('("zero")')) { volume=0; sound=false;return; }
      if(code.endsWith('("restore")')) { volume=60; sound=restore;return; }
      return {volume,focusVisible:false,buttons:[{name:showsPause?'暂停':'播放'}]};
    }
  } as unknown as Parameters<typeof checkPlayer>[0];
  const probe={
    signal,
    async observe(){return {sensitive:false,controls:[{id:1,name:showsPause?'暂停':'播放',role:'button',type:'button',sensitive:false}]};},
    async perform(){
      if(!showsPause){playing=true;sound=true;showsPause=true;clicks.push('play');}
      else {beforePause.push(await activity());if(realPause)playing=false;showsPause=false;clicks.push('pause');}
    }
  } as unknown as BrowserProbe;
  const extra=new Interactions({wc,probe,signal,allowed:()=>true,activity,reload:async()=>{}});
  const result=await checkPlayer(wc,probe,signal,activity,extra);
  return {result,volumeCheck:extra.results.find(c=>c.name==='页面验收 · 音量'),playing,clicks,beforePause};
}
it('accepts real playback and pause with working volume restoration',async()=>{
  const receipt=await experiment(true,true);
  expect(receipt.beforePause).toEqual([2]);
  expect(receipt.result?.state).toBe('passed');
  expect(receipt.volumeCheck?.state).toBe('passed');
});
it('does not treat silence from a failed volume restore as evidence of pause',async()=>{
  const receipt=await experiment(false,false);
  expect(receipt.playing).toBe(true);
  expect(receipt.volumeCheck?.state).toBe('skipped');
  expect(receipt.beforePause).not.toContain(2);
  expect(receipt.result?.state).toBe('skipped');
});
