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
