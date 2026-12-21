// The Zotero transaction and Scholar's SQLite transaction are independent.
// Reserve a native key before creating a note. On restart look up only that
// key, never adopt an unrelated note with a similar title or identical text.
(function(S){
"use strict";
const digest=value=>S.studyAPI.fingerprint(Zotero.getMainWindow?.() || globalThis,JSON.stringify(value));
const find=(library,key)=>Zotero.Items.getByLibraryAndKey(library,key);
const next=()=>Zotero.Utilities.randomString(18);
const key=()=>Zotero.Utilities.generateObjectKey();
async function begin(id,purpose,owner,payload){
  const entry=await S.store.intents.begin({id,kind:"note",owner:{...owner,purpose},
    inputDigest:await digest(payload),payload});
  return entry.intent;
}
async function finish(intent,receipt){
  return S.store.intents.finish(intent.id,receipt,{snapshot:true});
}
S.noteWrites={digest,find,next,key,begin,finish};
S.recoverNotes=async()=>{
  const db=S.store.intents;
  if(!db)return;
  const handlers={change:S.recoverNoteChange,section:S.researchNotes?.recover,copy:S.migrationNotes?.recover};
  for(const intent of await db.pending("note")){
    try{await handlers[intent.owner.purpose]?.(intent);}
    catch(error){Zotero.logError?.(error);}
  }
  await S.restoreNoteChanges?.();
};
})(Scholar);
