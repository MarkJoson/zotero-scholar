const {createHash,webcrypto}=require("node:crypto");
function mockOperations(S,ctx,receipts=new Map()){
  Object.assign(ctx.win,{crypto:webcrypto,TextEncoder});
  S.studyAPI ||= {fingerprint:async(_,text)=>createHash("sha256").update(text).digest("hex")};
  Object.assign(S.store,{
    operation:id=>receipts.get(id),
    async acceptOperation(id,value,apply,rollback){
      try{
        apply?.();
        await S.store.flush?.();
        receipts.set(id,structuredClone(value));
      }catch(e){rollback?.();throw e;}
    }
  });
  return receipts;
}
module.exports=mockOperations;
