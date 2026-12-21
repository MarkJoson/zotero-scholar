// Adapt classic Zotero script modules at the package boundary. Each one gets
// the same instance as an explicit parameter, never a global namespace.
const fs=require("node:fs"),path=require("node:path"),esbuild=require("esbuild");
const root=path.resolve(__dirname,"..");
async function application(workers={}){
  const built=await esbuild.build({
    absWorkingDir:root,entryPoints:["plugin/assembly.js"],
    bundle:true,write:false,platform:"browser",target:"es2022",format:"iife",
    globalName:"ScholarApplication",logLevel:"silent",plugins:[{
      name:"zotero-adapters",
      setup(build){
        build.onResolve({filter:/^scholar:workers$/},()=>({path:"workers",namespace:"builtins"}));
        build.onLoad({filter:/.*/,namespace:"builtins"},()=>({
          contents:JSON.stringify(workers),loader:"json"
        }));
        build.onLoad({filter:/[/\\]plugin[/\\]src[/\\].*\.js$/},({path:file})=>({
          contents:"export default function install(Scholar){\n"+fs.readFileSync(file,"utf8")+"\n}"
        }));
      }
    }]
  });
  return built.outputFiles[0].text;
}
module.exports=application;
if(require.main===module){
  const [workers,file]=process.argv.slice(2);
  application(JSON.parse(fs.readFileSync(workers,"utf8"))).then(code=>fs.writeFileSync(file,code));
}
