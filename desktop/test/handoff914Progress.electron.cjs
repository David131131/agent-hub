// Run from the repository root after npm --prefix desktop run build:renderer.
// The window renders real React timers. The IPC host, visibility and resume events are local fixtures.
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'progress914-'));
const output=process.argv[2]&&path.resolve(process.argv[2]);
app.setPath('userData',tmp);
app.dock?.hide();
const timeout=setTimeout(()=>app.exit(2),90000);
app.on('will-quit',()=>clearTimeout(timeout));
app.on('quit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
app.whenReady().then(async()=>{
  const assets=path.resolve(__dirname,'../dist/assets');
  fs.copyFileSync(path.join(assets,fs.readdirSync(assets).find(name=>name.endsWith('.css'))),path.join(tmp,'style.css'));
  fs.cpSync(path.resolve(__dirname,'../public/mascots'),path.join(tmp,'mascots'),{recursive:true});
  await require('esbuild').build({
    entryPoints:[path.join(__dirname,'handoff914Progress.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
    outfile:path.join(tmp,'app.js'),define:{'process.env.NODE_ENV':'"production"'},
  });
  const html=fs.readFileSync(path.resolve(__dirname,'../index.html'),'utf8').split('<body>')[0];
  fs.writeFileSync(path.join(tmp,'index.html'),html+'<body><link rel="stylesheet" href="./style.css"><div id="root"></div><script type="module" src="./app.js"></script></body></html>');
  const w=new BrowserWindow({width:980,height:640,frame:false,show:false,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
  const errors=[];
  w.webContents.on('console-message',e=>{if(e.level==='error'&&!e.message.includes('favicon'))errors.push(e.message);});
  const run=code=>w.webContents.executeJavaScript(code);
  const wait=async code=>{
    for(let i=0;i<100;i++){if(await run(code))return;await delay(40);}
    throw Error(code+' '+await run('document.body.innerText')+' '+errors.join('; '));
  };
  const shot=async name=>{
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:980}).toPNG());
  };
  await w.loadFile(path.join(tmp,'index.html'));
  await wait('window.ready && ready("A") && reading().length===2');
  const light=await run('getComputedStyle(el("main")).backgroundColor');
  await run('hide(true); window.dispatchEvent(new Event("blur"))');
  const before=await run('reading()');
  await delay(2160);
  const after=await run('reading()');
  const hiddenCounts=await run('[count("work"),count("consult")]');
  await run('finish();hide(false)');
  await delay(540);
  const wakeResult=await run('[el("#work").innerText.includes("Ready A"),el("#discussion").textContent,reading().length]');
  console.log('timer before and after hiding, list reads, visible without focus',before,after,hiddenCounts,wakeResult);
  assert.notEqual(before[0],after[0]);
  assert.notEqual(before[1],after[1]);
  assert.deepEqual(hiddenCounts,[1,1]);
  assert.deepEqual(wakeResult,[true,'idle',0]);
  await run('hold("work");emit()');
  await wait('delayed.length===1');
  await run('hold("consult");emit("A","consult")');
  await wait('delayed.length===2');
  await run('change("B")');
  await wait('ready("B")');
  await run('delayed.splice(0).forEach(send=>send());emit("A");emit("A","consult")');
  await delay(350);
  assert.ok(await run('ready("B")'));
  const wakeReads=await run('[count("work"),count("consult")]');
  await run('hide(true);wake();wake()');
  await delay(350);
  assert.deepEqual(await run('[count("work"),count("consult")]'),wakeReads.map(n=>n+1));
  const reads=await run('count("work")');
  await run('for(let i=0;i<100;i++)emit("B")');
  await delay(600);
  const bursts=await run('count("work")')-reads;
  assert.ok(bursts>0&&bursts<=2,'Burst read count '+bursts);
  await run('langs(true); latest("B").lastToolAt=Date.now();emit("B")');
  await wait('reading()[0]?.includes("Last tool")');
  assert.notEqual(await run('getComputedStyle(el("main")).backgroundColor'),light);
  await run('document.querySelector("button[aria-label=\'View team activity\']").click()');
  await wait('document.querySelector("dialog[open] [role=timer]")?.innerText.includes("Last tool")');
  assert.doesNotMatch(await run('document.body.innerText'),/[\u4e00-\u9fff]/);
  await shot('progress-dark');
  await run('hold("work");emit("B")');
  await wait('delayed.length===1');
  await run('finish("B");document.dispatchEvent(new Event("resume"))');
  await wait('el("#work").innerText.includes("Ready B") && el("#discussion").textContent==="idle"');
  await run('delayed.shift()()');
  await delay(350);
  assert.ok(await run('reading().length===0 && calls.every(c=>c.type==="list")'));
  // Without a focus/visibility event or a host push, only active jobs should
  // need one low-frequency reconciliation. Consultations remain idle.
  await run('delete latest("B").ended; latest("B").phase="running"; books.B.revision++; emit("B")');
  await wait('reading().length>=2');
  await delay(350);
  const counts=await run('[count("work"),count("consult")]');
  await run('finish("B");window.dispatchEvent(new Event("blur"))');
  await delay(31000);
  assert.deepEqual(await run('[count("work"),count("consult")]'),[counts[0]+1,counts[1]]);
  assert.ok(await run('reading().length===0 && el("#work").innerText.includes("Ready B")'));
  assert.deepEqual(errors,[]);
  console.log('PASS hidden timers, wake, burst reads, project identity, stale receipts, active-only fallback, no dispatch');
  w.destroy();
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
