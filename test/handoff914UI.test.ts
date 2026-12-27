import {describe, expect, it} from 'vitest';
import {readFileSync,readdirSync} from 'node:fs';
import {canRecover,nextAction,recoveryImage,recoveryScope} from '../desktop/src/components/handoff914/image.js';
import {handoff914} from '../desktop/src/i18n/handoff914.js';
import {english} from '../desktop/src/i18n/strings.js';
import type {ChatMessage} from '../desktop/src/shared/types.js';

function pending():ChatMessage {
  return {
    role:'lead',content:'A site',id:'M',timestamp:'2026-11-01',
    imageJob:{agent:'gemini',status:'failed',flow:{state:'waiting',recipients:['claude'],tasks:1}},
    pendingImage:{projectKey:'A',conversationId:'c',userId:'u',binding:'pin1'} as ChatMessage['pendingImage'],
  };
}

describe('Recovering a pending image plan',()=>{
  it('requires a waiting receipt and an unresolved plan',()=>{
    const m=pending();
    expect(canRecover(m)).toBe(true);
    expect(canRecover({...m,imageJob:undefined})).toBe(false);
    expect(canRecover({...m,imageJob:{agent:'codex',status:'failed'}})).toBe(false);
    expect(canRecover({...m,coordinationId:'running'})).toBe(false);
    expect(canRecover({...m,plan:{tasks:[]} as unknown as ChatMessage['plan']})).toBe(false);
    for(const state of ['ready','recovered'] as const){
      m.imageJob!.flow!.state=state;
      expect(canRecover(m)).toBe(false);
    }
  });
  it.each(['cancelled','running','executed','revised'] as const)('does not revive a %s decision',planDecision=>{
    const m={...pending(),planDecision};
    expect(canRecover(m)).toBe(false);
    expect(nextAction(m)).not.toEqual(nextAction(pending()));
  });
  it.each(['binding','conversationId','userId','projectKey'] as const)('discards selections on a changed %s',key=>{
    const m=pending(), changed=structuredClone(m);
    changed.pendingImage![key]='other';
    expect(recoveryScope(changed)).not.toEqual(recoveryScope(m));
    expect(recoveryScope(structuredClone(m))).toEqual(recoveryScope(m));
  });
  it('pins the proposed recipient and the exact chat message',()=>{
    const m=pending();
    const key=recoveryScope(m);
    expect(recoveryScope({...m,id:'other'})).not.toEqual(key);
    m.imageJob!.flow!.recipients.push('codex');
    expect(recoveryScope(m)).not.toEqual(key);
  });
  it.each(['wrong.svg','wrong.webp','wrong.png','../image.jpg','.png','notes.txt','a\n.png'])('rejects %s',async name=>{
    await expect(recoveryImage(new File(['<svg/>'],name))).rejects.toThrow();
  });
  it('stops before reading bytes of empty or oversized files',async ()=>{
    for(const size of [0,-1,20*1024*1024+1,NaN]){
      let read=false;
      await expect(recoveryImage({name:'profile.png',size,arrayBuffer(){read=true;}} as unknown as File)).rejects.toThrow();
      expect(read).toBe(false);
    }
  });
  it('snapshots the bytes and name of the original image, even with generic MIME',async()=>{
    const source=readFileSync('desktop/public/mascots/codex-working.png');
    const file=new File([source],'Your home.PNG',{type:'application/octet-stream'});
    const copy=await recoveryImage(file);
    expect(copy).not.toBe(file);
    expect(copy.type).toBe('image/png');
    expect(copy.name).toBe(file.name);
    expect(Buffer.from(await copy.arrayBuffer()).equals(source)).toBe(true);
    await expect(recoveryImage(new File([source],'portrait.jpg'))).rejects.toThrow();
  });
});

it('localizes all new handoff and usage messages without altering existing phrases',()=>{
  const dictionary={...english,...handoff914};
  for(const file of readdirSync('desktop/src/components/handoff914')){
    const source=readFileSync('desktop/src/components/handoff914/'+file,'utf8');
    for(const [,literal] of source.matchAll(/\btr\(\s*("(?:[^"\\]|\\.)*")/g)){
      const key=JSON.parse(literal),text=dictionary[key];
      expect(text,key).toBeTruthy();
      expect(text.match(/\{\d+\}/g)?.sort()).toEqual(key.match(/\{\d+\}/g)?.sort());
    }
  }
  for(const [key,value] of Object.entries(handoff914)){
    if(Object.hasOwn(english,key))expect(value,key).toBe(english[key]);
  }
});
