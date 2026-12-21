const test=require('node:test');
const assert=require('node:assert/strict');
const {planGraph}=require('./core.cjs');
const applyPlanEdit=planGraph.edit;

const mk = (id, state = 'pending', extra = {}) => ({
  id, title: id, state, parentId: null, dependsOn: [],
  instruction: '', executor: 'user', reason: '', ...extra,
});
const byId = (ps) => Object.fromEntries(ps.map((p) => [p.id, p]));
const tryApply = (ps, op) => {
  try { return { out: applyPlanEdit(ps, op) }; }
  catch (err) { return { err }; }
};

test('returns fresh copy and never mutates input', () => {
  const phases = [mk('a'), mk('b', 'pending', { parentId: 'a' })];
  const snap = structuredClone(phases);
  const out = applyPlanEdit(phases, { action: 'skip', id: 'a', reason: 'x' });
  assert.notEqual(out, phases);
  assert.notEqual(out[0], phases[0]);
  assert.deepEqual(phases, snap);
  assert.equal(out[0].state, 'skipped');
});

test('add initializes pending and respects after/parent', () => {
  const phases = [mk('a'), mk('b')];
  const out = applyPlanEdit(phases, {
    action: 'add', id: 'c', title: 'C', after: 'a',
  });
  assert.equal(out.length, 3);
  assert.equal(out.findIndex((p) => p.id === 'c'), 1);
  assert.equal(byId(out).c.state, 'pending');
  assert.throws(() => applyPlanEdit(phases, { action: 'add', id: 'a' }));
  assert.throws(() => applyPlanEdit(phases, { action: 'add', id: 'z', parentId: 'ghost' }));
});

test('start/wait/complete/skip transitions', () => {
  const cases = [
    ['start', 'pending', 'running'],
    ['wait', 'running', 'waiting'],
    ['complete', 'running', 'done'],
    ['skip', 'pending', 'skipped'],
  ];
  for (const [action, from, to] of cases) {
    const out = applyPlanEdit([mk('a', from)], { action, id: 'a', reason: 'r' });
    assert.equal(out[0].state, to, action);
  }
});

test('update patches metadata, preserves state', () => {
  const out = applyPlanEdit([mk('a', 'running')], {
    action: 'update', id: 'a', title: 'T', instruction: 'I', executor: 'agent',
  });
  assert.equal(out[0].title, 'T');
  assert.equal(out[0].instruction, 'I');
  assert.equal(out[0].executor, 'agent');
  assert.equal(out[0].state, 'running');
});

test('nested reopen cascades through descendants only', () => {
  const phases = [
    mk('root', 'done'),
    mk('child', 'done', { parentId: 'root' }),
    mk('grand', 'skipped', { parentId: 'child' }),
    mk('sibling', 'done'),
  ];
  const out = byId(applyPlanEdit(phases, { action: 'reopen', id: 'root' }));
  assert.equal(out.root.state, 'pending');
  assert.equal(out.child.state, 'invalid');
  assert.equal(out.grand.state, 'invalid');
  assert.equal(out.sibling.state, 'done');
});

test('dependency cycles and self-dependencies rejected', () => {
  const phases = [mk('a'), mk('b', 'pending', { dependsOn: ['a'] })];
  assert.throws(() => applyPlanEdit(phases, {
    action: 'update', id: 'a', dependsOn: ['b'],
  }));
  assert.throws(() => applyPlanEdit(phases, {
    action: 'update', id: 'a', dependsOn: ['a'],
  }));
});

test('move under own descendant is rejected', () => {
  const phases = [mk('a'), mk('b', 'pending', { parentId: 'a' }), mk('c', 'pending', { parentId: 'b' })];
  assert.throws(() => applyPlanEdit(phases, { action: 'move', id: 'a', parentId: 'c' }));
});

test('valid move reparents without touching siblings', () => {
  const phases = [mk('a'), mk('b'), mk('c', 'pending', { parentId: 'a' })];
  const out = byId(applyPlanEdit(phases, { action: 'move', id: 'c', parentId: 'b' }));
  assert.equal(out.c.parentId, 'b');
  assert.deepEqual(out.a, phases[0]);
  assert.deepEqual(out.b, phases[1]);
});

test('remove prunes stale dependency ids from dependents', () => {
  const phases = [
    mk('a', 'done'),
    mk('b', 'done', { dependsOn: ['a'] }),
    mk('c', 'pending', { dependsOn: ['b'] }),
  ];
  const out = byId(applyPlanEdit(phases, { action: 'remove', id: 'a' }));
  assert.equal(out.a, undefined);
  assert.deepEqual(out.b.dependsOn, []);
  assert.deepEqual(out.c.dependsOn, ['b']);
  assert.equal(out.c.state, 'pending');
});

test('remove leaves no dangling parentId or dependsOn', () => {
  const phases = [
    mk('a'),
    mk('child', 'pending', { parentId: 'a' }),
    mk('dep', 'pending', { dependsOn: ['a', 'child'] }),
  ];
  const out = applyPlanEdit(phases, { action: 'remove', id: 'a' });
  for (const p of out) {
    assert.ok(p.parentId === null || out.some((q) => q.id === p.parentId));
    for (const d of p.dependsOn || []) {
      assert.ok(out.some((q) => q.id === d));
    }
  }
});

test('removing a branch leaves sibling branch intact', () => {
  const phases = [
    mk('r1'), mk('r2'),
    mk('c1', 'pending', { parentId: 'r1' }), mk('c2', 'pending', { parentId: 'r2' }),
  ];
  const out = applyPlanEdit(phases, { action: 'remove', id: 'r1' });
  const map = byId(out);
  assert.equal(map.r1, undefined);
  assert.deepEqual(map.r2, phases[1]);
  assert.deepEqual(map.c2, phases[3]);
  for (const p of out) {
    assert.ok(p.parentId === null || map[p.parentId]);
  }
});

test('edits are isolated to one branch', () => {
  const phases = [
    mk('r1'), mk('r2'),
    mk('c1', 'pending', { parentId: 'r1' }),
    mk('c2', 'pending', { parentId: 'r2' }),
    mk('g2', 'pending', { parentId: 'c2', state: 'done' }),
  ];
  const out = byId(applyPlanEdit(phases, { action: 'complete', id: 'c1' }));
  assert.equal(out.c1.state, 'done');
  const pre = byId(phases);
  for (const id of ['r2', 'c2', 'g2']) {
    assert.deepEqual(out[id], pre[id]);
  }
});

test('start never succeeds while a stale dependency remains', () => {
  const phases = [mk('a', 'pending', { dependsOn: ['ghost'] })];
  const res = tryApply(phases, { action: 'start', id: 'a' });
  if (res.err) return;
  const a = byId(res.out).a;
  assert.ok(a.state !== 'running' || !(a.dependsOn || []).includes('ghost'));
});

test('operations on unknown ids are rejected', () => {
  assert.throws(() => applyPlanEdit([mk('a')], { action: 'complete', id: 'nope' }));
  assert.throws(() => applyPlanEdit([mk('a')], {
    action: 'move', id: 'a', parentId: 'ghost',
  }));
});

test('reopening invalidates downstream work, including dependents of the parent, not siblings',()=>{
  const out=applyPlanEdit([mk('check','done'),mk('A','done',{parentId:'check'}),
    mk('B','done',{parentId:'check'}),mk('publish','done',{dependsOn:['check']})],
    {action:'reopen',id:'A'});
  assert.deepEqual(out.map(p=>p.state),['invalid','pending','done','invalid']);
  assert.deepEqual(planGraph.schedule(out).ready,['A']);
  assert.throws(()=>applyPlanEdit(out,{action:'start',id:'publish'}));
  assert.throws(()=>applyPlanEdit(out,{action:'update',id:'A',dependsOn:['publish']}),/循环/);
});

test('validation combines hierarchy and dependency edges, including duplicate references',()=>{
  const phases=[
    mk('group','pending',{dependsOn:['child','child']}),
    mk('child','done',{parentId:'group'}),
    mk('current','running'),mk('waiting','waiting'),mk('dropped','skipped'),
    mk('consumer','pending',{dependsOn:['current']}),
  ];
  assert.deepEqual(planGraph.schedule(phases),{
    ready:['group'],active:['current'],blocked:['waiting','consumer'],done:1,skipped:1,total:6
  });
  assert.throws(()=>planGraph.validate([...phases,mk('other','pending',{parentId:'group',dependsOn:['group']})]),/循环/);
  assert.throws(()=>planGraph.validate([mk('a'),mk('a')]),/重复/);
  assert.throws(()=>planGraph.validate([{id:'a',dependsOn:'b'},{id:'b'}]),/列表/);
});

test('invalid edits and downstream running phases leave the original plan intact',()=>{
  const phases=[mk('A','done',{summary:'ok'}),mk('B','running',{dependsOn:['A']})];
  const original=structuredClone(phases);
  for(const op of [
    {action:'reopen'}, {action:'update',dependsOn:'B'}, {action:'update',instruction:{}},
    {action:'move',after:false}, {action:'skip',reason:{}}, {action:['start']},
  ])assert.throws(()=>applyPlanEdit(phases,{id:'A',...op}));
  assert.deepEqual(phases,original);
});

test('deep nested groups validate and reopen without exhausting the call stack',()=>{
  const groups=Array.from({length:12000},(_,i)=>mk(String(i),'done',{parentId:i?String(i-1):null,summary:'previous'}));
  const updated=applyPlanEdit(groups,{action:'reopen',id:'0'});
  assert.equal(updated[0].state,'pending');
  assert.equal(updated.at(-1).state,'invalid');
  assert.ok(updated.every(row=>!Object.hasOwn(row,'summary')));
  assert.deepEqual(planGraph.schedule(updated).ready,[]);
  assert.deepEqual(planGraph.schedule(planGraph.reopen(updated,"0")).ready,[groups.at(-1).id]);
  assert.ok(groups.every(p=>p.state==='done' && p.summary==='previous'));
});

test("an explicit retry never dispatches unrelated historical invalidations",()=>{
  const phases=[mk("old","invalid"),mk("selected","done"),mk("dependent","done",{dependsOn:["selected"]})];
  const next=planGraph.reopen(phases,"selected");
  assert.deepEqual(planGraph.schedule(next).ready,["selected"]);
  assert.deepEqual(planGraph.schedule(planGraph.edit(next,{action:"complete",id:"selected"})).ready,["dependent"]);
  assert.equal(next[0].state,"invalid");
});
