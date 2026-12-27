import {describe, expect, it, vi} from 'vitest';
import {NativeImageError} from '../src/core/nativeMedia/index.js';
import {imageReasons, isImageFailure, type ImageIssue} from '../src/core/nativeMedia/messages.js';
import {imageDraftSource, restoreImageDraft} from '../desktop/src/components/handoff914/imageDraft.js';
import type {ChatMessage} from '../desktop/src/shared/types.js';
import {english} from '../desktop/src/i18n/strings.js';

function history(): ChatMessage[] {
  return [
    { id:'u', demandId:'a', agent:'gemini', role:'user', mediaMode:'gemini-image', timestamp:'', content:'封面',
      files:[{name:'art.png',size:4,id:'a.png',kind:'image'}] },
    { id:'s', demandId:'a', role:'system', isError:true, timestamp:'', content:new NativeImageError('capacity').message },
  ];
}

describe('Restoring failed direct image drafts',()=>{
  it.each(Object.keys(imageReasons) as ImageIssue[])('only translates the exact native %s diagnosis',reason=>{
    const m=new NativeImageError(reason).message;
    expect(isImageFailure(m)).toBe(true);
    expect(isImageFailure(m+' mixed CLI output')).toBe(false);
    expect(english[m]).toContain('No automatic retry');
  });

  it('requires the adjacent error, the same demand and a matching enabled member',()=>{
    const [u,s]=history();
    for (const rows of [[{...u,demandId:'b'},s],[u,s,u],[u,{...s,isError:false}],
      [u,{...s,content:'custom error'}],[{...u,agent:'gemini@other' as const},s],
      [{...u,mediaMode:'chat' as const},s],[{...u,mediaMode:'codex-image' as const},s]])
      expect(imageDraftSource(rows,['codex','gemini'])).toBeUndefined();
    expect(imageDraftSource([u,s],['codex'])).toBeUndefined();
    const old=[{...u,agent:undefined,demandId:undefined},{...s,demandId:undefined}];
    expect(imageDraftSource(old,['gemini'])?.member).toBe('gemini');
    expect(imageDraftSource(old,['gemini','gemini@other'])).toBeUndefined();
    expect(imageDraftSource(old,['gemini@other'])).toBeUndefined();
  });

  it('loads only the selected chat references and drops a late, changed or partial result',async()=>{
    const source=imageDraftSource(history(),['codex','gemini'])!;
    expect(source.text).toBe('封面');
    const photo={name:'art.png',size:4} as File;
    const read=vi.fn(async()=>photo);
    expect(await restoreImageDraft(source,read,()=>false)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    let active=true;
    const pending=restoreImageDraft(source,read,()=>active);
    active=false;
    expect(await pending).toBeUndefined();
    await expect(restoreImageDraft(source,async()=>({...photo,size:8}),()=>true)).rejects.toThrow();
    await expect(restoreImageDraft(source,async()=>{throw Error('gone')},()=>true)).rejects.toThrow();
    expect(await restoreImageDraft(source,read,()=>true)).toEqual({mode:'gemini-image',agent:'gemini',files:[photo]});
    expect(read).toHaveBeenCalledWith(source.files[0]);
  });
});
