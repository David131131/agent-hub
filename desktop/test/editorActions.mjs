// These helpers interact with the visible editor DOM in a disposable desktop test.
// No editor internals, fixture-only IPC methods or production global hooks.
import { setTimeout as wait } from 'node:timers/promises';

export function editorActions(wc) {
  const js = expression => wc.executeJavaScript(expression);
  const until = async (expression,ms=15000) => {
    const deadline=Date.now()+ms;
    do {
      if (await js(expression)) return;
      await wait(40);
    } while (Date.now() < deadline);
    throw Error('Timed out: '+expression);
  };
  const get = selector => 'document.querySelector('+JSON.stringify(selector)+')';
  const click = async selector => {
    const el=get(selector);
    await until(el+' && !'+el+'.disabled');
    await js(el+'.click()');
  };
  const button = async label=>{
    const query = "[...document.querySelectorAll('button')].find(el=>!el.disabled && el.offsetWidth && " +
      "(el.getAttribute('aria-label')==="+JSON.stringify(label)+" || el.innerText.trim()==="+JSON.stringify(label)+"))";
    await until('!!'+query);
    await js(query+'.click()');
  };
  const open = async path => {
    await click('[data-editor-path="'+path+'"]');
    await until('!!'+get('[data-code-path="'+path+'"] .cm-content'));
  };
  const focus = async () => js('document.querySelector(".hub-code .cm-content").focus()');
  const selectLine = async (line=0)=>{
    await js(`(()=>{
      const root=document.querySelector('.hub-code .cm-content');
      const item=root.querySelectorAll('.cm-line')[${Number(line)}];
      if(!item) throw Error("Expected visible line");
      root.focus();
      const selection=window.getSelection();
      const range=document.createRange(); range.selectNodeContents(item);
      selection.removeAllRanges();selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await wait(100);
  };
  const selectIntoDraft = async (path,line=0) => {
    await open(path);
    await selectLine(line);
    await click('[data-editor-workspace] button[aria-label^="引用到 "]');
    if (await js('!!document.querySelector("[data-editor-workspace]")')) await button('收起编辑器');
  };
  const set = async (selector,text)=>js(`(()=>{
    const el=${get(selector)};
    const p=el.tagName==='INPUT'?HTMLInputElement:HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(p.prototype,'value').set.call(el,${JSON.stringify(text)});
    el.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  return {js,until,get,click,button,open,focus,selectLine,selectIntoDraft,set};
}
