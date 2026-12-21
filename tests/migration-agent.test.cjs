const test=require("node:test"), assert=require("node:assert/strict"),fs=require("node:fs");
function runtime(){
  const S={store:{touch(){}},refreshStudySessions(){},studyJob:m=>m?.job};
  const items=[];
  function make(key,title,parent){
    const p={id:items.length+1,libraryID:1,key,parentItem:parent,parentID:parent?.id,
      getField:()=>title,isRegularItem:()=>!parent,isPDFAttachment:()=>!!parent,
      getAttachments:()=>items.filter(x=>x.parentID===p.id).map(x=>x.id)};
    items.push(p);return p;
  }
  const a=make("PAPERAAA","旧版论文"),b=make("PAPERBBB","新版论文");
  const src=make("SOURCEAA","first.pdf",a),dst=make("TARGETBB","second.pdf",b);
  const Zotero={Items:{get:ids=>ids.map(id=>items[id-1]),getAsync:async ids=>Zotero.Items.get(ids),
    getByLibraryAndKey:(id,k)=>items.find(i=>i.libraryID===id && i.key===k)},
    Search:class {addCondition(_,__,v){this.v=v;} async search(){return items.filter(p=>p.getField().includes(this.v)).map(p=>p.id);}}};
  const session={id:"sess",messages:[]},seen=[],selected=[a,b];
  const ctx={key:"library:1",libraryID:1,win:{AbortController,ZoteroPane:{getSelectedItems:()=>selected}},
    view:{state:()=>({session})},study:{open:(_,data)=>seen.push(data)},title:"文库"};
  S.startStudy=(ctx,kind,opts)=>{
    const job={id:"job0",ctx,opts,kind};
    session.messages.push({study:{kind},job});return job;
  };
  for(const file of ["agents","documents","migration-files","migration-agent","study"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+file+".js","utf8"))(S,Zotero);
  return {src,dst,session,ctx,seen,S,make,selected};
}
test("A/B 绑定两份明确的附件，切换选择后不会改写方向",async()=>{
  const {S,ctx,session,selected,src,dst}=runtime();
  await S.agents.route(ctx,session,"请把 A 文章的批注笔记等迁移到 B 文章。");
  selected.reverse();
  const job=S.migration.latest(session).job;
  assert.equal(job.ctx.item,src);assert.equal(job.opts.target,dst);
  await S.agents.route(ctx,session,"/迁移 A → B");
  assert.equal(S.migration.latest(session).job.ctx.item,dst);
  await S.agents.route(ctx,session,"@迁移 《旧版论文》 -> 《新版论文》");
  assert.equal(S.migration.latest(session).job.ctx.item,src);
  assert.equal(session.status,"idle");
});
test("同名或多份附件时请求选择，明确附件键不扁平化到父条目",async()=>{
  const {S,ctx,src,dst,make,selected,session,seen}=runtime();
  const third=make("THIRDDDD","old.pdf",src.parentItem);
  await S.agents.route(ctx,session,"请把《旧版论文》的高亮迁移到《新版论文》");
  assert.equal(seen.length,1);assert.equal(seen[0].migration.target,dst);
  assert.ok(!S.migration.latest(session));
  selected.splice(0,2,third,src);
  await S.agents.route(ctx,session,"@迁移 B → A");
  const {opts,ctx:bound}=S.migration.latest(session).job;
  assert.equal(opts.target,third);assert.equal(bound.item,src);
});
test("阅读 Agent 与本地命令走同一入口，拒绝同一附件、跨库或父条目键",()=>{
  const {S,ctx,session,src,dst}=runtime();
  const preview=(source,target)=>S.agents.delegate("migration_preview",{ctx,session},{source,target});
  assert.match(preview("papers/PAPERBBB/SOURCEAA.txt",dst.key).error,/来源/);
  assert.ok(preview(src.key,src.key).error);assert.ok(preview(src.key,dst.parentItem.key).error);
  assert.equal(preview("papers/PAPERAAA/SOURCEAA.txt",dst.key).target,dst.key);
  dst.libraryID=2;
  assert.ok(preview(src.key,dst.key).error);
  assert.equal(session.messages.length,1);
});
test("先写批注后改笔记链接，单项失败保留成功项，撤销保护编辑过的笔记及引用",async()=>{
  const {S,ctx,session,src,dst}=runtime();
  const calls=[];
  const mark={key:"NEW",parentID:dst.id},note={key:"NOTE"};
  const cards=[{source:{key:"OLD"},p:{},checked:true},{source:{key:"SKIP"},p:{},checked:true},{note,checked:true}];
  const job={kind:"migration",ctx:{item:src},target:dst,signal:{},cards,refresh(){},validators:[]};
  S.migrationMarks={apply:async c=>{calls.push(c.source.key);if(c===cards[1])throw Error("原批注已修改");return mark;}};
  S.migrationNotes={apply:async(c,a,b,links)=>{assert.equal(links.get("OLD"),mark);calls.push("note");return note;},
    undo:async()=>{calls.push("undo note");throw Error("笔记已修改");}};
  S.eraseMark=async()=>calls.push("undo mark");
  session.messages.push({job,study:{kind:"migration"}});
  await S.agents.route(ctx,session,"确认迁移");
  assert.deepEqual(calls,["OLD","SKIP","note"]);
  assert.match(job.error,/原批注已修改/);
  await S.agents.route(ctx,session,"/撤销迁移");
  assert.equal(calls.at(-1),"undo note");assert.equal(cards[0].item,mark);
  S.migrationNotes.undo=async()=>calls.push("undone");
  await S.agents.route(ctx,session,"撤销迁移");
  assert.deepEqual(calls.slice(-2),["undone","undo mark"]);
  assert.ok(cards.every(c=>!c.item));
});
test("手动定位需要目标实际的唯一原句，只替换对应预览",async()=>{
  const {S,ctx,session,src,dst}=runtime();
  const card={number:1,source:{key:"OLD"},checked:false};
  const job={kind:"migration",ctx:{item:src},target:dst,signal:{},cards:[card],refresh(){},validators:[]};
  session.messages.push({job,study:{kind:"migration"}});
  const rows=[{text:"在第二页有对应句子",pageIndex:1},{text:"在第四页有对应句子",pageIndex:3}];
  S.pdfParagraphs=async(ctx,pdf,page)=>rows.filter(p=>page===null || page===p.pageIndex);
  S.migrationMarks={verify(){},plan:(a,b,rows)=>rows};
  await S.agents.route(ctx,session,"/重定位 1 对应句子");
  assert.match(session.messages.at(-1).text,/多个匹配位置/);
  await S.agents.route(ctx,session,"/重定位 1 不存在的句子");
  assert.match(session.messages.at(-1).text,/找不到/);
  assert.equal(job.cards[0],card);
  await S.agents.route(ctx,session,"/重定位 1 p4 对应句子");
  assert.equal(job.cards[0].p,rows[1]);
  assert.ok(job.cards[0].checked);assert.equal(job.cards[0].number,1);
  assert.equal(job.cards[0].item,undefined);
});
test("迁移重试锁定来源和目标的原父条目，不跟随新选择或附件移动",()=>{
  const {S,ctx,session,src,dst,selected}=runtime();
  const info={kind:"migration",item:src.key,target:dst.key,snapshot:{files:[{parent:src.parentID},{parent:dst.parentID}]}};
  const retry=()=>S.agents.task("migration").restart({ctx,session,message:{study:info},info});
  selected.length=0;
  const job=retry();
  assert.equal(job.ctx.item,src);
  assert.equal(job.opts.target,dst);
  dst.parentItem=src.parentItem;
  dst.parentID=src.parentID;
  assert.throws(retry,/已移动/);
});
