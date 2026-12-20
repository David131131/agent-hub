// Run after the desktop renderer build. No preload, account access, network or real services.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'local-model-ui-'));
const output = path.resolve(process.argv[2] || 'desktop/dist/local-model-shots');
app.setPath('userData', tmp);
app.dock?.hide();
app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }));

const fixture = `
import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {LocalModelsPanel} from '../src/components/localModels';
const base={provider:'ollama',name:'Qwen3 8B',id:'qwen3:8b',source:'local',loaded:true,availability:'available',dispatchAllowed:true,
  parameterSize:'8B',sizeBytes:5200000000,quantization:'Q4_K_M',capabilities:{text:'supported',streaming:'supported',
    structuredOutput:'supported',vision:'unknown',toolCalling:'supported',contextLength:32768}};
const vision={...base,name:'Gemma 3 12B',id:'gemma3:12b',loaded:false,parameterSize:'12B',sizeBytes:8100000000,
  capabilities:{...base.capabilities,vision:'supported',toolCalling:'unsupported',contextLength:8192}};
const unknown={...base,name:'远程模型',id:'remote:demo',source:'cloud',loaded:false,parameterSize:undefined,
  sizeBytes:undefined,quantization:undefined,capabilities:{text:'unknown',streaming:'unknown',vision:'unknown',toolCalling:'unknown',structuredOutput:'unknown',contextLength:'unknown'},
  dispatchAllowed:false,blockedReason:'仅本机模式不可用。'};
const lm={...vision,provider:'lmstudio',name:'Qwen2.5 VL 7B',id:'qwen-vl',parameterSize:'7B',quantization:'MLX 4-bit',sizeBytes:4600000000};
const services=[
  {service:{provider:'ollama'},status:{provider:'ollama',status:'online',version:'0.12.1',latencyMs:6},models:[base,vision,unknown],selectedModelId:base.id},
  {service:{provider:'lmstudio'},status:{provider:'lmstudio',status:'online',latencyMs:12},models:[lm],selectedModelId:lm.id}
];
window.actions=[];
function Page(){
  const [rows,set]=useState(services);
  const patch=(id,p)=>set(all=>all.map(s=>s.service.provider===id?{...s,...p}:s));
  Object.assign(window,{patch,services,base,unknown,reset:()=>set(services)});
  return <main style={{width:'min(864px,calc(100% - 272px))',margin:'32px auto'}}>
    <LocalModelsPanel services={rows} selected={{service:services[0].service,modelId:vision.id}}
      onSelect={m=>{actions.push('select');patch(m.service.provider,{selectedModelId:m.modelId})}}
      onDetect={id=>actions.push('detect:'+id)} onRefresh={id=>actions.push('refresh:'+id)}
      onPortChange={(id,port)=>{actions.push('port:'+port);patch(id,{service:{provider:id,port}})}}
      onTestModel={m=>{actions.push('test');patch(m.service.provider,{busy:'test',testingModelId:m.modelId})}}
      onCancelTest={id=>{actions.push('cancel');patch(id,{busy:undefined,testingModelId:undefined})}} />
  </main>;
}
window.get=label=>document.querySelector('[aria-label="'+label+'"]');
window.press=label=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===label).click();
window.input=v=>{
  const el=get('Ollama 端口');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v);
  el.dispatchEvent(new Event('input',{bubbles:true}));
};
createRoot(document.getElementById('root')).render(<Page/>);
`;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
app
  .whenReady()
  .then(async () => {
    fs.mkdirSync(output, { recursive: true });
    const assets = path.resolve(__dirname, '../dist/assets');
    fs.copyFileSync(
      path.join(
        assets,
        fs.readdirSync(assets).find((name) => name.endsWith('.css')),
      ),
      path.join(tmp, 'theme.css'),
    );
    await require('esbuild').build({
      stdin: { contents: fixture, resolveDir: __dirname, loader: 'jsx' },
      bundle: true,
      jsx: 'automatic',
      format: 'esm',
      define: { 'process.env.NODE_ENV': '"production"' },
      outfile: path.join(tmp, 'fixture.js'),
    });
    fs.writeFileSync(
      path.join(tmp, 'index.html'),
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self';style-src 'self' 'unsafe-inline';connect-src 'none'">
    <link rel="stylesheet" href="./theme.css"><body class="bg-canvas text-ink"><div id="root"></div>
    <script type="module" src="./fixture.js"></script></body></html>`,
    );
    const win = new BrowserWindow({
      show: false,
      width: 1160,
      height: 840,
      frame: false,
      enableLargerThanScreen: true,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false },
    });
    const errors = [];
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error') errors.push(event.message);
    });
    const run = (js) => win.webContents.executeJavaScript(js);
    const step = async (js) => {
      await run(js + ';void 0');
      await delay(100);
    };
    const check = async (js) => assert(await run('Boolean(' + js + ')'), js);
    const shot = async (name) => {
      await delay(180);
      await check(
        "document.documentElement.scrollWidth<=innerWidth&&[...document.querySelectorAll('main,section')].every(s=>s.scrollWidth<=s.clientWidth+1)",
      );
      const img = await win.capturePage();
      assert(!img.isEmpty());
      fs.writeFileSync(path.join(output, name + '.png'), img.toPNG());
    };
    await win.loadFile(path.join(tmp, 'index.html'));
    await delay(450);
    await check("get('选择 qwen3:8b').ariaPressed==='true'&&get('选择 qwen-vl').ariaPressed==='true'");
    await check("get('选择 remote:demo').disabled && get('测试 remote:demo').disabled");
    await shot('local-light');
    await step("document.documentElement.dataset.theme='dark'");
    await shot('local-dark');
    await step("get('选择 gemma3:12b').click()");
    await check("get('选择 gemma3:12b').ariaPressed==='true'&&get('选择 qwen-vl').ariaPressed==='true'");
    await step("get('测试 gemma3:12b').click()");
    await check("get('测试 qwen3:8b').disabled && !get('测试 qwen-vl').disabled");
    await step("press('取消测试')");
    await step("press('测试连接');press('刷新列表')");
    await step("input('65536')");
    await check("get('Ollama 端口').getAttribute('aria-invalid')==='true'");
    await step("press('保存端口')");
    await check("!actions.some(x=>x.startsWith('port:'))");
    await step("input('11435')");
    await step("press('保存端口')");
    assert.deepEqual(await run('actions'), [
      'select',
      'test',
      'cancel',
      'detect:ollama',
      'refresh:ollama',
      'port:11435',
    ]);
    await step("patch('ollama',{selectedModelId:undefined})");
    await check("get('选择 gemma3:12b').ariaPressed==='false' && get('选择 qwen-vl').ariaPressed==='true'");
    win.setContentSize(980, 640);
    await step(
      "reset();patch('ollama',{models:[{...base,name:'超长模型名称'.repeat(50)}]});patch('lmstudio',{status:{status:'offline'},models:[]})",
    );
    await check("innerWidth===980&&innerHeight===640&&document.body.innerText.includes('Developer')");
    await shot('minimum-dark');
    await step(
      "document.documentElement.dataset.theme='light';patch('ollama',{models:[]});patch('lmstudio',{models:[{...unknown,provider:'lmstudio',name:'待核验模型',source:'unknown',blockedReason:'来源未确认，请检查本机 lms、服务端口和 LM Link 关闭状态。'}],selectedModelId:undefined,status:{status:'online'}})",
    );
    await check(
      "document.body.innerText.includes('请重新选择')&&document.body.innerText.includes('未发现已安装')&&get('测试 remote:demo').disabled",
    );
    await shot('minimum-light');
    await step(
      "reset();patch('ollama',{selectedModelId:undefined});patch('lmstudio',{status:{status:'unauthorized',message:'需要认证'}})",
    );
    await check("get('选择 gemma3:12b').ariaPressed==='true'&&document.body.innerText.includes('需要认证')");
    assert.deepEqual(errors, []);
    console.log(
      'PASS real Electron: independent selection, blocked models, service checks, port validation, cancellation, unavailable/empty/auth, long labels, 1160x840 and 980x640 light/dark',
      output,
    );
    setImmediate(() => app.quit());
  })
  .catch(async (e) => {
    console.error(e);
    const win = BrowserWindow.getAllWindows()[0];
    if (win)
      console.error(await win.webContents.executeJavaScript('document.body.innerText.slice(-600)').catch(() => ''));
    setImmediate(() => app.exit(1));
  });
