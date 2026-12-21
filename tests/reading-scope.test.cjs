const {captureReadingScope}=require("./core.cjs");
const assert=require("node:assert/strict"),test=require("node:test");

test("Reading scope takes immutable values from host objects, ignoring a different library's collection",()=>{
  const selected=[{key:"PARENT01",title:"paper",attachmentKey:"PDF00001"}];
  const source={attachmentID:5,attachmentKey:"PDF00001",text:"chosen",pageIndex:1};
  const collection={id:7,key:"FOLDER01",name:"first",libraryID:1,getChildItems(){throw Error("not needed");}};
  const input={libraryID:1,parentKey:"PARENT01",attachmentKey:"PDF00001",selected,source,collection};
  const scope=captureReadingScope(input);
  collection.key="FOLDER02";
  selected[0].title="other";
  selected.pop();
  source.text="different";
  assert.equal(scope.collection.key,"FOLDER01");
  assert.equal(scope.collection.getChildItems,undefined);
  assert.equal(scope.selected[0].title,"paper");
  assert.equal(scope.source.text,"chosen");
  assert.ok([scope,scope.collection,scope.selected,scope.selected[0],scope.source].every(Object.isFrozen));
  assert.equal(captureReadingScope({...input,libraryID:2}).collection,null);
  collection.deleted=true;
  assert.equal(captureReadingScope(input).collection,null);
  assert.throws(()=>captureReadingScope({...input,source:{...source,pageIndex:-1}}));
});
