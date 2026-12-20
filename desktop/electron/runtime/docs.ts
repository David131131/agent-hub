// FastAPI's default Swagger UI depends on a public CDN. Keep that request
// blocked. Render a read-only same-origin fallback only for an empty Swagger
// mount. Run this fixed script in an isolated world, with no host bindings.
export const docsFallback = String.raw`
(async () => {
  const mount=document.getElementById('swagger-ui');
  if(!mount || mount.childElementCount || mount.textContent.trim())return;
  const main=document.createElement('main');
  main.style.cssText='margin:0 auto;max-width:900px;padding:32px 5%;font:15px/1.6 system-ui;color:#162d3a;background:white;overflow-wrap:anywhere';
  const add=(parent,tag,text,style='')=>{
    const el=document.createElement(tag);
    el.textContent=text;
    el.style.cssText=style;
    parent.append(el);
    return el;
  };
  const label=add(main,'small','本机 API 文档 · 只读','color:#476772');
  const title=add(main,'h1','正在读取接口信息…','font-size:26px;margin:8px 0 18px');
  mount.append(main);
  try{
    const response=await fetch('/openapi.json',{mode:'same-origin',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(5000)});
    if(!response.ok || !response.body)throw Error();
    const reader=response.body.getReader(), decoder=new TextDecoder();
    let size=0, body='';
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>2097152){await reader.cancel();throw Error();}
      body+=decoder.decode(value,{stream:true});
    }
    const schema=JSON.parse(body+decoder.decode());
    if(typeof schema?.openapi!=='string'||!schema.paths||typeof schema.paths!=='object')throw Error();
    const clean=(s)=>typeof s==='string'?s.slice(0,300):'';
    title.textContent=clean(schema.info?.title)||'API';
    const version=clean(schema.info?.version);
    if(version)label.textContent+=' · '+version;
    let count=0;
    for(const path in schema.paths){
      if(!path.startsWith('/')) continue;
      for(const method of ['get','post','put','patch','delete','head','options','trace']){
        const op=schema.paths[path]?.[method];
        if(!op)continue;
        if(++count>250){add(main,'p','仅显示前 250 个接口。');return;}
        const row=add(main,'section','','border-top:1px solid #dce6e9;padding:15px 0');
        add(row,'strong',method.toUpperCase(),'color:#09675e;background:#e3f4ef;display:inline-block;padding:2px 10px;border-radius:6px;font-size:13px;margin-right:12px');
        add(row,'code',clean(path),'font-size:15px');
        const summary=clean(op.summary)||clean(op.description);
        if(summary)add(row,'div',summary,'color:#456573;margin-top:6px');
      }
    }
    if(!count)add(main,'p','当前文档未列出接口。');
  }catch{
    title.textContent='无法读取本机接口文档';
    add(main,'p','预览已阻止外部脚本。请检查服务是否提供 /openapi.json 且文档不超过 2 MB。');
  }
})()
`;
