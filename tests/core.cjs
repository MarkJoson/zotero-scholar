// Isolated host fixtures enter at the same public module as the packaged app.
const fs=require("node:fs"),path=require("node:path"),ts=require("typescript");
const root=fs.realpathSync(path.resolve(__dirname,"../plugin/core"));
const modules=new Map();
function load(base,name){
  const file=fs.realpathSync(path.resolve(base,name+".ts"));
  if(!file.startsWith(root+path.sep))throw Error("Import outside core: "+file);
  if(modules.has(file))return modules.get(file);
  const code=ts.transpileModule(fs.readFileSync(file,"utf8"),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
  }).outputText;
  const exports={};
  modules.set(file,exports);
  new Function("exports","require",code)(exports,id=>load(path.dirname(file),id));
  return exports;
}
module.exports=load(root,"./index");
