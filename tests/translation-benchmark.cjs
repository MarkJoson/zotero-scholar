// Offline replay. Measures dispatch and simulated latency, not inference.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const dir=process.argv[2];
if(!dir)throw Error("Usage: node tests/translation-benchmark.cjs /path/to/fixture");
const {segments}=JSON.parse(execFileSync("/usr/bin/python3",["-B","plugin/latex.py","prepare",dir],{maxBuffer:16000000}));
const S={};
new Function("Scholar",fs.readFileSync("plugin/src/translator.js","utf8"))(S);
const file=path.join(dir,"zh.json");
const zh=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):{};
// The replay service has a single answer per distinct input, including repeated headings.
const dictionary=new Map(segments.map(({id,text})=>[text,zh[id] || text]));
const answers=new Map(segments.map(r=>{
  const math=S.mathPlan(r.text);
  return [math.text,math.mask(dictionary.get(r.text))];
}));
const task=limit=>({win:{AbortController},signal:new AbortController().signal,config:{translationConcurrency:limit},opts:{mode:"tex"},update(){}});
async function run(){
  for(const limit of [1,4,8,16]){
    const data=new Map(),cache={key:(items,v)=>v+JSON.stringify(items),read:k=>data.get(k),write:(k,v)=>data.set(k,v)};
    const job=task(limit),t=performance.now();
    let peak=0,num=0,chars=0;
    const result=await S.translateBlocks(job,segments,cache,async(job,system,source)=>{
      chars+=source.length;
      const parts=source.split("\n\n\\par\n\n");
      assert.ok(parts.every(text=>answers.has(text)));
      peak=Math.max(peak,++num);
      await new Promise(r=>setTimeout(r,5+source.length%7));
      num--;
      return parts.map(text=>answers.get(text)).join("\n\n\\par\n\n");
    });
    assert.deepEqual([...result],segments.map(({id,text})=>[id,dictionary.get(text)]));
    const second=await S.translateBlocks(task(limit),segments,cache,()=>assert.fail("cache miss"));
    assert.deepEqual(second,result);
    assert.equal(job.translation.supplements,0);
    assert.ok(peak<=limit);
    console.log(JSON.stringify({blocks:segments.length,chars,requests:job.translation.requests,limit,peak,ms:Math.round(performance.now()-t)}));
  }
}
run().catch(e=>{console.error(e.message.slice(0,300));process.exitCode=1;});
