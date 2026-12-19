// Deterministic PDF text operations. Search hits never select a destination.
(function(S){
"use strict";
const compact=text=>text.replace(/([a-z])-[ \t]*\r?\n(?=[a-z])/gi,"$1")
  .replace(/[\s\u00ad\u200b]/gu,"").normalize("NFKC");

// Reconstruct the original substring after line wrap and ligature folding.
// A partial match inside a ligature is not a selectable range.
function quoteIn(row,needle){
  if(!needle)return null;
  const start=row.norm.indexOf(needle);
  if(start<0 || start!==row.norm.lastIndexOf(needle))return null;
  const text=row.p.text;
  if(needle===row.norm)return text;
  const end=start+needle.length;
  if(!row.offsets){
    const starts=[],ends=[];
    let i=0;
    for(const m of text.matchAll(/(?<=[a-z])-[ \t]*\r?\n(?=[a-z])|\P{M}\p{M}*|\p{M}/giu)){
      if(m[0].startsWith("-") && m[0].includes("\n"))continue;
      const len=compact(m[0]).length;
      if(!len)continue;
      starts[i]=m.index;
      i+=len;
      ends[i]=m.index+m[0].length;
    }
    row.offsets={starts,ends};
  }
  const left=row.offsets.starts[start],right=row.offsets.ends[end];
  if(left===undefined || right===undefined)return null;
  const quote=text.slice(left,right);
  return compact(quote)===needle && text.indexOf(quote)===text.lastIndexOf(quote)?quote:null;
}

function page(items,offset=0,limit=12){
  if(!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(limit) || limit<1)
    throw Error("请使用从 0 开始的偏移和正整数条数。");
  const rows=items.slice(offset,offset+Math.min(limit,50));
  return {rows,total:items.length,nextOffset:offset+rows.length<items.length?offset+rows.length:null};
}
function index(paragraphs){
  const rows=paragraphs.map((p,i)=>({p,i,norm:compact(p.text)}));
  const ids=new Map(rows.map(row=>[row.p.id,row]));
  const extent={paragraphCount:rows.length,lastPageWithText:rows.reduce((n,r)=>Math.max(n,r.p.pageIndex+1),0)};
  const ref=({p,i})=>({id:p.id,index:i,page:p.pageIndex+1,precise:p.precise,type:p.type});
  function get(id){
    const row=ids.get(id);
    if(!row)throw Error("找不到段落 "+id+"，请核对附件和段落编号。");
    return row;
  }
  function read({id,page:physical,offset,limit}){
    const pool=physical==null?rows:rows.filter(r=>r.p.pageIndex+1===physical);
    const result=page(pool,id?pool.indexOf(get(id)):offset,limit);
    result.rows=result.rows.map(row=>({...ref(row),text:row.p.text,rects:row.p.rects?.slice(0,1)}));
    return {...result,...extent};
  }
  function search(query,offset,limit){
    const needle=compact(query);
    if(!needle)throw Error("请输入搜索词或提供含引文的批注键。");
    const matches=rows.filter(r=>r.norm.toLowerCase().includes(needle.toLowerCase()));
    const result=page(matches,offset,limit);
    result.rows=result.rows.map(row=>{
      const quote=quoteIn(row,needle);
      const text=row.p.text;
      const at=Math.max(0,text.toLowerCase().indexOf((quote || query).toLowerCase()));
      return {...ref(row),quote,context:text.slice(Math.max(0,at-85),at+(quote || query).length+85)};
    });
    return {...result,...extent};
  }
  function resolve(id,quote){
    const row=get(id);
    const text=quoteIn(row,compact(quote));
    if(!text)throw Error("该段中没有唯一的连续引文。请读取原句，补充上下文或更换段落。");
    return {p:row.p,text};
  }
  return {read,search,resolve};
}
S.pdfText={index,page};
})(Scholar);
