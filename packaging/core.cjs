// Refuse implicit production globals, cyclic imports and unbundled modules.
const ts=require("typescript"),fs=require("node:fs"),path=require("node:path");
const dir=path.resolve(__dirname,"../plugin/core");
const seen=new Set(), stack=[];
function visit(file) {
  if(stack.includes(file)) throw Error("Dependency cycle: "+[...stack,file].join(" -> "));
  if(seen.has(file))return;
  if(path.dirname(file)!==dir)throw Error("Import outside the TypeScript core: "+file);
  stack.push(file);
  const src=ts.createSourceFile(file,fs.readFileSync(file,"utf8"),ts.ScriptTarget.ES2022,true);
  function check(n){
    if(ts.isIdentifier(n)&&["Scholar","Zotero","ChromeUtils","Services","IOUtils","globalThis","require","window","document"].includes(n.text))
      throw Error("Host access belongs in an adapter: "+file+" "+n.text);
    if(n.kind===ts.SyntaxKind.ImportKeyword)throw Error("Unexpected dynamic import in "+file);
    if((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&n.moduleSpecifier){
      const name=n.moduleSpecifier.text;
      if(!name.startsWith("./"))throw Error("Unexpected import: "+name);
      visit(path.resolve(dir,name+".ts"));
    }
    ts.forEachChild(n,check);
  }
  check(src);
  stack.pop(); seen.add(file);
}
visit(path.join(dir,"index.ts"));
