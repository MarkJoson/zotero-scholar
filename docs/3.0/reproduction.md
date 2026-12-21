# 2.1 基线复验材料

[审计结论](audit.md) · [预期修复结果](acceptance.md)

这些样例是 2026-12-21 的审计证据。使用 Git 快照中的合成数据与测试替身，只在内存中模拟写入。九项探针记录旧行为，不能作为新版必须保留的期望。正式回归应按验收表写断言。

## 复验方法

在含四个提交的仓库根目录执行。脚本将四个版本的插件和 2.1 测试导出到新的临时目录。依赖图读取这些快照，需要本机已有 `espree` 和 `acorn-walk`。其他两项只需 Node.js 18，脚本读取受信任的仓库测试源码，不使用个人配置或联网。

```sh
work=$(mktemp -d)
for ref in 19688af 3ccf769 c48f7d2 425bef6; do
    mkdir -p "$work/$ref"
    git archive "$ref" plugin | tar -xf - -C "$work/$ref"
done
git archive 425bef6 tests | tar -xf - -C "$work/425bef6"
python3 - "$work" <<'PY'
import re, sys
from pathlib import Path
doc = Path("docs/3.0/reproduction.md").read_text()
for name, code in re.findall(r"^### (\w+\.cjs)\n\n```js\n(.*?)\n```", doc, re.M | re.S):
    (Path(sys.argv[1]) / name).write_text(code)
PY
node "$work/graph.cjs"
(cd "$work/425bef6" && node ../probes.cjs && node ../storebench.cjs)
```

| 输出顺序 | 对应问题 | 2.1 观察值 |
|---|---|---|
| 批次席位、跨入口继续 | I06、I07 | 5 → 5 → 10。任务已完成，队列仍已暂停，旁注调用 0 |
| 未跳过的对照、采用后复用、跳过后修订 | I04、I05 | 对照有 2 版；采用 PDF0011 后复用 PDF0010，版本数 0；跳过后只剩 1 版且未请求修复 |
| 订阅比较、费用 | I01、I09 | 更新只有 PARENT02，正文有 PARENT01 和 PARENT02。两轮用量只显示第一轮 100 |
| 选段、分类、忘记 | I08、I02、I03 | 选第二段却收到第一段。选择 EARLIER1 却创建于 FOLDER01。遗忘后的第三个请求仍命中测试词 |

计时样例在已热身的内存替身上每组运行七次取中位，时间随机器变化。依赖统计的读取含义和盲区见[现状审计](audit.md)。历史测试命令见[构建与安装](../../README.md#build)。

<details>
<summary>展开只读依赖扫描</summary>

### graph.cjs

```js
const fs = require("node:fs"), path = require("node:path");
const espree = require("espree");
const walk = require("acorn-walk");
const name = node => node?.type === "ChainExpression" ? name(node.expression)
  : node?.type === "Identifier" ? node.name
  : node?.type === "MemberExpression" && !node.computed
    ? name(node.object) + "." + node.property.name : "";

for (const ref of ["19688af", "3ccf769", "c48f7d2", "425bef6"]) {
  const dir = path.join(__dirname, ref, "plugin/src");
  const files = fs.readdirSync(dir).filter(f => f.endsWith(".js"));
  const defs = new Map(), reads = [];
  let lines = 0;
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    lines += text.trimEnd().split("\n").length;
    const ast = espree.parse(text, {ecmaVersion: 2022});
    walk.fullAncestor(ast, (n, _, parents) => {
      if (n.type === "CallExpression" && name(n.callee) === "Object.assign"
          && n.arguments[0]?.name === "S") {
        for (const p of n.arguments[1].properties || []) {
          if (p.key?.name) defs.set("S." + p.key.name, file);
        }
      }
      if (n.type !== "MemberExpression") return;
      const key = name(n).replace(/^Scholar\./, "S.");
      if (!/^S\.\w+$/.test(key) || key === "S.toolLabels") return;
      const parent = parents.at(-2);
      if (parent.type === "AssignmentExpression" && parent.left === n) defs.set(key, file);
      else reads.push([file, key]);
    });
  }
  const edges = new Map(files.map(f => [f, new Set()]));
  for (const [from, key] of reads) {
    const to = defs.get(key);
    if (to && to !== from) edges.get(from).add(to);
  }
  let total = 0, pairs = 0;
  const reach = new Map();
  for (const [a, targets] of edges) {
    total += targets.size;
    for (const b of targets) if (edges.get(b).has(a)) pairs++;
    const seen = new Set([a]);
    for (const item of seen) for (const b of edges.get(item)) seen.add(b);
    reach.set(a, seen);
  }
  const size = a => [...reach.get(a)].filter(b => reach.get(b).has(a)).length;
  console.log(ref, files.length, lines, total, pairs / 2, Math.max(...files.map(size)));
}
```

</details>

<details>
<summary>展开九项行为复现与草稿保存基准</summary>

### probes.cjs

```js
// From the Scholar repository root, run with Node 18. In-memory doubles only.
const fs = require("node:fs");
const sample = (file, fn = "fixture") => new Function("require", fs.readFileSync("tests/" + file + ".test.cjs", "utf8").split(/^test\(/m)[0] + "\nreturn " + fn + "();")(require);
(async () => {
  {
    const {
      b,
      ctx,
      origin,
      jobs
    } = sample("batches");
    const g = await b.submit(ctx, origin, await b.estimate(ctx));
    const n = () => g.rows.filter(r => r.state === "running").length;
    const activity = [n()];
    for (let i = 0; i < 5; i++) b.control(ctx, g, g.rows[i], "pause");
    activity.push(n());
    for (let i = 0; i < 5; i++) b.control(ctx, g, g.rows[i], "resume");
    console.log('batch rows running', ...activity, n());
  }
  {
    const {
      S,
      b,
      ctx,
      origin,
      jobs,
      selection,
      margins
    } = sample("batches");
    const g = await b.submit(ctx, origin, await b.estimate(ctx, selection.slice(0, 1)), {
      margin: true
    });
    const job = jobs[0];
    b.control(ctx, g, g.rows[0], "pause");
    S.tasks.control(job, "resume");
    job.finish();
    await new Promise(r => setImmediate(r));
    console.log('resume outside queue', job.message.study.status, b.snapshot(ctx)[0].rows[0].status, 'downstream calls', margins.length);
  }
  for (const skip of [false, true]) {
    const {
      S,
      ctx,
      opts,
      state,
      calls
    } = sample("revisions");
    state.disconnect = false;
    const job = S.startStudy(ctx, "full", opts);
    if (skip) S.plans.edit(job.thread, job.message, 1, {
      id: "repair",
      action: "skip"
    });
    await job.done;
    const before = calls.length;
    state.edit = true;
    const again = S.recompile({
      ...ctx,
      session: job.thread
    }, job.message.study, "改第 4 页");
    await again.done;
    const info = again.message.study;
    console.log({
      skip,
      requested: info.repairDecision,
      followUp: calls.slice(before),
      revisions: info.revisions?.length,
      status: info.status
    });
    if (!skip) {
      await S.revisions.publish(ctx, job.thread, job.message, S.revisions.latest(info));
      const fresh = S.startStudy(ctx, "full", {
        ...opts
      });
      await fresh.done;
      const result = fresh.message.study;
      console.log('known attachments', info.revisions.map(r => r.result), 'current', info.result, 'reused', result.result, 'edition', result.edition, 'version count', S.revisions.list(result).length, result.caption);
    }
  }
  {
    const {
      run,
      S,
      ctx,
      logs,
      a,
      b,
      p,
      q
    } = sample("evidence", "setup");
    const base = await run({
      items: [{
        key: a.key
      }]
    });
    const inFolder = [];
    const collection = {
      key: "FOLDER02",
      name: "B only",
      libraryID: 1
    };
    S.selectedCollection = () => collection;
    S.arxivID = () => null;
    S.store.flush = async () => {};
    new Function("Scholar", "Zotero", fs.readFileSync("plugin/src/watch.js", "utf8"))(S, {
      Search: class {
        addCondition() {}
        search() {
          return inFolder;
        }
      },
      Collections: {
        getByLibraryAndKey: () => collection
      },
      Items: {
        getAsync: x => x,
        get: ids => [p, q].filter(x => ids.includes(x.key))
      },
      Utilities: {
        randomString: () => Math.random().toString(36)
      }
    });
    const rule = await S.watch.create(ctx, {
      snapshot: base.id,
      scope: "collection",
      actionMode: "compare"
    });
    p.pages = ["Changed text outside watch collection."];
    p.attachmentModificationTime++;
    inFolder.push(b);
    const update = await S.watch.check(ctx, rule.id);
    console.log('changed in folder', update.changes.map(c => c.key), 'new excerpts', logs.at(-1).papers.map(p => p.key));
  }
  {
    const {
      S,
      ctx,
      opts,
      state
    } = sample("revisions");
    new Function("Scholar", fs.readFileSync('plugin/src/usage.js', 'utf8'))(S);
    state.disconnect = false;
    const j = S.startStudy(ctx, "full", opts);
    const cost = () => S.usage.record(j.thread, "full", {
      total_tokens: 50
    }, S.usage.attribution(j.message.study, false, "translate"));
    cost();
    S.tasks.control(j, "pause");
    S.tasks.control(j, "resume");
    cost();
    await j.done;
    console.log("runs", S.plans.get(j.thread, j.message).runs.map(r => [r.number, r.status]), 'reported usage by round', j.message.study.costs.map(r => [r.round, r.usage.full.total]));
  }
  {
    const {
      ctx,
      owner,
      S,
      set,
      generated
    } = sample('focus');
    set(["First paragraph in page one.", "Second paragraph, selected in page one."]);
    await S.focus.invoke(ctx, owner, {
      action: "brief"
    }, {
      source: {
        text: "Second paragraph, selected in page one.",
        pageIndex: 0
      }
    });
    console.log('second paragraph selected, model received', generated[0].text);
  }
  {
    const {
      S,
      ctx,
      collection
    } = sample('watch', 'setup');
    const initial = {
      ...collection,
      key: "EARLIER1"
    };
    const rule = await S.watch.invoke(ctx, {}, {
      action: 'create',
      question: 'tracking',
      scope: 'collection'
    }, {
      collection: initial
    });
    console.log('selected at submission', initial.key, 'created under', rule.collectionKey);
  }
  {
    const file = "tests/reader-delegation.test.cjs";
    const {
      S,
      ctx,
      session,
      alerts,
      errors
    } = new Function('require', '__dirname', fs.readFileSync(file, 'utf8').split("async function runScenario")[0] + "\nreturn createHarness(false)")(require, require("node:path").resolve("tests"));
    ctx.parent = {
      key: "P",
      libraryID: 1
    };
    const data = {};
    S.lab = {
      data: () => data,
      register() {},
      mount() {}
    };
    for (const f of ['guidance', 'memory']) new Function('Scholar', 'Zotero', fs.readFileSync('plugin/src/' + f + '.js', 'utf8'))(S, {
      Utilities: {
        randomString: () => "id1"
      }
    });
    const record = S.memory.save(ctx, session, {
      scope: 'global',
      kind: 'preference',
      text: 'PREVIOUS_TERM_X17'
    });
    const logs = [];
    S.agentRuntime.run = opts => S.guidance.generate(opts, async req => {
      logs.push(JSON.stringify(req.messages));
      if (logs.length === 1) S.guidance.enqueue(session, S.guidance.choices(session)[0].id, '再补充一段');
      return logs.length === 2 ? 'echo PREVIOUS_TERM_X17' : 'ok';
    });
    const view = S.connect(ctx, null);
    await view.act('send', '第一轮');
    S.memory.mutate(ctx, record, 'forget');
    await view.act('send', '下一轮');
    console.log('term in first, guided, after forget', logs.map(x => x.includes('PREVIOUS_TERM_X17')), alerts, errors, session.messages.map(x => x.text));
  }
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
```

### storebench.cjs

```js
const fs = require('fs'),
  {
    performance
  } = require("perf_hooks");
(async () => {
  for (const n of [10, 100, 500]) {
    const S = {},
      io = {
        exists: () => false,
        readUTF8: () => '',
        writeUTF8: (p, text) => {
          io.text = text;
        }
      };
    new Function("Scholar", "IOUtils", fs.readFileSync("plugin/src/store.js", "utf8"))(S, io);
    await S.store.init("mock");
    let current;
    for (let i = 0; i < n; i++) {
      current = S.store.createLive("library:" + i, "chat", "default");
      current.messages = Array.from({
        length: 40
      }, (_, j) => ({
        role: j % 2 ? "assistant" : "user",
        text: '文'.repeat(500)
      }));
    }
    await S.store.flush();
    const times = [];
    for (let i = 0; i < 7; i++) {
      current.draft = String(i);
      S.store.touch();
      const t = performance.now();
      await S.store.flush();
      times.push(performance.now() - t);
    }
    console.log(n, 'sessions', Buffer.byteLength(io.text), 'bytes', times.sort((a, b) => a - b)[3].toFixed(1), 'ms median');
  }
})();
```

</details>
