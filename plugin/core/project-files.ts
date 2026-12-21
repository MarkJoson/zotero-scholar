// File naming, cache identity and checkpoint durability do not depend on a
// conversation, a Zotero item or the translation provider's transport.
interface Files {
  join(...parts:string[]):string
  read(file:string):Promise<string>
  write(file:string,contents:string):Promise<void>
  copy(from:string,to:string):Promise<void>
  exists(file:string):Promise<boolean>
  remove(file:string):Promise<void>
}
interface CacheScope {
  source:string
  main?:string
  url:string
  model:string
  instruction?:string
  fresh?:boolean
}
export function projectFiles(io:Files){
  function file(dir:string,id:string,extension="json"){
    if(!/^[a-zA-Z0-9]{18}$/.test(id))throw Error("译稿版本编号无效")
    return io.join(dir,"edition-"+id+"."+extension)
  }
  const pdf=(dir:string,id:string)=>file(dir,id,"pdf")
  const readJSON=async(path:string)=>JSON.parse(await io.read(path))
  const writeJSON=(path:string,value:unknown)=>io.write(path,JSON.stringify(value))
  async function read(dir:string,id:string,missing="这版译稿的缓存已清理。"){
    const path=file(dir,id)
    if(!await io.exists(path))throw Error(missing)
    return readJSON(path)
  }
  // Only the JSON file makes this checkpoint visible. A partial copy must
  // never replace a different edition or the last readable checkpoint.
  async function save(dir:string,id:string,data:unknown,ready:boolean){
    const path=file(dir,id)
    if(ready)await io.copy(io.join(dir,"chinese.pdf"),pdf(dir,id))
    await writeJSON(path,data)
  }
  function cache(dir:string,scope:CacheScope,digest:(data:string)=>Promise<string>){
    const {source,main,url,model,instruction,fresh}=scope
    const input=main?[source,main]:source
    const location=(key:string)=>io.join(dir,key+".json")
    return {
      key:(rows:unknown,version:string)=>digest(JSON.stringify([
        version,input,url,model,rows,...(instruction?[instruction]:[])
      ])),
      async read(key:string){
        if(fresh)return null
        try{return await readJSON(location(key))}catch{return null}
      },
      drop:(key:string)=>io.remove(location(key)),
      write:(key:string,result:unknown)=>writeJSON(location(key),result)
    }
  }
  return {file,pdf,read,readJSON,save,cache}
}
