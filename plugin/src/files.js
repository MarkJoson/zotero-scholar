(function(S) {
  "use strict";
  const path={type:"string",description:"Relative Zotero path. Use papers/ for all papers, notes/ for saved notes."};
  const offset={type:"integer",minimum:1,description:"1-based line or result to start at."};
  const limit={type:"integer",minimum:1};
  const tool=(name,description,required=[],extra={})=>({name,description,inputSchema:{
    type:"object",properties:{path,offset,limit,...extra},required,additionalProperties:false}});
  const tools=[
    tool("ls","List a Zotero directory, including paths to PDF text, metadata, annotations and notes."),
    tool("grep","Find literal text, case insensitive. On papers/ use the Zotero full-text index. For notes search notes/. On one paper search its files.",["pattern"],{pattern:{type:"string",minLength:1}}),
    tool("read","Read any listed file directly by path. If nextOffset is set continue there. Line numbers are not page numbers.",["path"])
  ];
  const join=(dir,name)=>dir ? dir+"/"+name : name;
  const check=(ok)=>{if(!ok)throw new Error("请检查工具名、路径和参数。");};
  // Keep every returned line addressable, including single-line PDF extractions.
  function lines(text){
    const chunks=[];
    for(const line of text.split(/\r\n?|\n/)){
      if(line.length<=1600)chunks.push(line);
      else chunks.push(...line.match(/.{1,1600}/gsu));
    }
    return chunks;
  }
  async function content(node) {
    if(!node.pages)return {all:lines(await node.text())};
    const all=[],pageOf=[];
    for(const [page,text] of (await node.pages()).entries()){
      for(const line of lines(text)){
        all.push(line);
        pageOf.push(page);
      }
    }
    return {all,pageOf};
  }
  S.fileTools=(open,indexSearch)=>{
    async function invoke(name,args={},signal){
      const schema=tools.find(t=>t.name===name)?.inputSchema;
      check(schema && args && typeof args==="object" && !Array.isArray(args) &&
        Object.keys(args).every(k=>Object.hasOwn(schema.properties,k)));
      const {offset=1,limit=Number.MAX_SAFE_INTEGER,pattern}=args;
      check(Number.isSafeInteger(offset) && offset>=1 && Number.isSafeInteger(limit) && limit>=1);
      let path=args.path ?? (name==="grep"?"papers":"");
      check(typeof path==="string" && path.length<512 && (path==="" || path==="." ||
        /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)*\/?$/.test(path)));
      path=path==="."?"":path.replace(/\/$/,"");
      const guard=()=>{if(signal?.aborted)throw new Error("已停止");};
      guard();
      const node=await open(path,signal);
      guard();
      if(name==="ls"){
        check(node.type==="dir");
        const children=await node.list();
        guard();
        const rows=children.slice(offset-1,offset-1+Math.min(50,limit)).map(f=>({
          ...f,path:join(path,f.name)+(f.type==="dir"?"/":"")
        }));
        return {path,rows,total:children.length,nextOffset:offset+rows.length<=children.length?offset+rows.length:null};
      }
      if(name==="read"){
        check(path && node.type==="file");
        const {all,pageOf}=await content(node);
        guard();
        let end=offset-1,size=0;
        while(end<all.length && end-offset+1<limit && size+all[end].length<20000){
          size+=all[end++].length+1;
        }
        const text=all.slice(offset-1,end).map((line,i)=>{
          const idx=offset-1+i;
          if(pageOf && (i===0 || pageOf[idx]!==pageOf[idx-1]))
            return node.cite(pageOf[idx])+" "+line;
          return line;
        }).join("\n");
        return {path,start:offset,end,total:all.length,text,
          nextOffset:end<all.length?end+1:null};
      }
      check(typeof pattern==="string" && pattern.trim() && pattern.length<=500);
      const needle=pattern.toLowerCase(), rows=[], missing=[];
      const max=Math.min(limit,30);
      let found=0,more=false,scanned=0;
      const search=async (file,entry)=>{
        guard();
        if(more)return;
        if(entry.type==="dir"){
          for(const f of await entry.list()){
            if(more)break;
            const sub=join(file,f.name);
            await search(sub,await open(sub,signal));
          }
          return;
        }
        let body;
        try{body=await content(entry);}catch{guard();missing.push(file);return;}
        guard();
        scanned++;
        const {all,pageOf}=body;
        for(let i=0;i<all.length;i++){
          const pos=all[i].toLowerCase().indexOf(needle);
          if(pos<0 || ++found<offset)continue;
          if(rows.length>=max){more=true;return;}
          rows.push({path:file,line:i+1,cite:pageOf && entry.cite(pageOf[i]),text:all[i].slice(Math.max(0,pos-110),pos+needle.length+130)});
        }
      };
      const indexed=indexSearch && ["","papers","collection"].includes(path);
      if(indexed){
        for(const file of await indexSearch(path,pattern)){
          guard();
          if(more)break;
          await search(file,await open(file,signal));
        }
      } else await search(path,node);
      guard();
      return {path,rows,scanned,missing:missing.slice(0,20),unavailable:missing.length,
        coverage:indexed?"Zotero 全文索引候选，未索引 PDF 可能遗漏":"按目录或文件查找",
        nextOffset:more?offset+rows.length:null};
    }
    return {tools,invoke};
  };
})(Scholar);
