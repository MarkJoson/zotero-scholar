// Run the same TypeScript sources in the in-memory host fixtures.
const fs = require("node:fs"), path = require("node:path"), ts = require("typescript");
const root = path.resolve(__dirname, "../plugin/core");
const modules = new Map();
function load(name) {
  const file = path.resolve(root, name + ".ts");
  if (path.dirname(file) !== root) throw Error("Unexpected core import");
  if (modules.has(file)) return modules.get(file);
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {};
  modules.set(file,exports);
  new Function("exports","require",code)(exports,load);
  return exports;
}
module.exports = Object.assign({}, ...fs.readdirSync(root).filter(f=>f.endsWith(".ts")).map(f=>load(f.slice(0,-3))));
