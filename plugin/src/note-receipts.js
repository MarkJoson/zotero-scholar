// The Zotero transaction and Scholar's SQLite transaction are independent.
// Reserve a native key before creating a note. On restart look up only that
// key, never adopt an unrelated note with a similar title or identical text.
(function(S){
"use strict";
const digest=value=>S.studyAPI.fingerprint(Zotero.getMainWindow?.() || globalThis,JSON.stringify(value));
const find=(library,key)=>Zotero.Items.getByLibraryAndKey(library,key);
const next=()=>Zotero.Utilities.randomString(18);
const key=()=>Zotero.Utilities.generateObjectKey();
// A writer binds its persistent discriminator and its reconciler together.
// Each plugin instance owns its registrations, including after hot reload.
const handlers=new Map();
function register(purpose,{recover,restore}){
  handlers.set(purpose,{recover,restore});
  return async function begin(id,owner,payload){
    const entry=await S.store.intents.begin({id,kind:"note",owner:{...owner,purpose},
      inputDigest:await digest(payload),payload});
    return entry.intent;
  };
}
function finish(intent,receipt){
  return S.store.intents.finish(intent.id,receipt,{snapshot:true});
}
S.noteWrites={digest,find,next,key,register,finish};
S.recoverNotes=async()=>{
  const db=S.store.intents;
  if(!db)return;
  for(const intent of await db.pending("note")){
    const handler=handlers.get(intent.owner.purpose);
    if(!handler)continue;
    try{await handler.recover(intent);}
    catch(error){Zotero.logError?.(error);}
  }
  // Restore live handles only after interrupted writes have been reconciled.
  for(const {restore} of handlers.values())if(restore)await restore();
};
})(Scholar);
