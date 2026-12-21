const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
function load(...modules) {
  const S = {core:require("./core.cjs"),toolLabels:{}}
  let file
  const ctx = vm.createContext({ Scholar:S, URL, TextDecoder, console, setTimeout, clearTimeout,Services:{prefs:{getStringPref:()=>"{}"}},
    IOUtils:{
      exists: async () => !!file,
      readJSON: async () => JSON.parse(file),
      readUTF8: async () => file,
      writeJSON: async (_,obj) => file = JSON.stringify(obj),
      writeUTF8: async (_,str) => file = str
    },
    Zotero:{Items:{getByLibraryAndKey:()=>({key:"PDF"})},Utilities:{randomString:()=>Math.random().toString(36)},logError:console.error}
  })
  if(modules.includes('controller'))modules.unshift('agent-turn')
  for(const mod of modules) vm.runInContext(fs.readFileSync('plugin/src/'+mod+'.js','utf8'),ctx)
  return S
}

test("arXiv 版本、旧编号、非法来源", () => {
  const s = load('library')
  assert.equal(s.parseArxiv('https://arxiv.org/pdf/1706.03762v5.pdf?x'), '1706.03762v5')
  assert.equal(s.parseArxiv('arXiv:math.GT/0309136v1'), 'math.GT/0309136v1')
  for (const bad of ['https://example.org/abs/1706.03762','1706.03762v0','../../x','123']) assert.throws(()=>s.parseArxiv(bad))
})
test("禁止 URL 夹带密钥、非 HTTPS 远端、远端 OpenCode", () => {
  const s = load('settings')
  for (const bad of ['https://key@example.com','https://example.com/v1?key=x','http://example.com','file:///tmp/a'])
    assert.throws(()=>s.endpoint(bad))
  assert.equal(s.endpoint('http://127.0.0.1:1234/v1/'),'http://127.0.0.1:1234/v1')
  assert.throws(()=>s.endpoint('https://example.com',true))
})
test("快译隔离、服务绑定、分叉和不同论文的并行会话", async () => {
  const s = load('settings','controller','store')
  await s.store.init('memory')
  s.mount = () => ({render(){},destroy(){}})
  const errors = [], calls = []
  s.alert = (_,m) => errors.push(m)
  const cfg = {baseURL:'https://chat.test/v1',model:'chat',apiKey:'chat',
    translateURL:'https://translator.test/v1',translateModel:'translate',translateKey:'independent'}
  s.config = () => ({...cfg})
  s.generate = async opts => {
    calls.push(opts)
    opts.onDelta('line')
    return 'answer'
  }
  const ctx = {win:{AbortController},key:'1:ABC',title:'paper'}
  const a = s.connect(ctx), b = s.connect({...ctx,key:'1:DEF'})
  await a.act('send','history')
  assert.equal(b.state().session.messages.length,0)
  ctx.selection = {text:'selection',pageIndex:4,attachmentID:7}
  await a.act('translate')
  assert.equal(calls[1].config.apiKey,'independent')
  assert.equal(calls[1].messages[1].content,'selection')
  assert.doesNotMatch(JSON.stringify(calls[1].messages),/history|paper/)
  assert.equal(a.state().session.messages[3].source.pageIndex,4)
  const id = a.state().session.id
  await a.act('fork',1)
  assert.notEqual(a.state().session.id,id)
  assert.equal(a.state().session.messages.length,2)
  cfg.baseURL = 'https://second.test/v1'
  await a.act('send','should not be sent')
  assert.equal(calls.length,2)
  assert.match(errors.pop(),/地址/)
  assert.deepEqual(errors,[])
  await s.store.flush()
})


test('会话恢复、未完成回复、归档保护和删除', async () => {
  const {store} = load('store')
  await store.init('memory')
  const {id} = store.create('1:A','opencode')
  const session = store.liveProject('1:A').sessions[0]
  Object.assign(session, {status:'running',draft:'draft',remoteId:'ses_abc',
    endpoint:'http://localhost:4000',apiKey:'secret',messages:[
      {role:'user',text:'question'}, {role:'assistant',text:'partial',partial:true}
    ]})
  assert.equal(store.archive('1:A',id,true),false)
  assert.equal(store.remove('1:A',id),false)
  store.touch()
  await store.flush()
  assert.equal((await store.init('memory')).recovered,1)
  const restored = store.liveProject('1:A').sessions[0]
  assert.equal(restored.endpoint,session.endpoint)
  assert.equal(restored.apiKey,undefined)
  assert.equal(restored.status,'stopped')
  assert.equal(restored.draft,'draft')
  assert.equal(store.fork('1:A',id,1),null)
  assert.equal(store.remove('1:A',id),true)
  assert.equal(store.project('1:A').sessions.length,0)
  await store.flush()
})

test('流式中文跨字节分包、JSON 响应和思考等级', async ()=>{
  const S = load('models')
  const result = [], reqs = []
  const wire = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"中文"}}]}\r\n\r\ndata: [DONE]\n\n')
  const opts = {
    config:{baseURL:'https://test.invalid/v1',model:'test'},session:{backend:'chat',effort:'low'},
    win:{TextDecoder,fetch:async(url,req)=>{
      reqs.push([url,req])
      return new Response(new ReadableStream({start(c){for(const b of wire)c.enqueue(Uint8Array.of(b));c.close()}}),
        {headers:{'content-type':'text/event-stream'}})
    }},messages:[],onDelta:s=>result.push(s)
  }
  assert.equal(await S.generate(opts),'中文')
  assert.equal(result.join(''),'中文')
  assert.equal(JSON.parse(reqs[0][1].body).reasoning_effort,'low')
  assert.equal(reqs[0][1].redirect,'error')
  const phases=[]
  opts.onPhase=phase=>phases.push(phase)
  opts.win.fetch=async()=>new Response('data: {"choices":[{"delta":{"reasoning_content":"SECRET"}}]}\n\ndata: {"choices":[{"delta":{"content":"完成"}}]}\n\ndata: [DONE]\n\n')
  assert.equal(await S.generate(opts),'完成')
  assert.deepEqual(phases,['思考中'])
  assert.deepEqual(result,['中文','完成'])
  opts.win.fetch=async()=>Response.json({choices:[{message:{content:'ok'}}]})
  assert.equal(await S.generate(opts),'ok')
  opts.win.fetch=async()=>new Response('data: {"choices":[]}\n')
  await assert.rejects(S.generate(opts),/中断/)
})

test("OpenCode 拒绝外部服务地址，不会向旧服务发送任何数据",async()=>{
  const S=load("models")
  let fetched=false
  const opts={win:{URL,fetch(){fetched=true}},config:{ocURL:"http://localhost:4096"},session:{backend:"opencode"}}
  await assert.rejects(S.generate(opts),/接入点/)
  assert.equal(fetched,false)
})

function ocFixture(handler,protocol="chat") {
  const S=load("models","runtime")
  S.withManaged=(_win,_spec,_signal,send)=>send({ocURL:"http://127.0.0.1:41000",ocModel:"test/mock",protocol,
    router:{bind(){return ()=>{}}}})
  const ctl=new AbortController()
  const session={backend:"opencode",remoteId:"ses_fixture"}
  const calls=[]
  const win={URL,fetch:async(url,opts)=>{
    const path=new URL(url).pathname
    calls.push(path)
    const response=handler(path,opts,ctl)
    if(response) return response
    if(path==="/api/info") return Response.json({version:"2.6.4"})
    if(path==="/api/session/ses_fixture") return Response.json({data:{
      id:session.remoteId,model:{providerID:"test",id:"mock"},outcome:"succeeded",
      permissions:[{action:"*",resource:"*",effect:"deny"}]
    }})
    if(path.endsWith("/prompt")) return Response.json({data:{id:"msg_user",type:"user",sessionID:session.remoteId}})
    if(path.endsWith("/wait")) return new Response(null,{status:204})
    throw new Error("Unexpected path: "+path)
  }}
  return {S,calls,run:(extra={})=>S.generate({win,session,config:{managed:{}},
    signal:ctl.signal,messages:[{role:"user",content:"test"}],...extra})}
}

test("OpenCode streams public updates, interleaves tools, and keeps reasoning and tool payloads out of messages",async()=>{
  const frames=[]
  let done=false,release
  const wait=new Promise(resolve=>{release=resolve})
  const f=ocFixture(path=>{
    if(path.endsWith("/wait"))return wait
    if(path.endsWith("/message"))return Response.json({data:[
      {type:"assistant",sessionID:"ses_fixture",content:[
        {type:"text",text:"先查第一页"},
        {type:"tool",name:"scholar_read",state:{status:"completed",output:"SECRET"}},
        {type:"reasoning",text:"SECRET"},
        ...(done?[{type:"text",text:"核对完成"}]:[])
      ]},{type:"user",id:"msg_user"},
      {type:"assistant",content:[{type:"text",text:"SECRET"}]}
    ]})
  })
  const timeout=setTimeout(()=>release(new Response(null,{status:204})),2000)
  try{
    const answer=await f.run({onProgress:frame=>{
      frames.push(frame)
      done=true
      release(new Response(null,{status:204}))
    }})
    assert.equal(answer,"核对完成")
    assert.equal(frames.length,2)
    assert.equal(frames[0].phase,"思考中")
    assert.equal(frames[0].steps[0].text,"先查第一页")
    assert.equal(frames[0].steps[1].tool,"read")
    assert.equal(frames[1].final,true)
    assert.doesNotMatch(JSON.stringify(frames),/SECRET/)
  }finally{clearTimeout(timeout)}
})

test("OpenCode 2 停止等待时向当前会话请求中断",async()=>{
  const f=ocFixture((path,req,ctl)=>{
    if(path.endsWith("/wait")) {
      ctl.abort()
      return Promise.reject(ctl.signal.reason)
    }
    if(path.endsWith("/interrupt")) {
      assert.equal(req.signal,null)
      return Response.json({interrupted:true})
    }
  })
  await assert.rejects(f.run(),{name:"AbortError"})
  assert.equal(f.calls.at(-1),"/api/session/ses_fixture/interrupt")
})

test("OpenCode 2 拒绝上轮回答及其他客户端插入的回答",async()=>{
  const reply={type:"assistant",content:[{type:"text",text:"unrelated"}]}
  const other={type:"user",id:"msg_other"}
  for(const data of [[reply,other],[reply,other,{type:"user",id:"msg_user"}]]) {
    const f=ocFixture(path=>path.endsWith("/message") && Response.json({data}))
    await assert.rejects(f.run(),/回答归属/)
    assert.equal(f.calls.filter(p=>p.endsWith("/prompt")).length,1)
  }
})

test("OpenCode 2 拒绝权限已扩大的会话",async()=>{
  const f=ocFixture(path=>path.endsWith("ses_fixture") && Response.json({data:{
    id:"ses_fixture",permissions:[{action:"*",resource:"*",effect:"deny"},{action:"edit",resource:"*",effect:"allow"}]
  }}))
  await assert.rejects(f.run(),/权限/)
  assert(!f.calls.some(p=>p.endsWith("/prompt")))
})

test("运行包仅使用支持的平台与固定官方版本，拒绝错误版本",async()=>{
  const s=load("runtime")
  for(const os of ["Linux","WINNT","Darwin"]) for(const abi of ["x86_64-gcc3","aarch64-msvc"]){
    const r=s.runtime.target(os,abi)
    assert.match(r.sha,/^[a-f0-9]{64}$/)
    assert.equal(r.url,"https://github.com/anomalyco/opencode/releases/download/v2.6.4/"+r.archive)
    assert.ok(r.size>100000000)
    assert.equal(r.tar,os==="Linux")
  }
  assert.throws(()=>s.runtime.target("Linux","riscv64-gcc3"),/架构/)
  const f=ocFixture(path=>path==="/api/info" && Response.json({version:"3.0.0"}))
  await assert.rejects(f.run(),/版本不符/)
  assert.deepEqual(f.calls,["/api/info"])
})

test("文库命令仅解析允许的操作，拒绝无参数或多行命令",async()=>{
  const s=load("catalog","library")
  assert.equal(s.catalogCommand("/检索 policy gradient").value,"policy gradient")
  assert.equal(s.catalogCommand('{"action":"标记","value":"待读"}',true).kind,"tag")
  assert.equal(s.catalogCommand('{"action":"删除","value":"所有"}',true),null)
  assert.equal(s.catalogCommand('{"action":"constructor","value":"text"}',true),null)
  assert.throws(()=>s.catalogCommand("/归类"))
  assert.throws(()=>s.catalogCommand("/标记 ABC\nprivate"))
  const p=await s.runCatalog({},s.catalogCommand("/搜索 transformer"),[],null,true)
  assert.equal(p.proposal.kind,"online")
  assert.equal(s.catalogCommand("/导入 1706.03762v5"),null)
  assert.equal(s.catalogCommand("/导入 1706.03762v5 并翻译成中文"),null)
})

test("公共项目隔离文库，模型提议绑定发送时的选择，离线操作不进入提示词",async()=>{
  const s=load("settings","catalog","controller","store")
  await s.store.init("memory")
  s.mount=()=>({render(){},destroy(){}})
  s.config=()=>({managed:{id:"one",url:"https://example.test/v1",model:"test"}})
  const errors=[]
  s.alert=(_,text)=>errors.push(text)
  let key="A"
  const win={AbortController,ZoteroPane:{getSelectedItems:()=>[
    {key,isRegularItem:()=>true,libraryID:1,getField:()=>"Sensitive"},
    {key:"B",isRegularItem:()=>true,libraryID:2,getField:()=>"Other"}
  ]}}
  const lib=id=>s.connect({win,libraryID:id,key:"library:"+id},{})
  const a=lib(1),b=lib(2)
  assert.notEqual(a.state().session.id,b.state().session.id)
  await a.act("send","/标记 离线操作")
  let call
  s.generate=async req=>{call=req;key="C";return '{"action":"归类","value":"近期"}'}
  await a.act("send","把所选论文加入近期")
  const proposal=a.state().session.messages.at(-1).proposal
  assert.equal(proposal.targets.length,1)
  assert.equal(proposal.targets[0].key,"A")
  assert.doesNotMatch(JSON.stringify([call.messages,call.session.title]),/Sensitive|离线操作/)
  assert.equal(b.state().session.messages.length,0)
  assert.deepEqual(errors,[])
  await s.store.flush()
  await s.store.init("memory")
  assert.equal(lib(1).state().session.messages.at(-1).proposal.targets[0].key,"A")
})

test("从 OpenAI 兼容接入点获取模型并去重",async()=>{
  const s=load("settings")
  const data={
    "/v1/models":{data:[{id:"b"},{id:"a"},{id:"a"}]},
  }
  const win={fetch:async(url,options)=>{
    if(url.endsWith("/models"))assert.equal(options.headers.Authorization,"Bearer test")
    assert.equal(options.redirect,"error")
    assert.equal(options.credentials,"omit")
    return Response.json(data[new URL(url).pathname])
  }}
  assert.deepEqual([...await s.indexModels(win,{url:"https://test.invalid/v1",oc:false},"test")],["a","b"])
})

test("OpenCode protocols map to bundled SDKs and use corresponding model index authentication",async()=>{
  const s=load("settings","managed")
  for(const [protocol,npm] of [["chat","openai-compatible"],["responses","openai"],["anthropic","anthropic"]]){
    const url=protocol==="anthropic"?"https://api.test/":"https://api.test/v1/"
    const cfg=s.openCodeFile({url,model:"test",protocol,apiKey:"test-secret"})
    assert.equal(cfg.provider.scholar.npm,"@ai-sdk/"+npm)
    assert.equal(cfg.provider.scholar.options.baseURL,"https://api.test/v1")
    assert.ok(!JSON.stringify(cfg).includes("test-secret"))
    await s.indexModels({fetch:async(target,{headers})=>{
      assert.equal(target,"https://api.test/v1/models")
      assert.equal(headers.Authorization,protocol==="anthropic"?undefined:"Bearer test-secret")
      assert.equal(headers["x-api-key"],protocol==="anthropic"?"test-secret":undefined)
      assert.equal(headers["anthropic-version"],protocol==="anthropic"?"2023-06-01":undefined)
      return Response.json({data:[{id:"test"}]})
    }},{url,ocProtocol:protocol},"test-secret")
  }
  assert.equal(s.ocProvider("https://api.test/proxy/v1","anthropic").baseURL,"https://api.test/proxy/v1")
  assert.throws(()=>s.openCodeFile({url:"https://api.test",model:"test",protocol:"constructor"}))
})

test("0.1.1 升级保留对话与快译，忽略外部服务和密钥字段",()=>{
  const Scholar={core:require("./core.cjs")}
  const old={baseURL:"https://api.test/v1",model:"chat",translateURL:"https://t.test",translateModel:"t",ocURL:"http://localhost:4096",ocModel:"test/a"}
  vm.runInNewContext(["credentials","settings"].map(name=>fs.readFileSync("plugin/src/"+name+".js","utf8")).join("\n"),{Scholar,Services:{prefs:{getStringPref:()=>JSON.stringify({...old,apiKey:"legacy"})}}})
  const current=Scholar.config()
  assert.equal(current.model,"chat")
  assert.equal(current.translateModel,"t")
  assert.equal(current.translationConcurrency,16)
  assert.equal(current.apiKey,"")
  assert.equal(current.ocURL,undefined)
  assert.equal(current.managed,undefined)
})


test("0.2.x 接入点新增全文翻译用途，移除外部服务并保留快译绑定",()=>{
  const Scholar={core:require("./core.cjs")}
  const prefs={version:2,endpoints:[
    {id:"a",oc:false,url:"https://example.test/v1"},
    {id:"b",oc:true,url:"http://127.0.0.1:4096"}
  ],routes:{chat:{endpoint:"a",model:"direct"},translate:{endpoint:"a",model:"quick"},oc:{endpoint:"b",model:"old/model"}}}
  vm.runInNewContext(["credentials","settings"].map(name=>fs.readFileSync("plugin/src/"+name+".js","utf8")).join("\n"),{Scholar,Services:{prefs:{getStringPref:()=>JSON.stringify(prefs)}}})
  const old=Scholar.config()
  assert.equal(old.fullURL,"")
  assert.equal(old.translationConcurrency,16)
  assert.equal(old.ocModel,undefined)
  assert.equal(old.translateModel,"quick")
  assert.equal(old.managed,undefined)
  prefs.routes.full={endpoint:"a",model:"full"}
  prefs.routes.oc={endpoint:"a",model:"agent"}
  prefs.endpoints[0].keyUsed=true
  const current=Scholar.config()
  assert.equal(current.managed.model,"agent")
  assert.equal(current.managed.protocol,"chat")
  prefs.endpoints[0].ocProtocol="responses"
  const updated=Scholar.config()
  assert.equal(updated.managed.protocol,"responses")
  assert.equal(updated.fullURL,current.fullURL)
  assert.equal(updated.fullModel,current.fullModel)
  assert.equal(current.managed.missingKey,true)
  assert.equal(current.ocPassword,undefined)
  assert.equal(current.ocURL,undefined)
  assert.equal(current.fullURL,current.managed.url)
  assert.equal(current.fullModel,"full")
  assert.equal(current.translateModel,"quick")
})

test("全文翻译并发数按整数读取，缺省或超出 1 到 16 时恢复默认值",()=>{
  const Scholar={core:require("./core.cjs")}
  const prefs={version:3,endpoints:[{id:"a",url:"https://example.test/v1"}],routes:{full:{endpoint:"a",model:"full"}}}
  vm.runInNewContext(["credentials","settings"].map(name=>fs.readFileSync("plugin/src/"+name+".js","utf8")).join("\n"),{Scholar,Services:{prefs:{getStringPref:()=>JSON.stringify(prefs)}}})
  prefs.translationConcurrency=4
  assert.equal(Scholar.config().translationConcurrency,16)
  prefs.translationConcurrency=2
  assert.equal(Scholar.config().translationConcurrency,2)
  prefs.translationConcurrencyDefault=16
  for (const value of [undefined,null,0,-1,17,1.5,"7",true]){
    prefs.translationConcurrency=value
    assert.equal(Scholar.config().translationConcurrency,16)
  }
  for (let n=1;n<=16;n++){
    prefs.translationConcurrency=n
    const cfg=Scholar.config()
    assert.equal(cfg.translationConcurrency,n)
    assert.equal(cfg.fullModel,"full")
    assert.equal(cfg.openCode.translationConcurrency,undefined)
  }
})

test("独立 OpenCode 配置仅写入所选模型，拒绝配置插值和凭据 URL",()=>{
  const s=load("settings","managed")
  const spec={url:"https://api.example.test/v1/",apiKey:"private-test-key",model:"org/agent"}
  const config=s.openCodeFile(spec)
  assert.equal(config.model,"scholar/org/agent")
  assert.equal(config.provider.scholar.npm,"@ai-sdk/openai-compatible")
  assert.equal(config.provider.scholar.options.apiKey,"{env:SCHOLAR_API_KEY}")
  assert.equal(config.provider.scholar.options.baseURL,"https://api.example.test/v1")
  assert.deepEqual(Object.keys(config.provider.scholar.models),["org/agent"])
  assert.ok(!JSON.stringify(config).includes("private-test-key"))
  for (const model of ["","__proto__","{env:HOME}","{file:test}"])assert.throws(()=>s.openCodeFile({...spec,model}))
  assert.throws(()=>s.openCodeFile({...spec,url:"https://test.invalid/v1?key=test"}))
})

test("OpenCode 偏好只影响新建会话和 OpenCode 请求，划词快译独立",async()=>{
  const s=load("settings","controller","store","managed")
  await s.store.init("memory")
  s.mount=()=>({render(){},destroy(){}})
  const options={effort:"high",instructions:"推导请分步",auto:false,background:true,timeout:600}
  const managed={id:"a",url:"https://a.test",model:"m",options}
  s.config=()=>({openCode:options,managed,baseURL:"https://a.test",model:"direct",
    translateURL:"https://translator.test",translateModel:"quick"})
  const calls=[]
  s.generate=async request=>{calls.push(request);return "回答"}
  const ctx={win:{AbortController},key:"1:ABC",title:"paper"}
  const view=s.connect(ctx)
  assert.equal(view.state().session.effort,"default")
  await view.act("send","对话")
  await view.act("create","opencode")
  assert.equal(view.state().session.effort,"high")
  await view.act("effort","low")
  options.effort="medium"
  await view.act("send","提问")
  assert.equal(view.state().session.effort,"low")
  ctx.selection={text:"abc",pageIndex:0,attachmentID:1}
  await view.act("translate")
  assert.equal(calls.length,3)
  assert.doesNotMatch(calls[0].messages[0].content,/推导请分步/)
  assert.match(calls[1].messages[0].content,/推导请分步/)
  assert.doesNotMatch(calls[2].messages[0].content,/推导请分步/)
  assert.equal(calls[2].session.effort,"default")
  assert.equal(s.openCodeFile(managed).compaction.background,false)
  await view.act("create","opencode")
  assert.equal(view.state().session.effort,"medium")
  await s.store.flush()
})

test("接入点配置升级采用默认偏好，忽略无效值和未支持的 OpenCode 字段",()=>{
  const Scholar={core:require("./core.cjs")}
  const prefs={version:3,endpoints:[{id:"a",name:"A",url:"https://example.test"}],routes:{oc:{endpoint:"a",model:"m"}}}
  vm.runInNewContext(["credentials","settings"].map(name=>fs.readFileSync("plugin/src/"+name+".js","utf8")).join("\n"),{Scholar,Services:{prefs:{getStringPref:()=>JSON.stringify(prefs)}}})
  const defaults=Scholar.config().managed.options
  assert.deepEqual({...defaults},{effort:"default",timeout:180,auto:true,background:true,instructions:""})
  prefs.openCode={effort:"max",timeout:-10,instructions:[],permissions:"allow"}
  assert.deepEqual(Scholar.config().managed.options,defaults)
})

test("文库数量问题、明确统计范围与模型建议",()=>{
  const s=load("catalog")
  for(const q of ["文献库有多少个文献？","请问，我的文库里现在一共有多少篇论文？","文库的文献数量是多少","/统计","/统计 文库"]){
    assert.deepEqual({...s.catalogCommand(q)},{kind:"count",value:"文库"})
  }
  for(const q of ["当前分类有多少篇论文？","这个文件夹里的文献总数是多少","/统计 当前分类"]){
    assert.equal(s.catalogCommand(q)?.value,"当前分类")
  }
  for(const q of ["文库里有多少篇关于机器人学的论文？","当前分类中有几篇2024年的文献？","文库里有多少条目？给最近的十篇打标签","文库里有多少个附件"]){
    assert.equal(s.catalogCommand(q),null)
  }
  assert.equal(s.catalogCommand('{"action":"统计","value":"当前分类"}',true).value,"当前分类")
  assert.equal(s.catalogCommand('{"action":"统计","value":"未读"}',true),null)
  assert.throws(()=>s.catalogCommand("/统计 2024"))
})

test("等待和流式响应的状态跟随会话，停止后清理计时",async()=>{
  const s=load("settings","controller","store")
  await s.store.init("memory")
  s.mount=()=>({render(){},destroy(){}})
  s.config=()=>({baseURL:"https://test.invalid",model:"mock"})
  let call
  s.generate=opts=>new Promise((resolve,reject)=>{
    call=opts
    opts.signal.addEventListener("abort",()=>reject(opts.signal.reason))
  })
  const a=s.connect({win:{AbortController},key:"p:1",title:"测试"})
  const id=a.state().session.id
  const pending=a.act("send","这是一个测试")
  assert.equal(a.state().progress,"思考中")
  const start=a.state().startedAt
  assert.ok(start>0)
  await a.act("create","chat")
  assert.equal(a.state().progress,undefined)
  call.onDelta("回答")
  await a.act("select",id)
  assert.equal(a.state().startedAt,start)
  assert.equal(a.state().progress,"生成回答中")
  await a.act("stop")
  await pending
  assert.equal(a.state().progress,undefined)
  assert.equal(a.state().startedAt,undefined)
  assert.equal(a.state().session.status,"stopped")
  assert.equal(a.state().busyCount,0)
  await s.store.flush()
})

for (const prior of [0,4]) test(`${prior ? '0.5.x' : '0.4.x'} OpenCode 续聊另建工具会话，同一接入点保留上下文`,async()=>{
  const S=load("models","runtime","mcp");
  const tools=["ls","grep","read","catalog","propose_note","propose_comment"].map(name=>({name})),router=S.toolRouter(tools);
  S.withManaged=(_win,_spec,_signal,send)=>send({ocURL:"http://127.0.0.1:41000",ocModel:"test/mock",router});
  const session={backend:"opencode",remoteId:"ses_old"};
  const deny={action:"*",resource:"*",effect:"deny"};
  const next={id:"ses_new",permissions:[deny,...tools.map(t=>({action:"scholar_"+t.name,resource:"*",effect:"allow"}))],
    model:{id:"mock",providerID:"test"},outcome:"succeeded"};
  let prompt,newID;
  const win={URL,fetch:async(url,opts)=>{
    const path=new URL(url).pathname;
    if(path==="/api/info")return Response.json({version:"2.6.4"});
    if(path==="/api/session/ses_old")return Response.json({data:{id:"ses_old",permissions:next.permissions.slice(0,1+prior)}});
    if(path==="/api/session"){
      assert.deepEqual(JSON.parse(opts.body).permissions,next.permissions);
      return Response.json({data:next});
    }
    if(path==="/api/session/ses_new")return Response.json({data:next});
    if(path.endsWith("/ses_new/prompt")){
      prompt=JSON.parse(opts.body).text;
      return Response.json({data:{id:"msg_new",type:"user",sessionID:"ses_new"}});
    }
    if(path.endsWith("/wait"))return new Response(null,{status:204});
    if(path.endsWith("/message"))return Response.json({data:[
      {type:"assistant",content:[{type:"text",text:"新回复"}]},{type:"user",id:"msg_new"}]});
    throw Error(path);
  }};
  const answer=await S.generate({win,session,config:{managed:{}},research:{tools,invoke:async()=>{}},
    signal:new AbortController().signal,onRemote:id=>{newID=id},messages:[
      {role:"assistant",content:"旧回答"},{role:"user",content:"追问"}]});
  assert.equal(newID,"ses_new");
  assert.match(prompt,/旧回答[\s\S]*追问/);
  assert.equal(answer,"新回复");
})

test("最后一条归档或删除后直接继续，未发送草稿不计入历史",async()=>{
  const s=load("settings","catalog","controller","store")
  s.mount=()=>({render(){},destroy(){}})
  s.alert=(_,error)=>assert.fail(error)
  s.config=()=>({managed:{id:"agent",url:"https://test.invalid",model:"demo"},openCode:{effort:"medium"}})
  s.generate=async()=>"完成"
  const ctx={win:{AbortController,ZoteroPane:{getSelectedItems:()=>[]}},libraryID:1,key:"library:1"}
  await s.store.init("memory")
  const view=s.connect(ctx), peer=s.connect(ctx)
  const sessions=()=>view.state().project.sessions
  assert.equal(sessions().length,0)
  assert.equal(view.state().session.backend,"opencode")
  await view.act("draft","问题")
  await view.act("create","chat")
  assert.equal(view.state().session.draft,"问题")
  await view.act("create","opencode")
  await view.act("effort","high")
  assert.equal(sessions().length,0)
  assert.equal(peer.state().session.draft,"问题")
  await s.store.flush()
  await s.store.init("memory")
  assert.equal(view.state().session.effort,"high")
  assert.equal(peer.state().session.draft,"问题")
  await view.act("send","   ")
  assert.equal(sessions().length,0)
  await Promise.all([view.act("send","问题"),peer.act("send","问题")])
  assert.equal(sessions().length,1)
  assert.equal(sessions()[0].messages.length,2)
  const id=sessions()[0].id
  await view.act("archive",{id,flag:true})
  assert.equal(view.state().session.pending,true)
  assert.equal(sessions().length,1)
  assert.equal(view.state().session.backend,"opencode")
  await peer.act("send","再次提问")
  assert.equal(sessions().length,2)
  assert.notEqual(view.state().session.id,id)
  assert.equal(sessions()[1].archived,true)
  assert.equal(s.store.remove(ctx.key,sessions()[0].id),true)
  await view.act("send","继续")
  assert.equal(sessions().length,2)
  assert.equal(sessions()[0].messages[0].text,"继续")
  await s.store.flush()
})

test("首发缺少配置时保留草稿，不建空会话，补配后可发送",async()=>{
  const s=load("controller","store")
  await s.store.init("memory")
  s.mount=()=>({render(){},destroy(){}})
  s.alert=(_,e)=>assert.fail(e)
  let settings=0
  s.config=()=>({})
  s.settings=()=>settings++
  const view=s.connect({win:{AbortController},key:"1:PDF",title:"论文"})
  await view.act("draft","请解释")
  await view.act("send","请解释")
  assert.equal(settings,1)
  assert.equal(view.state().session.draft,"请解释")
  assert.equal(view.state().project.sessions.length,0)
  s.config=()=>({baseURL:"local",model:"demo"})
  s.endpoint=url=>url
  s.generate=async()=>"回复"
  await view.act("send","请解释")
  assert.equal(view.state().project.sessions.length,1)
  assert.equal(view.state().session.draft,"")
  assert.equal(view.state().session.messages.length,2)
  await s.store.flush()
})

test("旧版空对话迁移成可发送草稿，历史和草稿分别恢复",async()=>{
  const s=load("controller","store")
  await s.store.init("memory")
  s.mount=()=>({render(){},destroy(){}})
  s.config=()=>({})
  const previous=s.store.create("p","chat")
  s.store.liveProject("p").sessions[0].messages.push({role:"user",text:"原有消息"})
  s.store.create("p","opencode","high")
  s.store.liveProject("p").sessions[0].draft="旧版未发送"
  await s.store.flush()
  await s.store.init("memory")
  const view=s.connect({win:{AbortController},key:"p"})
  assert.equal(view.state().session.pending,true)
  assert.equal(view.state().project.sessions.length,1)
  assert.equal(view.state().session.draft,"旧版未发送")
  assert.equal(view.state().session.effort,"high")
  await view.act("select",previous.id)
  assert.equal(view.state().session.messages[0].text,"原有消息")
  await view.act("create","opencode")
  assert.equal(view.state().session.draft,"旧版未发送")
  await s.store.flush()
  await s.store.init("memory")
  assert.equal(view.state().session.draft,"旧版未发送")
  assert.equal(view.state().project.sessions.length,1)
})

test("失败重试和重新回答复用原选段、保留草稿与旧答案，任务回执不发送给模型",async()=>{
  const s=load("settings","controller","store")
  await s.store.init("memory")
  s.mount=()=>({render(){},destroy(){}})
  const calls=[]
  let credential="old"
  s.config=()=>({baseURL:"https://chat.test",model:"chat",apiKey:credential})
  s.generate=async opts=>{
    calls.push(opts)
    if(calls.length===1)throw Error("HTTP 401")
    return "reply "+calls.length
  }
  const ctx={win:{AbortController},title:"title",key:"1:TEST",selection:{pageIndex:1,text:"original"}}
  const api=s.connect(ctx)
  await api.act("send","explain")
  const session=api.state().session
  const again=()=>api.act("retry",{index:1,sessionID:session.id})
  assert.equal(session.messages[1].failed,true)
  session.messages.push({role:"assistant",text:"private task",local:true,study:{id:"abc"}})
  session.draft="draft";ctx.selection={text:"new selection"}
  credential="fresh"
  await Promise.all([again(),again()])
  assert.equal(calls.length,2)
  assert.equal(calls[1].config.apiKey,"fresh")
  assert.equal(session.messages.length,3)
  assert.equal(session.messages[1].text,"reply 2")
  assert.equal(session.messages[0].failed,undefined)
  assert.equal(session.draft,"draft")
  assert.equal(ctx.selection.text,"new selection")
  await again()
  assert.equal(session.messages[1].past[0],"reply 2")
  assert.match(calls[2].messages.at(-1).content,/original/)
  assert.doesNotMatch(JSON.stringify(calls[2].messages),/new selection|private task|reply 2|401/)
  await api.act("send","follow up")
  await again()
  const branch=api.state().session
  assert.notEqual(branch.id,session.id)
  assert.equal(branch.messages.length,2)
  assert.equal(session.messages[4].text,"reply 4")
  assert.doesNotMatch(JSON.stringify(calls.at(-1).messages),/follow up/)
  await again()
  assert.equal(calls.length,5)
})

test("快译重试仍走快译服务，OpenCode 重答从原问题之前重建上下文",async()=>{
  const s=load("settings","controller","store")
  await s.store.init("memory")
  s.mount=()=>({render(){},destroy(){}})
  s.config=()=>({managed:{id:"oc",url:"https://remote.test",model:"oc"},translateURL:"https://translation.test",translateModel:"quick"})
  const seen=[]
  s.generate=async opts=>{
    seen.push([opts.session.remoteId,opts.config.model,opts.messages.at(-1).content])
    if(opts.session.backend==="opencode")opts.onRemote("ses_"+seen.length)
    return "answer"
  }
  const ctx={win:{AbortController},title:"title",key:"1:PDF"}
  const api=s.connect(ctx)
  await api.act("create","opencode")
  await api.act("send","question")
  const session=api.state().session
  assert.equal(session.remoteId,"ses_1")
  await api.act("retry",{index:1,sessionID:session.id})
  assert.equal(seen[1][0],null)
  assert.equal(session.remoteId,"ses_2")
  assert.deepEqual([...session.remoteIds],["ses_1","ses_2"])
  ctx.selection={text:"selected text",pageIndex:0}
  await api.act("translate")
  await api.act("retry",{index:3,sessionID:session.id})
  assert.deepEqual(seen[3],[undefined,"quick","selected text"])
  assert.equal(session.remoteId,"ses_2")
})

test("重启后保留会话和任务的 OpenCode 关联，分叉不接管原对话",async()=>{
  const {store}=load("store")
  await store.init("memory")
  const key="1:PDF", {id}=store.create(key,"opencode")
  const session=store.liveProject(key).sessions[0]
  Object.assign(session,{remoteIds:["ses_first","ses_retry"],remoteId:"ses_retry",remoteKeys:["id1.1"],
    messages:[{role:"assistant",local:true,text:"迁移批注",study:{remoteIds:["ses_migration"]}},
      {role:"user",text:"question"},{role:"assistant",text:"answer"}]})
  store.touch()
  await store.flush()
  await store.init("memory")
  const restored=store.allSessions()[0]
  assert.deepEqual([...restored.remoteIds],["ses_first","ses_retry"])
  assert.deepEqual([...restored.remoteKeys],["id1.1"])
  assert.deepEqual([...restored.messages[0].study.remoteIds],["ses_migration"])
  const branch=store.fork(key,id,2)
  assert.equal(branch.remoteId,null)
  assert.deepEqual([...branch.remoteIds],[])
  assert.deepEqual([...branch.messages[0].study.remoteIds],["ses_migration"])
  await store.flush()
})

test("OpenCode 失败读取本轮工具协议错误，保留具体原因",async()=>{
  const tools=load("agents","translation-agent","repair").repairTools
  const handler=path=>{
    if(path==="/api/session/ses_fixture")return Response.json({data:{
      id:"ses_fixture",model:{providerID:"test",id:"mock"},outcome:"failed",
      permissions:[{action:"*",resource:"*",effect:"deny"},
        ...tools.map(t=>({action:"scholar_"+t.name,resource:"*",effect:"allow"}))]
    }})
    if(path.endsWith("/message"))return Response.json({data:[
      {type:"assistant",error:{status:400,message:"model requires Responses for tool calls; this account only supports Chat Completions"}},
      {type:"user",id:"msg_user"}
    ]})
  }
  await assert.rejects(ocFixture(handler).run({research:{tools}}),e=>e.toolProtocol &&
    /Responses.*scholar_repair_report.*scholar_repair_read.*scholar_repair_apply.*本轮未执行工具/.test(e.message))
  await assert.rejects(ocFixture(handler,"responses").run({research:{tools}}),e=>e.toolProtocol &&
    /已选 Responses.*令牌分组/.test(e.message) && !e.message.includes("当前账号只支持"))
})

test("translation conversation uses the latest report, text-only recovery and explicit repair instructions",async()=>{
  const s=load("store","settings","agents","project","translation-agent","controller","tasks","study-ui")
  await s.store.init("memory")
  s.mount=()=>({render(){},destroy(){}})
  s.alert=(_,m)=>{throw Error(m)}
  s.config=()=>({managed:{id:"test",url:"https://test.invalid/v1",model:"m",apiKey:"key"}})
  const calls=[]
  s.generate=async request=>{
    calls.push(request)
    if(request.session.backend==="opencode")throw Object.assign(Error("Responses"),{toolProtocol:true})
    return "请核对图表。"
  }
  const ctx={win:{AbortController},title:"paper",key:"1:PDF"}
  const api=s.connect(ctx)
  await api.act("create","opencode")
  const session=api.state().session
  s.store.promote(ctx.key,session)
  session.messages.push({role:"assistant",local:true,text:"全文翻译",study:{kind:"full",id:"test",
    title:"paper",mode:"tex",arxiv:"2401.16889v2",status:"已完成",summary:"页面过高 31.1 pt",
    samples:{numeric_change:{source:"3 trials",translation:"两次试验"}}}})
  await api.act("send","哪里出了问题？")
  assert.equal(calls.length,0)
  assert.match(session.messages.at(-1).text,/3 trials/)
  await api.act("send","这次图表到底发生了什么？")
  assert.equal(calls.length,2)
  assert.match(calls[0].messages[0].content,/31.1 pt/)
  assert.match(calls[1].messages[0].content,/31.1 pt/)
  assert.equal(calls[1].session.backend,"chat")
  assert.equal(calls[1].config.model,"m")
  assert.equal(session.messages.at(-1).text,"请核对图表。")
  assert.equal(session.status,"idle")
  let repair
  s.startStudy=(context,kind,opts)=>{repair={context,kind,opts}}
  await api.act("send","/修复 第四页的表格越界")
  assert.equal(repair.kind,"full")
  assert.equal(repair.opts.arxiv,"2401.16889v2")
  assert.equal(repair.opts.saved,true)
  assert.match(repair.opts.hint,/第四页/)
  assert.equal(calls.length,2)
  await s.store.flush()
})

test("a renamed model is distinguished from a missing route without exposing raw provider errors",async()=>{
  const S=load("models")
  const run=error=>S.generate({session:{backend:"chat"},config:{baseURL:"https://test.invalid",model:"prior"},
    messages:[],win:{fetch:async()=>Response.json({error},{status:404})}})
  await assert.rejects(run({type:"model_not_found",message:"the old group PRIVATE"}),e=>
    e.status===404 && e.message.includes("重新获取模型") && e.message.includes("prior") && !e.message.includes("PRIVATE"))
  await assert.rejects(run({message:"No such route"}),e=>e.status===404 && !e.message.includes("重新获取模型"))
})

test("重试较早回答时固定文献变化不污染原会话且不重放旧托管历史",async()=>{
  const s=load("settings","catalog","controller","store","papers")
  await s.store.init("memory")
  s.mount=()=>({render(){},destroy(){}})
  s.config=()=>({managed:{id:"one",url:"https://example.test/v1",model:"test"}})
  const errors=[],sent=[]
  s.alert=(_,text)=>errors.push(text)
  s.papers.resolve=(_,session)=>session.papers.slice()
  s.papers.update=(_,session,entries)=>session.papers=s.papers.normalize(entries)
  s.targets=()=>[{key:"AAAAAAAA",title:"Focus A"},{key:"BBBBBBBB",title:"Focus B"}]
  s.researchTurn=(_ctx,_source,targets)=>({tools:[],description:targets.map(t=>t.title).join(",")})
  s.generate=async req=>{
    sent.push({messages:JSON.stringify(req.messages),remoteId:req.session.remoteId})
    req.onRemote("ses_"+sent.length)
    return "answer "+sent.length
  }
  const win={AbortController}
  const view=s.connect({win,libraryID:1,key:"library:1"},{})
  await view.act("attach")
  await view.act("send","compare two")
  await view.act("send","follow up")
  const originalQ=view.state().session.messages[2]
  await view.act("unpin","BBBBBBBB")
  await view.act("send","narrow request")
  const sessionID=view.state().session.id
  await view.act("retry",{index:3,sessionID})
  assert.equal(sent.length,4)
  assert.equal(originalQ.newContext,undefined)
  assert.doesNotMatch(sent[3].messages,/answer 1|compare two/)
  assert.match(sent[3].messages,/follow up|Focus A/)
  assert.equal(sent[3].remoteId,null)
  assert.deepEqual(errors,[])
})
test("更改固定文献后不向 OpenCode 重放此前的回答，重载保留资料列表",async()=>{
  const s=load("settings","catalog","controller","store","papers")
  await s.store.init("memory")
  s.mount=()=>({render(){},destroy(){}})
  s.config=()=>({managed:{id:"one",url:"https://example.test/v1",model:"test"}})
  const errors=[],sent=[]
  s.alert=(_,text)=>errors.push(text)
  s.papers.resolve=(_,session)=>session.papers.slice()
  s.papers.update=(_,session,entries)=>session.papers=s.papers.normalize(entries)
  s.targets=()=>[{key:"AAAAAAAA",title:"Focus A"},{key:"BBBBBBBB",title:"Focus B"}]
  s.researchTurn=(_ctx,_source,targets)=>({tools:[],description:targets.map(t=>t.title).join(",")})
  s.generate=async req=>{
    sent.push({messages:JSON.stringify(req.messages),remoteId:req.session.remoteId})
    req.onRemote("ses_"+sent.length)
    return "answer "+sent.length
  }
  const win={AbortController}
  const view=s.connect({win,libraryID:1,key:"library:1"},{})
  await view.act("attach")
  await view.act("send","compare two")
  await view.act("send","follow up")
  assert.equal(sent[1].remoteId,"ses_1")
  await view.act("unpin","BBBBBBBB")
  await view.act("send","narrow request")
  assert.match(sent[2].messages,/Focus A/)
  assert.doesNotMatch(sent[2].messages,/Focus B|answer 1|compare two|follow up/)
  assert.equal(sent[2].remoteId,null)
  assert.deepEqual(errors,[])
  await s.store.flush()
  await s.store.init("memory")
  assert.equal(view.state().session.papers[0].key,"AAAAAAAA")
  assert.equal(view.state().session.papers.length,1)
  assert.equal(view.state().session.messages.length,6)
})

function memoryFixture(S){
  const data={}
  let n=0
  S.lab={register:feature=>S.feature=feature,data:()=>data,mount(){}}
  S.store ||= {touch(){}}
  new Function("Scholar","Zotero",fs.readFileSync("plugin/src/memory.js","utf8"))(S,
    {Utilities:{randomString:()=>"id"+(++n)}})
  return S.memory
}

test("直连在等待意图期间忘记会重建首问，工具执行期间忘记不会再派发",async()=>{
  const S=load("settings","controller","models","usage")
  const m=memoryFixture(S),session={id:"chat",backend:"chat",status:"idle",messages:[],title:"chat"}
  const seen=[],states=[]
  const ctx={key:"A",title:"paper",parent:{key:"P",libraryID:1},win:{AbortController,fetch:async(_,req)=>{
    seen.push(req.body)
    const call={id:"call",function:{name:"scholar_memory",arguments:'{"action":"list"}'}}
    return Response.json({choices:[{finish_reason:"tool_calls",message:{tool_calls:[call]}}]})
  }}}
  const before=m.save(ctx,session,{scope:"paper",kind:"preference",text:"OLD_TOKEN"})
  S.store.liveProject=()=>({sessions:[session],active:session.id})
  S.store.intents={
    async begin(){
      if(!states.length)m.mutate(ctx,before,"forget")
      return {state:"started"}
    },
    async finish(id,result){states.push(result.state)}
  }
  S.mount=()=>({render(){}})
  S.config=()=>({baseURL:"https://test.invalid",model:"test"})
  S.researchTurn=(...args)=>({description:"tools",tools:S.feature.tools,async invoke(name,input){
    const row=m.save(ctx,session,{scope:"paper",kind:"preference",text:"NEW_TOKEN"})
    const result=S.feature.invoke(ctx,session,input,{onContextInput:args.at(-1)()})
    m.mutate(ctx,row,"forget")
    return result
  }})
  const view=S.connect(ctx)
  await view.act("send","first question")
  assert.deepEqual(states,["unsent","returned","unsent"])
  assert.equal(seen.length,1)
  assert.match(seen[0],/first question/)
  assert.doesNotMatch(seen[0],/OLD_TOKEN|NEW_TOKEN/)
  assert.match(session.messages.at(-1).text,/记忆已改变/)
})

test("OpenCode 只中断使用失效记忆的房间，旧绑定重放筛选后的历史",async()=>{
  const prompts=[],pending=new Map(),interrupts=[]
  let count=0
  function room(id){
    return Response.json({data:{id,model:{providerID:"test",id:"mock"},outcome:"succeeded",
      permissions:[{action:"*",resource:"*",effect:"deny"}]}})
  }
  const {S,run}=ocFixture((path,req)=>{
    if(path==="/api/session")return room("ses_"+(++count))
    const id=path.match(/ses_\w+/)?.[0]
    if(!id)return
    if(path.endsWith("/prompt")){
      prompts.push([id,JSON.parse(req.body).text])
      return Response.json({data:{id:"msg",type:"user",sessionID:id}})
    }
    if(path.endsWith("/interrupt"))interrupts.push(id)
    if(path.endsWith("/wait") && prompts.length<=2)return new Promise(r=>pending.set(id,r))
    if(path.endsWith("/message"))return Response.json({data:[
      {type:"assistant",content:[{type:"text",text:"ok"}]},{type:"user",id:"msg"}]})
    return room(id)
  })
  const m=memoryFixture(S)
  const chat=key=>({ctx:{parent:{key,libraryID:1}},session:{backend:"opencode",messages:[
    {role:"user",text:"initial question"},{role:"assistant",text:"UNKNOWN_ANSWER"}],remoteId:"ses_legacy"}})
  const a=chat("A"),b=chat("B")
  const row=m.save(a.ctx,a.session,{scope:"paper",kind:"preference",text:"PRIVATE_WORD"})
  function ask({ctx,session},text){
    session.messages.push({role:"user",text})
    const messages=[{role:"system",content:"system"}]
    const onContextInput=m.prepare(ctx,session,null,messages,{config:{}})
    return run({session,messages,onContextInput,onRemote(id,keys){
      Object.assign(session,{remoteId:id,remoteKeys:keys})
    }})
  }
  const both=Promise.all([ask(a,"question A"),ask(b,"question B")])
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(pending.size,2)
  const first=a.session.remoteId,second=b.session.remoteId
  assert.ok(prompts.every(([id,text])=>id!=="ses_legacy" && text.includes("initial question") && !text.includes("UNKNOWN_ANSWER")))
  assert.match(prompts.find(([id])=>id===first)[1],/PRIVATE_WORD/)
  m.mutate(a.ctx,row,"forget")
  assert.deepEqual(interrupts,[first])
  assert.equal(a.session.remoteId,null)
  assert.equal(b.session.remoteId,second)
  for(const release of pending.values())release(new Response(null,{status:204}))
  await both
  await ask(a,"next A")
  await ask(b,"next B")
  assert.notEqual(prompts[2][0],first)
  assert.doesNotMatch(prompts[2][1],/PRIVATE_WORD/)
  assert.equal(prompts[3][0],second)
  assert.doesNotMatch(prompts[3][1],/initial question/)
})

test("OpenCode 在记忆失效后撤销工具绑定，正在执行的工具结果不能回传",async()=>{
  const tools=[{name:"memory"}]
  const permissions=[{action:"*",resource:"*",effect:"deny"},{action:"scholar_memory",resource:"*",effect:"allow"}]
  let waiting,finish,started,release
  const wait=new Promise(resolve=>{waiting=resolve})
  const tool=new Promise(resolve=>{started=resolve})
  const {S,run,calls}=ocFixture(path=>{
    if(path.endsWith("ses_fixture"))return Response.json({data:{id:"ses_fixture",permissions,
      model:{providerID:"test",id:"mock"},outcome:"succeeded"}})
    if(path.endsWith("/wait")){
      waiting()
      return new Promise(resolve=>{finish=resolve})
    }
    if(path.endsWith("/interrupt"))return new Response(null,{status:204})
    if(path.endsWith("/message"))return Response.json({data:[
      {type:"assistant",content:[{type:"text",text:"done"}]},{type:"user",id:"msg_user"}]})
  })
  const m=memoryFixture(S),session={backend:"opencode",remoteId:"ses_fixture",remoteKeys:[],messages:[]}
  const ctx={parent:{key:"A",libraryID:1}}
  new Function("Scholar",fs.readFileSync("plugin/src/mcp.js","utf8"))(S)
  const router=S.toolRouter(tools)
  S.withManaged=(_,__,___,send)=>send({router,ocURL:"http://127.0.0.1:41000",ocModel:"test/mock"})
  const onContextInput=m.track(ctx,null)
  const request=run({session,onContextInput,research:{tools,async invoke(){
    const row=m.save(ctx,session,{scope:"paper",kind:"preference",text:"REVOKED"})
    const result=S.feature.invoke(ctx,session,{action:"list"},{onContextInput})
    started(row)
    await new Promise(resolve=>{release=resolve})
    return result
  }}})
  await wait
  const reply=router.reply({id:1,method:"tools/call",params:{name:"memory",_meta:{"ai.opencode/sessionID":"ses_fixture"}}})
  m.mutate(ctx,await tool,"forget")
  release()
  assert.equal((await reply).error.code,-32000)
  assert.equal(session.remoteId,null)
  assert.equal(calls.filter(p=>p.endsWith("/interrupt")).length,1)
  finish(new Response(null,{status:204}))
  await request
})

test("阅读器发起工具调用时按当前论文绑定翻译和旁注，不借用文库选择",async()=>{
  const S=load("settings","agents","controller","store","plans")
  S.core=require("./core.cjs")
  S.toolLabels={}
  new Function("Scholar",fs.readFileSync("plugin/src/plan-tools.js","utf8"))(S)
  await S.store.init("memory")
  S.mount=()=>({render(){}})
  S.alert=(_,m)=>assert.fail(m)
  S.config=()=>({baseURL:"https://test.invalid",model:"demo"})
  S.targets=()=>assert.fail("reader should not query the library selection")
  const bound=[]
  S.researchTurn=(ctx,source,selected,collection,_onTool,_onProposal,session,_events,focusScope)=>{
    const scope={ctx,source,selected,collection,session,focusScope}
    for(const [name,args] of [["translation_start",{source:"pdf"}],["margin_start",{scope:"all"}]])
      bound.push(S.plans.bindTool(name,scope,args).bound.target)
    return {description:"reader"}
  }
  S.generate=async()=>"ok"
  const view=S.connect({win:{AbortController},key:"1:ABC",title:"paper",parent:{libraryID:1,key:"ABC"},item:{key:"PDF"}})
  await view.act("send","翻译当前 PDF")
  assert.equal(bound.length,2)
  assert.equal(bound[0].paperKey,"ABC")
  assert.equal(bound[0].attachmentKey,"PDF")
  assert.equal(bound[1].attachmentKey,"PDF")
  await S.store.close()
})
