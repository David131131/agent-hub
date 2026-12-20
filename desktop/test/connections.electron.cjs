// Real app navigation with synthetic provider responses and no network access.
module.exports = async ({ win, step, check, button, click, capture, layout }) => {
  await step(`
 window.savedConnections = {localAction:agentHub.localAction,saveApi:agentHub.saveApi,testAgent:agentHub.testAgent};
 window.actions=[];
 agentHub.localAction=async (action)=>{
   actions.push(action);
   const {provider,type}=action;
   const model={provider,id:'qwen3:8b',name:'Qwen3 8B',source:'local',loaded:true,availability:'available',dispatchAllowed:true,
     parameterSize:'8B',sizeBytes:5200000000,quantization:'Q4_K_M',capabilities:{text:'supported',streaming:'supported',
     structuredOutput:'supported',vision:'unknown',toolCalling:'supported',contextLength:32768}};
   return {status:{provider,status:'online',version:'0.12.1',latencyMs:6},models:[model],
     feedback:type==='select'?{ok:true,message:'已保存默认模型，请在项目团队中启用。'}:type==='test'?{ok:true,message:'测试成功'}:undefined}
 };
 agentHub.saveApi=async (form)=>({ollama:{port:11434},lmstudio:{port:1234},api:form&&{url:form.url,model:form.model}});
 agentHub.testAgent=async()=>({auth:'ok'});
 theme(false)`);
  await button('账号', 220);
  await check("document.body.innerText.includes('Kimi Code')");
  await button('本地模型');
  await check("el('input[aria-label=\"Ollama 端口\"]').value==='11434' && !actions.length");
  await button('测试连接');
  await click('[aria-label="选择 qwen3:8b"]');
  await check("actions.map(a=>a.type).join(',')==='scan,select' && actions[1].port===11434");
  await layout();
  await capture('connections-local-light');
  await step('theme(true)', 320);
  await capture('connections-local-dark');
  await click('[aria-label="测试 qwen3:8b"]');
  await check("actions.at(-1).type==='test' && document.body.innerText.includes('测试成功')");
  win.setSize(980, 680);
  await layout();
  await button('自定义 API');
  await check("el('input[type=password]').autocomplete==='off'");
  await step(`memoryText('https://api.example.com/v1','input[type=url]');
 memoryText('model-a','input[placeholder=服务商提供的模型名称]');
 memoryText('fixture-secret','input[type=password]')`);
  await button('保存连接');
  await check("!el('input[type=password]').value && !document.body.innerText.includes('fixture-secret')");
  await step('void 0', 400);
  await button('测试已保存的连接');
  await check("document.body.innerText.includes('测试成功')");
  await layout();
  await capture('connections-api-dark');
  await button('移除连接', 450);
  await check("!document.querySelector('input[type=url]').value");
  await step('Object.assign(agentHub,savedConnections);theme(false)');
  win.setSize(1360, 860);
  await button('对话', 250);
  await click('button[title^=点击调整项目团队]');
  await check("['Kimi','Ollama','LM Studio','自定义 API','只读'].every(s=>el('dialog[open]').innerText.includes(s))");
  await check("el('dialog[open]').scrollWidth<=el('dialog[open]').clientWidth");
  await step(`
  window.normalDetect=agentHub.detectAgents;
  agentHub.detectAgents=async (...args)=>[...await normalDetect(...args),{id:'ollama',name:'Ollama',installed:true,auth:'ok'}];
  el('dialog[open] button[title=Ollama]').click()`);
  await capture('connections-team-light');
  await button('保存团队', 550);
  await button('用量', 300);
  await button('本地优先');
  await check("el('dialog[open]').innerText.includes('优先由本机模型')");
  await button('仅本地');
  await check("el('dialog[open]').innerText.includes('仅向已核实的本机模型')");
  await capture('connections-mode-light');
  await click('[aria-label="关闭用量中心"]');
  await check(`document.body.innerText.includes('当前团队只读') && !!el('button[title^="选择 Ollama"]')`);
  await check(`!document.querySelector('button[title^="选择 Claude"]')`);
  await button('用量', 300);
  await button('均衡');
  await click('[aria-label="关闭用量中心"]');
  await click('button[title^=点击调整项目团队]');
  await click('dialog[open] button[title=Ollama]');
  await button('保存团队', 300);
  await step('agentHub.detectAgents=normalDetect');
  console.log('PASS local scan, explicit selection, test, custom API form, team picker, minimum width and both themes');
};
