// Exercise the real renderer with per-project in-memory books and synthetic storage data.
module.exports = async ({ win, step, check, button, click, capture, layout }) => {
  await step(
    `
   window.memoryText = (value, selector='textarea[aria-label=记忆内容]') => {
     const field=el(selector);
     Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
     field.dispatchEvent(new Event('input',{bubbles:true}));
   };
   window.memoryButton = t=>[...el('dialog[open]').querySelectorAll('button')].find(b=>b.textContent.trim()===t);
   demo.update({messages:[{role:'user',content:'研究报告要区分原始数据与推断，并在每节末尾附上来源。',id:'remember',timestamp:new Date().toISOString()}]},demo.other)
 `,
    320,
  );
  await click('[aria-label="保存到项目记忆"]');
  await check("el('textarea[aria-label=记忆内容]').value.startsWith('研究报告') && !memoryButton('保存记忆').disabled");
  await step("memoryText('密码：example1234')");
  await check("memoryButton('保存记忆').disabled");
  await step("memoryText('研究报告要区分原始数据与推断，并在每节末尾附上来源。')");
  await button('工作偏好');
  await button('保存记忆');
  await click('[aria-label="置顶"]');
  await check("el('dialog[open]').innerText.includes('工作偏好')");
  await click('[aria-label="关闭记忆与存储"]');
  await step(
    `(async()=>{for(const [category,text] of [
    ['fact','本项目使用公开数据，所有日期统一按北京时间记录。'],
    ['decision','图表以季度为单位，对比上一年度的同期数据。'],
    ['todo','下次整理访谈记录时，补上尚未确认的样本范围。']
 ]) {
    const {revision}=await agentHub.getMemory(demo.other);
    await agentHub.changeMemory(demo.other,{revision,action:{type:'save',value:{enabled:true,pinned:false,category,text}}})
 }})()`,
    250,
  );
  await click('[title="项目记忆与存储管理"]');
  await check("el('dialog[open]').innerText.includes('4 / 100')");
  await step("memoryText('季度','[aria-label=搜索记忆]')");
  await check(
    "el('dialog[open]').innerText.includes('同期数据') && !el('dialog[open]').innerText.includes('研究报告')",
  );
  await step("memoryText('','[aria-label=搜索记忆]')");
  await click('[aria-label="编辑记忆"]');
  await step("memoryText('研究报告区分原始数据与推断，并在每节末尾注明来源。')");
  await button('保存记忆');
  await check("el('dialog[open]').innerText.includes('注明来源')");
  await capture('memory-light');
  await step('theme(true)');
  await capture('memory-dark');
  await click('[aria-label="暂停此条"]');
  await check("el('dialog[open]').innerText.includes('已暂停')");
  await click('[aria-label="跨对话使用记忆"]');
  await check("el('dialog[open]').innerText.includes('项目记忆已暂停')");
  await click('[aria-label="删除记忆"]');
  await button('确认删除');
  await check("el('dialog[open]').innerText.includes('3 / 100')");
  await step(`
   window.storageOriginal=agentHub.getStorage;window.cleanOriginal=agentHub.cleanStorage;
   agentHub.getStorage=async(dir,days)=>({
     totals:{logs:7340032,snapshots:35841024,media:16827560,chats:4440075,records:1596200},
     incomplete:false,
     candidates:days===90?[]:['20261010-093028-72ae · 已撤销','20261014-103711-af13 / report-codex.log','20261021-094320-434a / summary-claude.log'].map((name,i)=>({
       name,group:i?'logs':'snapshots',size:[6291456,942080,205122][i],id:String(i).repeat(64),modified:Date.now()-(70-i*5)*86400000
     }))
   });
   agentHub.cleanStorage=async(dir,days,ids)=>{window.memorySelection=ids;return {moved:0,bytes:0,failed:0}};
 `);
  await button('存储管理');
  await check("[...el('dialog[open]').querySelectorAll('button')].at(-1).disabled");
  await click('dialog[open] input[type=checkbox]');
  await capture('storage-dark');
  await step('theme(false)');
  await capture('storage-light');
  await step("[...el('dialog[open]').querySelectorAll('button')].at(-1).click()");
  await check("memorySelection.length===1 && el('dialog[open]').innerText.includes('已取消')");
  await step(
    "el('[aria-label=清理范围]').value='90';el('[aria-label=清理范围]').dispatchEvent(new Event('change',{bubbles:true}))",
  );
  await check("el('dialog[open]').innerText.includes('没有符合条件')");
  win.setSize(980, 640);
  await step('agentHub.getStorage=storageOriginal;agentHub.cleanStorage=cleanOriginal');
  await layout();
  await check("el('dialog[open]').scrollWidth<=el('dialog[open]').clientWidth");
  await click('[aria-label="关闭记忆与存储"]');
  await button('我的网站', 300);
  await click('[title="项目记忆与存储管理"]');
  await check("el('dialog[open]').innerText.includes('0 / 100') && memoryButton('新建记忆').disabled");
  await click('[aria-label="关闭记忆与存储"]');
  win.setSize(1360, 860);
  await button('研究笔记', 300);
  await step('demo.update({messages:[]},demo.other)');
  console.log('PASS project memory, redaction, switching, storage selection, cancellation and both themes');
};
