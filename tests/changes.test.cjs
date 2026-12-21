const test = require('node:test');
const assert = require('node:assert/strict');

const vm=require('node:vm'),fs=require('node:fs');
const S={};
vm.runInNewContext(fs.readFileSync('plugin/src/changes.js','utf8'),{Scholar:S});

test('validateEdit accepts create and insert paths', () => {
  assert.ok(S.validateEdit({ action: 'create', path: 'papers/ABCD1234/', text: 'x' }));
  assert.ok(S.validateEdit({ action: 'create', path: 'notes/', text: 'x' }));
  assert.ok(S.validateEdit({ action: 'insert', path: 'papers/ABCD1234/ZERO1234.note.md', text: 'x' }));
});

test('validateEdit accepts replace with before and no heading', () => {
  assert.ok(S.validateEdit({ action: 'replace', path: 'notes/ABCD1234.md', before: 'old', text: 'new' }));
  assert.ok(S.validateEdit({ action: 'replace', path: 'papers/ABCD1234/ZERO1234.note.md', before: 'old', text: 'new' }));
});

test('validateEdit throws on invalid edits', () => {
  const invalid = [
    { action: 'replace', path: 'notes/ABCD1234.md', text: 'x' },
    { action: 'replace', path: 'notes/ABCD1234.md', before: 'x', heading: 'H', text: 'x' },
    { action: 'create', path: 'notes/abcd1234.md', text: 'x' },
    { action: 'insert', path: 'notes/ABCD1234.md', text: '   ' },
    { action: 'create', path: 'notes/ABCD1234.md', text: 'x'.repeat(8001) },
  ];
  for (const a of invalid) assert.throws(() => S.validateEdit(a));
});

test('reject cross-directory paths, arbitrary fields and body changes on insert',()=>{
  const valid={action:"insert",path:"notes/ABCDEFGH.md",text:"x"};
  for(const path of ["../notes/ABCDEFGH.md","notes/ABC12345.html","papers/ABC12345/meta.json","papers/ABC12345/ABCDEFGH.annotations.md"]){
    assert.throws(()=>S.validateEdit({...valid,path}));
  }
  for(const extra of [{libraryID:2},{before:"old"},{heading:" "},{text:"x".repeat(8001)},{text:"x\0y"}])
    assert.throws(()=>S.validateEdit({...valid,...extra}));
});

test('copied cards and model-supplied status cannot authorize changes',async()=>{
  for(const action of ["apply","undo","open","dismiss"]){
    const card={action:"insert",status:"pending",title:"copy",text:"text"};
    await S.decideChange({libraryID:1},card,action,()=>assert.fail('unexpected action'));
    assert.equal(card.status,"pending");
  }
});

test("V10 a saved reply can be undone after restart only in its owning session and before manual edits",async()=>{
  const journal={},sessions=[{id:"owner",messages:[{text:"reply"}]}];
  const parent={id:1,libraryID:3,key:"PARENT01",isRegularItem:()=>true,isEditable:()=>true,
    getField:()=>"title",isNote:()=>false,getNotes:()=>note?[2]:[]};
  let note;
  const Zotero={Utilities:{randomString:()=>"receipt"},DB:{executeTransaction:fn=>fn()},
    Items:{get:id=>id===1?parent:note,getByLibraryAndKey:()=>note},Libraries:{get:()=>({editable:true})},
    Item:class {
      constructor(){this.id=2;this.key="NOTE0012";}
      isNote(){return true;}isEditable(){return true;}isAnnotation(){return false;}
      getNote(){return this.html;}setNote(value){this.html=value;}
      getTags(){return [];}getCollections(){return [];}getRelations(){return {};}
      async save(){note=this;}
    }};
  function boot(){
    const S={noteHTML:async()=>"<p>reply</p>",store:{allSessions:()=>sessions,research:()=>journal,touch(){},async flush(){}},
      studyAPI:{fingerprint:async(_,text)=>require("node:crypto").createHash("sha256").update(text).digest("hex")}};
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/changes.js","utf8"))(S,Zotero);
    return S;
  }
  const ctx={win:{},parent,item:{parentID:1}};
  const first=boot(),m=sessions[0].messages[0];
  const card=await first.prepareReplyNote(ctx,m);
  m.changes=[card];
  const apply=()=>first.decideChange(ctx,card,"apply",()=>{});
  await Promise.all([apply(),apply()]);
  assert.equal(card.status,"applied");
  assert.ok(!JSON.stringify(journal).includes("reply"));
  sessions[0]=structuredClone(sessions[0]);
  sessions.push({...structuredClone(sessions[0]),id:"fork"});
  const second=boot(),restored=sessions[0].messages[0].changes[0];
  assert.ok(second.changeAvailable(restored));
  assert.ok(!second.changeAvailable(sessions[1].messages[0].changes[0]));
  assert.ok(!second.changeAvailable(structuredClone(restored)));
  const undo=()=>second.decideChange(ctx,restored,"undo",()=>{});
  note.setNote("manual");await undo();
  assert.match(restored.error,/手动编辑/);
  assert.ok(!note.deleted);
  note.setNote("<p>reply</p>");await undo();
  assert.ok(note.deleted);
  assert.deepEqual(journal,{});
});
