const test=require("node:test"),assert=require("node:assert/strict");
const S={};
for(const file of ["study","translator"])new Function("Scholar",require("fs").readFileSync("plugin/src/"+file+".js","utf8"))(S);
const rows=n=>Array.from({length:n},(_,i)=>({id:"local-"+i,text:"Test "+i}));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function task(n=4,mode="tex"){
  const controller=new AbortController(),progress=[];
  return {win:{AbortController},controller,signal:controller.signal,opts:{mode},progress,
    config:{translationConcurrency:n,fullURL:"https://mock.invalid/v1"},
    update(label,f){if(f!=null)progress.push(f);}};
}
function disk(){
  const data=new Map();
  return {key:(items,v)=>v+JSON.stringify(items),read:k=>data.get(k),write:(k,v)=>data.set(k,v)};
}
const translate=items=>JSON.stringify(items.map(({id,text})=>({id,text:text.replace("Test","测试")})));
test("request budget stops after successful batches, keeps cached work, and resumes",async()=>{
  const input=rows(150),cache=disk(),first=task(16);
  first.config.maxTranslationRequests=2;
  const firstCalls=[];
  const ask=async(j,_,items)=>{
    firstCalls.push(items);
    return translate(items);
  };
  await assert.rejects(S.translateRows(first,input,null,cache,ask),e=>e.code==="TRANSLATION_BUDGET_EXCEEDED");
  assert.equal(first.translation.requests,2);
  assert.equal(firstCalls.length,2);
  const cachedIds=new Set(firstCalls.flatMap(items=>items.map(item=>item.text)));
  const resumed=task(16),resumeCalls=[];
  const result=await S.translateRows(resumed,input,null,cache,async(j,_,items)=>{
    resumeCalls.push(items);
    return translate(items);
  });
  assert.deepEqual([...result],input.map((r,i)=>[r.id,"测试 "+i]));
  assert.equal(resumeCalls.length,5);
  assert.equal(resumeCalls.some(items=>items.some(item=>cachedIds.has(item.text))),false);
});
test("character budget rejects before making any request",async()=>{
  const job=task(16);
  job.config.maxTranslationChars=1;
  let called=false;
  await assert.rejects(
    S.translateRows(job,rows(4),null,null,async()=>{
      called=true;
      return "[]";
    }),
    e=>e.code==="TRANSLATION_BUDGET_EXCEEDED"
  );
  assert.equal(called,false);
  assert.equal(job.translation.inputChars,0);
});
test("inputChars includes prompt and serialized payload",async()=>{
  const input=rows(4),job=task(4);
  let prompt,payload;
  const result=await S.translateRows(job,input,null,null,async(j,system,items)=>{
    prompt=system;
    payload=items;
    return translate(items);
  });
  assert.deepEqual([...result],input.map((r,i)=>[r.id,"测试 "+i]));
  assert.equal(job.translation.inputChars,(prompt || "").length+JSON.stringify(payload).length);
});
test("simultaneous papers share bounded slots, progress and output order survive reverse completion",async()=>{
  const input=rows(150),a=task(3),b=task(3,"pdf");
  let running=0,peak=0;
  const ask=async(j,_,items)=>{
    peak=Math.max(peak,++running);
    await wait(items[0].id==="1"?25:4);
    running--;
    return translate(items);
  };
  const result=await Promise.all([a,b].map(j=>S.translateRows(j,input,null,null,ask)));
  assert.equal(peak,3);
  for(const out of result)assert.deepEqual([...out],input.map((r,i)=>[r.id,"测试 "+i]));
  for(const j of [a,b]){
    assert.equal(j.translation.requests,7);
    assert.equal(j.progress.at(-1),1);
    assert.deepEqual(j.progress,[...j.progress].sort((x,y)=>x-y));
  }
});
test("legacy cache covering half of a merged unit and resume with a different concurrency",async()=>{
  const input=rows(14),cache=disk(),old=input.slice(0,12);
  cache.write(cache.key(old,"zh-2"),JSON.parse(translate(old)));
  const units=input.slice(0,11).map(r=>({...r,parts:[r.id]}));
  units.push({id:input[11].id,text:"Test 11 [[1]] Test 12 [[2]] Test 13",parts:input.slice(11).map(r=>r.id)});
  const a=task(),b=task(1);
  const first=await S.translateRows(a,input,units,cache,async(j,_,items)=>{
    assert.deepEqual(items.map(r=>r.id),["13","14"]);
    return translate(items);
  });
  assert.equal(a.translation.cached,12);
  const second=await S.translateRows(b,input,units,cache,()=>assert.fail("cache missed"));
  assert.deepEqual([...first],[...second]);
  assert.equal(b.translation.cached,14);
});
test("partial batches survive a failed retry; next launch only asks for the missing item",async()=>{
  const cache=disk(),input=rows(4),a=task();
  await assert.rejects(S.translateRows(a,input,null,cache,async(j,_,items)=>{
    if(items.length===4)return translate(items.slice(1));
    throw new Error("HTTP 401");
  }),/401/);
  assert.equal(a.translation.saved,3);
  const out=await S.translateRows(task(),input,null,cache,async(j,_,items)=>{
    assert.deepEqual(items.map(i=>i.id),["1"]);
    return translate(items);
  });
  assert.equal(out.size,4);
});
test("on HTTP 429 reduce concurrency and retry, authentication failure cancels the other calls",async()=>{
  const a=task(),b=task();
  let first=true;
  const out=await S.translateRows(a,rows(125),null,null,async(j,_,items)=>{
    if(first){first=false;throw Object.assign(Error("HTTP 429"),{status:429,retryAfter:20});}
    await wait(4);return translate(items);
  });
  assert.equal(out.size,125);
  assert.equal(a.translation.limit,2);
  assert.equal(a.translation.retries,1);
  let calls=0,aborted=0;
  await assert.rejects(S.translateRows(b,rows(125),null,null,async(j,_,items,r,s,signal)=>{
    if(++calls===1)throw Object.assign(Error("HTTP 401"),{status:401});
    return new Promise((resolve,reject)=>signal.addEventListener("abort",()=>{aborted++;reject(Error("cancel"));}));
  }),/401/);
  assert.equal(calls,4);
  assert.equal(aborted,3);
  assert.equal(b.translation.active,0);
});
test("stop during backoff does not dispatch another request or poison the next job",async()=>{
  const j=task(1);
  const pending=S.translateRows(j,rows(50),null,null,async()=>{
    throw Object.assign(Error("HTTP 429"),{status:429,retryAfter:12000});
  });
  setTimeout(()=>j.controller.abort(),10);
  await assert.rejects(pending,/已停止/);
  assert.equal(j.translation.requests,1);
  assert.equal(j.translation.retries,0);
  assert.equal((await S.translateRows(task(),rows(5),null,null,(j,s,x)=>translate(x))).size,5);
});
test("numeric changes alone never trigger a paid retry",async()=>{
  const input=["−3.5","±0.2","5%","1e-3","−2.5 %"].map((text,i)=>({id:String(i+1),text}));
  const output=["3.5","+0.2","5","1e+3","-2.5%"];
  const j=task(1);
  const result=await S.translateRows(j,input,null,null,async(_,system,rows)=>
    JSON.stringify(rows.map(({id})=>({id,text:output[Number(id)-1]}))));
  assert.deepEqual([...result.values()],output);
  assert.equal(j.translation.requests,1);
});
test("a bad item cannot discard other batches; restart sends only that item",async()=>{
  const input=rows(55),cache=disk(),a=task(1);
  await assert.rejects(S.translateRows(a,input,null,cache,async(j,_,items)=>
    translate(items.filter(row=>row.id!=="7"))),/第 1 批第 7 号/);
  assert.equal(a.translation.saved,54);
  assert.equal(a.translation.done,2);
  const out=await S.translateRows(task(),input,null,cache,async(j,_,items)=>{
    assert.deepEqual(items.map(r=>r.id),["7"]);
    return translate(items);
  });
  assert.equal(out.size,55);
});
test("a smaller provider request limit triggers subdivision",async()=>{
  const input=rows(7),a=task(1);
  const output=await S.translateRows(a,input,null,null,async(j,_,items)=>{
    if(items.length>3)throw Object.assign(Error("payload too large"),{status:413});
    return translate(items);
  });
  assert.equal(output.size,7);
  assert.equal(a.translation.requests,5);
  assert.equal(a.translation.splits,4);
  assert.equal(a.translation.retries,0);
});
test("no blind retries on ambiguous failures and at most one on explicit rate limiting",async()=>{
  for(const status of [408,429,500,502,503,504,undefined]){
    const job=task(1);
    await assert.rejects(S.translateRows(job,rows(2),null,null,async()=>{
      throw Object.assign(Error("fetch failed"),{status,retryAfter:1});
    }),/fetch failed/);
    assert.equal(job.translation.requests,status===429?2:1);
    assert.equal(job.translation.retries,status===429?1:0);
  }
});
test("partial output, a single supplement and a restart never resend cached prose",async()=>{
  const input=rows(3),a=task(1),cache=disk();
  input[0].text="This is a long English sentence returned unchanged by the model.";
  await S.translateRows(a,input,null,cache,async(j,_,items)=>translate(items.length===3?items.slice(0,2):items));
  assert.deepEqual(a.translation.causes,{"缺少对应编号":1});
  assert.equal(a.translation.requests,2);
  assert.equal(a.translation.supplements,1);
  assert.equal(a.translation.retries,0);
  await S.translateRows(task(1),input,null,cache,()=>assert.fail("cache miss"));
});
test("F01 five papers across providers share 16 slots and make round-robin progress",async()=>{
  const jobs=Array.from({length:5},(_,i)=>{
    const j=task(16);j.id="task"+i;j.config.fullURL+="/"+(i%2);return j;
  });
  let active=0,peak=0;
  const log=[];
  await Promise.all(jobs.map(job=>S.translateRows(job,rows(24*24),null,null,async(j,_,items)=>{
    peak=Math.max(peak,++active);log.push(j.id);
    await wait(3);active--;return translate(items);
  })));
  assert.equal(peak,16);
  assert.equal(new Set(log.slice(0,24)).size,5);
  assert.ok(jobs.every(j=>j.translation.requests===24));
  assert.equal(S.capacity.status().active,0);
});
test("F01 a throttled provider leaves the global slot free",async()=>{
  const one=task(1),two=task(1),log=[];
  two.config.fullURL+="/other";
  let start;
  const blocked=new Promise(resolve=>{start=resolve;});
  const slow=S.translateRows(one,rows(1),null,null,async(j,_,items)=>{
    log.push("a");
    if(log.length===1){start();throw Object.assign(Error("limit"),{status:429,retryAfter:75});}
    return translate(items);
  });
  await blocked;
  await S.translateRows(two,rows(1),null,null,async(j,_,items)=>{log.push("b");return translate(items);});
  await slow;
  assert.deepEqual(log,["a","b","a"]);
});
test("F02 priority, abort and pause while queued never reserve a slot",async()=>{
  const create=id=>Object.assign(task(1),{id});
  const [a,b,c,d,e]=["a","b","c","d","e"].map(create);
  const log=[];
  let release;
  const blocked=new Promise(resolve=>{release=resolve;});
  const go=job=>S.translateRows(job,rows(2),null,null,async(j,_,items)=>{
    log.push(job.id);
    if(j===a)await blocked;
    return translate(items);
  });
  const first=go(a),second=go(b),cancelled=go(c),fourth=go(d),fifth=go(e);
  await wait(5);
  b.planPause=new Promise(()=>{});
  c.controller.abort();
  await assert.rejects(cancelled,/停止/);
  S.capacity.prioritize("e");
  release();await Promise.all([first,fourth,fifth]);
  assert.deepEqual(log,["a","e","d"]);
  delete b.planPause;S.capacity.wake();await second;
  assert.deepEqual(log,["a","e","d","b"]);
});
test("F05 preflight uses the actual TeX block cache, duplicate headings and transport batching",async()=>{
  const cache=disk(),segments=rows(32);
  segments[31].text=segments[0].text;
  S.editions={preflight:async()=>({cache,segments})};
  const before=await S.capacity.estimate();
  assert.equal(before.requests,4);
  const job=task();
  await S.translateBlocks(job,segments,cache,async(_,system,text)=>text.replaceAll("Test","测试"));
  const after=await S.capacity.estimate();
  assert.equal(before.requests,job.translation.requests);
  assert.equal(after.requests,0);
  assert.equal(after.cached,32);
});
