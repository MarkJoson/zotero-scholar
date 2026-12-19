const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const S={};
vm.runInNewContext(fs.readFileSync('plugin/src/files.js','utf8'),{Scholar:S});
const dir=children=>({type:'dir',list:async()=>children});
const file=text=>({type:'file',text:async()=>text});
const tree={
  '':dir([{name:'papers',type:'dir'}]),
  papers:dir([{name:'a',type:'dir'},{name:'z',type:'file'}]),
  'papers/a':dir([{name:'f',type:'file'}]),
  'papers/a/f':file('A\na\nB'),
  'papers/z':file('a\nb')
};
const files=S.fileTools(async path=>{
  if(!Object.hasOwn(tree,path))throw Error('unknown file');
  return tree[path];
});
test('ls, grep, read and one-based cursors',async()=>{
  assert.equal(files.tools.map(x=>x.name).sort().join(),'grep,ls,read');
  assert.equal((await files.invoke('ls')).rows[0].path,'papers/');
  const hits=await files.invoke('grep',{pattern:'a',limit:2});
  assert.equal(hits.rows.length,2);
  assert.equal(hits.nextOffset,3);
  const rest=await files.invoke('grep',{pattern:'a',offset:hits.nextOffset});
  assert.equal(rest.rows[0].path,'papers/z');
  assert.equal(rest.nextOffset,null);
  const result=await files.invoke('read',{path:'papers/a/f',offset:2,limit:2});
  assert.equal(result.text,'a\nB');
  assert.equal(result.end,3);
});
test('invalid paths and cancellation never reach the host',async()=>{
  let opened=0;
  const api=S.fileTools(async()=>{opened++;return tree[''];});
  for(const path of ['../x','/home','file:///tmp','notes/../abc','a\\b','a//b','./../','%2e%2e']){
    await assert.rejects(api.invoke('ls',{path}));
  }
  await assert.rejects(api.invoke('ls',{},AbortSignal.abort()));
  await assert.rejects(api.invoke('read',{path:'x',offset:-1}));
  await assert.rejects(api.invoke('read',{path:'x',libraryID:45}));
  assert.equal(opened,0);
});
test('very long unbroken text is recoverable without losing non-BMP characters',async()=>{
  const text='实验🧮'.repeat(28000);
  const api=S.fileTools(async()=>file(text));
  let offset=1,all='';
  while(offset){
    const data=await api.invoke('read',{path:'pdf.txt',offset});
    assert.ok(!data.nextOffset || data.nextOffset>offset);
    all+=data.text.replaceAll('\n','');
    offset=data.nextOffset;
  }
  assert.equal(all,text);
});
test('page markers only use returned pages, including continuation',async()=>{
  const api=S.fileTools(async()=>({type:'file',pages:async()=>['one','two\nthree'],cite:i=>'[P:'+i+']'}));
  const data=await api.invoke('read',{path:'pdf.txt',offset:3});
  assert.equal(data.text,'[P:1] three');
  const matches=await api.invoke('grep',{path:'pdf.txt',pattern:'Two'});
  assert.equal(matches.rows[0].cite,'[P:1]');
});
