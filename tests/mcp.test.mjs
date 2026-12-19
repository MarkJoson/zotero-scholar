import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

const Scholar = {};
vm.runInNewContext(fs.readFileSync('plugin/src/mcp.js', 'utf8'), {
  Scholar, console, setTimeout, clearTimeout, AbortController,
  URL, TextEncoder, TextDecoder, structuredClone
});

const tools = [
  { name: 'echo', description: 'e', inputSchema: { type: 'object' } },
  { name: 'slow', description: 's', inputSchema: { type: 'object' } }
];

const invoke = async (name, args, signal) => {
  if (name === 'echo') return { echo: args };
  if (name === 'slow') return new Promise((res, rej) => {
    const t = setTimeout(() => res({ data: 'late' }), 200);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      rej(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    });
  });
  throw new Error('unknown');
};

const req = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });

test('two sessions and cross-scope denial', async () => {
  const r = Scholar.toolRouter(tools);
  const a = new AbortController(), b = new AbortController();
  const u1 = r.bind('ses_1', invoke, a.signal), u2 = r.bind('ses_2', invoke, b.signal);
  assert.equal(typeof u1, 'function');
  assert.ok((await r.reply(req(1, 'initialize', {}))).result);
  const list = await r.reply(req(2, 'tools/list'));
  assert.deepEqual(list.result.tools.map(t => t.name).sort(), ['echo', 'slow']);

  const c1 = await r.reply(req(3, 'tools/call', {
    name: 'echo', arguments: { x: 1 }, _meta: { 'ai.opencode/sessionID': 'ses_1' }
  }));
  assert.deepEqual(JSON.parse(c1.result.content[0].text), { echo: { x: 1 } });

  const c2 = await r.reply(req(4, 'tools/call', {
    name: 'echo', arguments: { y: 2 }, _meta: { 'ai.opencode/sessionID': 'ses_2' }
  }));
  assert.deepEqual(JSON.parse(c2.result.content[0].text), { echo: { y: 2 } });

  const denied = await r.reply(req(5, 'tools/call', {
    name: 'echo', arguments: {}, _meta: { 'ai.opencode/sessionID': 'ses_9' }
  }));
  assert.ok(denied.error);

  u1(); u2(); r.stop();
});

test('abort slow read yields no late data', async () => {
  const r = Scholar.toolRouter(tools);
  const ac = new AbortController();
  r.bind('ses_1', invoke, ac.signal);

  const p = r.reply(req(1, 'tools/call', {
    name: 'slow', arguments: {}, _meta: { 'ai.opencode/sessionID': 'ses_1' }
  }));
  setTimeout(() => ac.abort(), 20);

  const out = await p;
  assert.ok(out.error);
  assert.equal(JSON.stringify(out).includes('late'), false);
  r.stop();
});


test('old session replies cannot enter the next turn',async()=>{
  const router=Scholar.toolRouter(tools);
  const signal=new AbortController().signal;
  const msg=req(8,'tools/call',{name:'echo',arguments:{},_meta:{'ai.opencode/sessionID':'ses_active'}});
  let finish;
  const release=router.bind('ses_active',()=>new Promise(r=>{finish=r}),signal);
  const old=router.reply(msg);
  assert.throws(()=>router.bind('ses_active',invoke,signal));
  release();
  router.bind('ses_active',async()=>({fresh:true}),signal);
  finish({stale:true});
  assert.ok((await old).error);
  assert.ok((await router.reply(msg)).result.content[0].text.includes('fresh'));
  const malicious=req(9,'tools/call',{name:'echo',arguments:{sessionID:'ses_active'}});
  assert.ok((await router.reply(malicious)).error);
  router.stop();
  assert.ok((await router.reply(msg)).error);
});
