// Uses the isolated app fixture in assistance.electron.cjs, with synthetic local usage.
module.exports = async ({ win, step, check, button, click, capture }) => {
  await step(`
    window.realUsage=agentHub.getUsage;
    const now=Date.now();
    const records=[];
    for(let i=0;i<4;i++){
      const common={start:now,runId:'20261220-10000'+i+'-abcd',result:'ok'};
      records.push({...common,kind:'task',taskType:'frontend',taskId:'page',agent:'claude',tokens:7800+800*i,duration:92000+i*18000});
      records.push({...common,kind:'task',taskType:'backend',taskId:'api',agent:'codex',tokens:10800+900*i,duration:117000+i*16000});
      records.push({...common,kind:'review',agent:'gemini',tokens:640+200*i,duration:15000+i*3000});
    }
    records.push({start:now,kind:'task',agent:'codex',retry:true,taskType:'backend',runId:'20261220-100002-abcd',taskId:'api',result:'ok',tokens:1200});
    records.push({start:now,kind:'lead',agent:'claude',result:'ok'});
    agentHub.getUsage=async(dir,period)=>{
      const report=await realUsage(dir,period);
      if(dir!==demo.other)return report;
      return {...report,records,today:records.length,projects:[
        {path:demo.other,calls:records.length,reported:records.length-1,tokens:records.reduce((n,r)=>n+(r.tokens||0),0)},
        {path:demo.home,calls:period==='week'?29:2,reported:2,tokens:4000}
      ]};
    };
    window.setBudget=n=>{const input=el('#daily-budget');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,n);input.dispatchEvent(new Event('input',{bubbles:true}))};
    window.inDialog=t=>[...el('dialog[open]').querySelectorAll('button')].find(b=>b.innerText.trim()===t);
    theme(false);
  `);
  await button('用量', 300);
  await check("el('dialog[open]').innerText.includes('13 / 14 次有数据')");
  await check("el('dialog[open]').innerText.includes('同一任务追加调用 1 次')");
  await step("setBudget('10001')");
  await check("inDialog('保存预算').disabled");
  await step("setBudget('15')");
  await button('保存预算');
  await check("el('dialog[open]').innerText.includes('还可用 1 次')");
  await step("inDialog('节省').click()");
  await check("el('dialog[open]').innerText.includes('优先成员')");
  await step("setBudget('30')");
  await button('保存预算');
  await capture('usage-light');
  await step('theme(true)');
  await capture('usage-dark');
  await button('任务与阶段');
  await check("el('dialog[open]').innerText.includes('重试 1 次')");
  await button('全部项目');
  await button('近 7 天');
  await check("el('dialog[open]').innerText.includes('29 次')");
  await button('今天');
  await check("!el('dialog[open]').innerText.includes('29 次')");
  await step("inDialog('均衡').click();setBudget('15')");
  await button('保存预算');
  await click('[aria-label="关闭用量中心"]');
  await step(
    `demo.update({messages:[{id:'usage-plan',role:'lead',timestamp:Date.now(),content:'可以并行完成这两项工作。',planDecision:'pending',plan:{
    summary:'制作作品集首页与数据接口',goal:'个人网站',tasks:[
      {id:'page',title:'开发作品集首页',type:'frontend',dependsOn:[],instructions:'实现首页布局'},
      {id:'api',title:'实现作品数据接口',type:'backend',dependsOn:[],instructions:'提供数据接口'}
    ]}}]},demo.other)`,
    350,
  );
  await check("btn('执行计划').disabled && document.body.innerText.includes('剩余次数不足')");
  await button('用量');
  await step("setBudget('30')");
  await button('保存预算');
  await click('[aria-label="关闭用量中心"]');
  await check("!btn('执行计划').disabled && el('[aria-label=计划用量预估]').innerText.includes('预计 3 次调用')");
  await check(
    "el('[aria-label=计划用量预估]').innerText.includes('分钟') && !el('[aria-label=计划用量预估]').innerText.includes('待积累')",
  );
  await button('高质量');
  await check("btn('全员评审').getAttribute('aria-pressed')==='true'");
  await step("el('[aria-label=计划用量预估]').scrollIntoView({block:'center'})");
  await capture('estimate-dark');
  await step('theme(false)');
  await capture('estimate-light');
  const [width, height] = win.getSize();
  win.setSize(980, 640);
  await button('用量', 260);
  await check(
    "el('dialog[open]').scrollWidth<=el('dialog[open]').clientWidth+1 && document.documentElement.scrollWidth<=innerWidth",
  );
  await click('[aria-label="关闭用量中心"]');
  win.setSize(width, height);
  await step('demo.update({messages:[]},demo.other);agentHub.getUsage=realUsage');
  console.log(
    'PASS usage modes, retry visibility, project and period metrics, plan forecast, budget limit, small window and themes',
  );
};
