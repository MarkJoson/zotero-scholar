'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const STORE_FILE = path.join(__dirname, '..', 'plugin', 'src', 'store.js');
const STORE_SOURCE = fs.readFileSync(STORE_FILE, 'utf8');
const STORE_PATH = '/virtual/zotero-scholar/store.json';

function toPlain(value) {
  return JSON.parse(JSON.stringify(value));
}

function writeFixture(io, filePath, data) {
  io.files.set(filePath, typeof data === 'string' ? data : JSON.stringify(data));
}

// The Gecko IOUtils writeUTF8 API owns the swap when tmpPath is provided.
// Keep both old and staged bytes visible so tests can simulate power loss.
function makeMockIO() {
  const files = new Map();
  const log = [];
  const stats = { writes: 0, writeCalls: 0, activeWrites: 0, maxActiveWrites: 0 };
  const io = {
    files, log, stats,
    async exists(p) { return files.has(p); },
    async readUTF8(p) {
      if (!files.has(p)) throw new Error('NotFoundError');
      return files.get(p);
    },
    async writeUTF8(p, data, options = {}) {
      const {tmpPath, flush} = options;
      log.push({path:p, tmpPath, flush});
      stats.writeCalls++;
      stats.maxActiveWrites = Math.max(++stats.activeWrites, stats.maxActiveWrites);
      try {
        if (io._failWrites) throw new Error('mock write failure');
        if (tmpPath) files.set(tmpPath, data);
        if (io._gate) await io._gate.promise;
        if (io._failCommit) throw new Error('mock commit failure');
        files.set(p, data);
        if (tmpPath) files.delete(tmpPath);
        stats.writes++;
      } finally {
        stats.activeWrites--;
      }
    }
  };
  return io;
}

function makeScheduler() {
  let nextId = 1;
  const timers = new Map();
  const delays = [];
  return {
    delays,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, ms });
      delays.push(ms);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    pending() {
      return timers.size;
    },
    runAll() {
      const entries = Array.from(timers.values());
      timers.clear();
      for (let i = 0; i < entries.length; i++) entries[i].fn();
    }
  };
}

function createSandbox(io, options = {}) {
  const scheduler = makeScheduler();
  const sandbox = {
    Scholar: {},
    console: { log() {}, warn() {}, error() {} }
  };
  if (!options.noIO) sandbox.IOUtils = io;
  if (!options.noTimers) {
    sandbox.setTimeout = scheduler.setTimeout;
    sandbox.clearTimeout = scheduler.clearTimeout;
  }
  if (options.extraGlobals) Object.assign(sandbox, options.extraGlobals);
  vm.createContext(sandbox);
  vm.runInContext(STORE_SOURCE, sandbox, { filename: 'plugin/src/store.js' });
  return { sandbox, store: sandbox.Scholar.store, scheduler };
}

function makeGate() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
}

async function waitUntil(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

test('loads empty state and manages session creation, shape, order, and copy isolation', async () => {
  const io = makeMockIO();
  const { store, scheduler } = createSandbox(io);

  const result = await store.init(STORE_PATH);
  assert.strictEqual(result.loaded, false);
  assert.strictEqual(result.recovered, 0);
  await store.flush();
  assert.strictEqual(io.stats.writes, 0);

  assert.deepStrictEqual(toPlain(store.project('paper')), { sessions: [], active: null });
  assert.strictEqual(store.create('paper', 'invalid'), null);
  assert.strictEqual(store.create('__proto__', 'chat'), null);
  assert.deepStrictEqual(toPlain(store.project('paper')), { sessions: [], active: null });

  const first = toPlain(store.create('paper', 'chat'));
  assert.ok(typeof first.id === 'string' && first.id.length > 0);
  assert.strictEqual(first.title, '新对话');
  assert.strictEqual(first.backend, 'chat');
  assert.deepStrictEqual(first.messages, []);
  assert.strictEqual(first.archived, false);
  assert.strictEqual(first.status, 'idle');
  assert.strictEqual(first.draft, '');
  assert.strictEqual(first.effort, 'default');
  assert.strictEqual(first.remoteId, null);
  assert.deepStrictEqual(Object.keys(first).sort(), [
    'archived', 'backend', 'draft', 'effort', 'endpoint', 'id', 'messages', 'remoteId', 'remoteIds', 'status', 'title'
  ]);

  assert.strictEqual(first.endpoint, null);
  assert.deepStrictEqual(first.remoteIds, []);
  const second = toPlain(store.create('paper', 'opencode'));
  assert.notStrictEqual(second.id, first.id);
  assert.strictEqual(second.backend, 'opencode');
  assert.strictEqual(second.title, '新对话');

  let view = toPlain(store.project('paper'));
  assert.deepStrictEqual(view.sessions.map((s) => s.id), [second.id, first.id]);
  assert.strictEqual(view.active, second.id);

  const other = toPlain(store.create('other', 'chat'));
  assert.notStrictEqual(other.id, first.id);
  assert.deepStrictEqual(
    toPlain(store.project('paper')).sessions.map((s) => s.id),
    [second.id, first.id]
  );
  assert.strictEqual(toPlain(store.project('other')).active, other.id);
  assert.deepStrictEqual(toPlain(store.project('missing')), { sessions: [], active: null });

  // Callers receive copies and cannot mutate stored state.
  view = store.project('paper');
  view.active = 'tampered';
  view.sessions[0].title = 'tampered';
  view.sessions[0].messages.push({ role: 'user', text: 'tampered' });
  const fresh = toPlain(store.project('paper'));
  assert.strictEqual(fresh.active, second.id);
  assert.strictEqual(fresh.sessions[0].title, '新对话');
  assert.deepStrictEqual(fresh.sessions[0].messages, []);

  assert.strictEqual(scheduler.pending(), 1);
  assert.strictEqual(scheduler.delays.every((delay) => delay > 0), true);
  await store.flush();
  assert.strictEqual(scheduler.pending(), 0);
  assert.strictEqual(io.stats.writeCalls, 1);

  const onDisk = JSON.parse(io.files.get(STORE_PATH));
  assert.strictEqual(onDisk.version, 1);
  assert.deepStrictEqual(Object.keys(onDisk).sort(), ['projects', 'version']);
  assert.deepStrictEqual(Object.keys(onDisk.projects).sort(), ['other', 'paper']);
  assert.deepStrictEqual(onDisk.projects.paper.sessions.map((s) => s.id), [second.id, first.id]);
  assert.strictEqual(onDisk.projects.paper.active, second.id);
  assert.deepStrictEqual(onDisk.projects.paper.sessions[1], first);
  assert.deepStrictEqual([...io.files.keys()],[STORE_PATH]);

  // A later touch is written by the debounced timer without calling flush.
  assert.strictEqual(store.rename('paper', first.id, '定时写入'), true);
  assert.strictEqual(scheduler.pending(), 1);
  const beforeAuto = io.stats.writeCalls;
  scheduler.runAll();
  await waitUntil(() => io.stats.writeCalls > beforeAuto);
  await store.flush();
  const autoDisk = JSON.parse(io.files.get(STORE_PATH));
  assert.strictEqual(autoDisk.projects.paper.sessions[1].title, '定时写入');
});

test('select, rename, archive, and remove update state and active fallback', async () => {
  const io = makeMockIO();
  const { store } = createSandbox(io);
  await store.init(STORE_PATH);
  const a = toPlain(store.create('p', 'chat'));
  const b = toPlain(store.create('p', 'opencode'));

  assert.strictEqual(store.select('p', a.id), true);
  assert.strictEqual(toPlain(store.project('p')).active, a.id);
  assert.strictEqual(store.select('p', 'nope'), false);
  assert.strictEqual(store.select('missing', a.id), false);

  assert.strictEqual(store.rename('p', a.id, '  方法讨论  '), true);
  assert.strictEqual(toPlain(store.project('p')).sessions[1].title, '方法讨论');
  assert.strictEqual(store.rename('p', a.id, '   '), false);
  assert.strictEqual(store.rename('p', a.id, 42), false);
  assert.strictEqual(store.rename('p', 'nope', 'x'), false);
  assert.strictEqual(store.rename('missing', a.id, 'x'), false);
  assert.strictEqual(toPlain(store.project('p')).sessions[1].title, '方法讨论');

  // Archiving the active session falls back to the newest remaining unarchived session.
  assert.strictEqual(store.archive('p', a.id, true), true);
  let view = toPlain(store.project('p'));
  assert.strictEqual(view.sessions[1].archived, true);
  assert.strictEqual(view.active, b.id);
  assert.strictEqual(store.select('p', a.id), false);
  assert.strictEqual(store.archive('missing', a.id, true), false);
  assert.strictEqual(store.archive('p', 'nope', true), false);

  assert.strictEqual(store.archive('p', a.id, false), true);
  assert.strictEqual(toPlain(store.project('p')).sessions[1].archived, false);
  assert.strictEqual(toPlain(store.project('p')).active, b.id);

  // Unarchiving when nothing is active selects the restored session.
  assert.strictEqual(store.archive('p', b.id, true), true);
  view = toPlain(store.project('p'));
  assert.strictEqual(view.active, a.id);
  assert.strictEqual(store.archive('p', a.id, true), true);
  assert.strictEqual(store.project('p').active, null);
  assert.strictEqual(store.archive('p', b.id, false), true);
  assert.strictEqual(toPlain(store.project('p')).active, b.id);

  // Removing a non-active session keeps active; removing the last clears it.
  assert.strictEqual(store.remove('p', a.id), true);
  view = toPlain(store.project('p'));
  assert.deepStrictEqual(view.sessions.map((s) => s.id), [b.id]);
  assert.strictEqual(view.active, b.id);
  assert.strictEqual(store.remove('p', 'nope'), false);
  assert.strictEqual(store.remove('p', b.id), true);
  view = toPlain(store.project('p'));
  assert.deepStrictEqual(view.sessions, []);
  assert.strictEqual(view.active, null);

  // Removing the active session when only archived sessions remain clears active.
  const q1 = toPlain(store.create('q', 'chat'));
  const q2 = toPlain(store.create('q', 'chat'));
  assert.strictEqual(store.archive('q', q1.id, true), true);
  assert.strictEqual(store.remove('q', q2.id), true);
  view = toPlain(store.project('q'));
  assert.deepStrictEqual(view.sessions.map((s) => s.id), [q1.id]);
  assert.strictEqual(view.sessions[0].archived, true);
  assert.strictEqual(view.active, null);
});

test('init recovers running sessions, normalizes data, preserves message extras, and drops unknown state', async () => {
  const io = makeMockIO();
  const fixture = {
    version: 1,
    secret: 'top-secret',
    projects: {
      'paper-1': {
        active: 'run1',
        config: { apiKey: 'sk-project' },
        sessions: [
          {
            id: 'run1',
            title: '  修复  ',
            backend: 'opencode',
            messages: [
              { role: 'user', text: '问题', id: 'm0', extra: { keep: true } },
              {
                role: 'assistant',
                text: '回答',
                source: { text: '引文', pageIndex: 2, attachmentID: 'att-9', confidence: 0.9 },
                citations: [{ key: 'c1' }],
                nested: { arr: [1, { deep: 'yes' }] }
              },
              { role: 'system', text: '无效角色', extra: 'kept' },
              null,
              'bad',
              { role: 'user' }
            ],
            archived: false,
            status: 'running',
            draft: '未发送草稿',
            effort: 'high',
            remoteId: 'remote-1',
            apiKey: 'sk-session',
            credentials: { token: 'tok' },
            config: { model: 'secret-model' },
            live: { foo: 'bar' }
          },
          {
            id: 'err1',
            title: '',
            backend: 'unknown',
            messages: 'not-an-array',
            archived: 'yes',
            status: 'error',
            draft: 5,
            effort: 'ultra',
            remoteId: 42,
            secret: true
          },
          {
            id: 'run1',
            title: '重复标识',
            backend: 'chat',
            messages: [],
            archived: false,
            status: 'idle',
            draft: '',
            effort: 'low',
            remoteId: ''
          },
          {
            title: '缺少标识',
            status: 'weird',
            backend: 'chat'
          }
        ]
      },
      empty: { active: 'nope', sessions: [] },
      fallback: {
        active: 'ghost',
        sessions: [
          { id: 'arch', title: '已归档', archived: true, status: 'idle' },
          { id: 'live', title: '当前', archived: false, status: 'idle' }
        ]
      }
    }
  };
  Object.defineProperty(fixture.projects, '__proto__', {
    value: { active: null, sessions: [{ id: 'bad', title: 'x' }] },
    enumerable: true,
    configurable: true,
    writable: true
  });
  writeFixture(io, STORE_PATH, fixture);

  const { store, scheduler } = createSandbox(io);
  const result = await store.init(STORE_PATH);
  assert.strictEqual(result.loaded, true);
  assert.strictEqual(result.recovered, 1);

  assert.deepStrictEqual(toPlain(store.project('__proto__')), { sessions: [], active: null });
  assert.deepStrictEqual(toPlain(store.project('empty')), { sessions: [], active: null });
  assert.strictEqual(toPlain(store.project('fallback')).active, 'live');

  const paper = toPlain(store.project('paper-1'));
  assert.strictEqual(paper.active, 'run1');
  assert.strictEqual(paper.sessions.length, 4);

  const sessionKeys = [
    'archived', 'backend', 'draft', 'effort', 'endpoint', 'id', 'messages', 'remoteId', 'remoteIds', 'status', 'title'
  ];
  const run = paper.sessions[0];
  assert.strictEqual(run.id, 'run1');
  assert.strictEqual(run.title, '修复');
  assert.strictEqual(run.backend, 'opencode');
  assert.strictEqual(run.status, 'stopped');
  assert.strictEqual(run.draft, '未发送草稿');
  assert.strictEqual(run.effort, 'high');
  assert.strictEqual(run.remoteId, 'remote-1');
  assert.strictEqual(run.archived, false);
  assert.deepStrictEqual(Object.keys(run).sort(), sessionKeys);
  assert.deepStrictEqual(run.messages, [
    { role: 'user', text: '问题', id: 'm0', extra: { keep: true } },
    {
      role: 'assistant',
      text: '回答',
      source: { text: '引文', pageIndex: 2, attachmentID: 'att-9', confidence: 0.9 },
      citations: [{ key: 'c1' }],
      nested: { arr: [1, { deep: 'yes' }] }
    },
    { role: 'user', text: '无效角色', extra: 'kept' },
    { role: 'user', text: '' }
  ]);

  const err = paper.sessions[1];
  assert.strictEqual(err.id, 'err1');
  assert.strictEqual(err.title, '新对话');
  assert.strictEqual(err.backend, 'chat');
  assert.deepStrictEqual(err.messages, []);
  assert.strictEqual(err.archived, false);
  assert.strictEqual(err.status, 'error');
  assert.strictEqual(err.draft, '');
  assert.strictEqual(err.effort, 'default');
  assert.strictEqual(err.remoteId, null);
  assert.deepStrictEqual(Object.keys(err).sort(), sessionKeys);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(err, 'secret'), false);

  const dup = paper.sessions[2];
  assert.notStrictEqual(dup.id, 'run1');
  assert.ok(dup.id.length > 0);
  assert.strictEqual(dup.title, '重复标识');
  assert.strictEqual(dup.status, 'idle');
  assert.strictEqual(dup.effort, 'low');
  assert.strictEqual(dup.remoteId, null);

  const missing = paper.sessions[3];
  assert.ok(missing.id.length > 0);
  assert.notStrictEqual(missing.id, dup.id);
  assert.strictEqual(missing.title, '缺少标识');
  assert.strictEqual(missing.backend, 'chat');
  assert.strictEqual(missing.status, 'idle');
  assert.strictEqual(missing.effort, 'default');

  const serializedView = JSON.stringify(paper);
  for (const forbidden of [
    'top-secret', 'sk-project', 'sk-session', 'secret-model', 'apiKey', 'credentials', 'config', 'live'
  ]) {
    assert.ok(!serializedView.includes(forbidden), 'unexpected field: ' + forbidden);
  }
  assert.ok(!JSON.stringify(run).includes('tok'));

  // Extra message properties are deep-copied.
  const mutable = store.project('paper-1');
  mutable.sessions[0].messages[1].source.pageIndex = 99;
  mutable.sessions[0].messages[1].nested.arr[1].deep = 'changed';
  const freshRun = toPlain(store.project('paper-1')).sessions[0];
  assert.strictEqual(freshRun.messages[1].source.pageIndex, 2);
  assert.strictEqual(freshRun.messages[1].nested.arr[1].deep, 'yes');

  // Recovery marks the state dirty and writes normalized stopped state.
  assert.strictEqual(scheduler.pending(), 1);
  await store.flush();
  const onDiskText = io.files.get(STORE_PATH);
  const onDisk = JSON.parse(onDiskText);
  assert.strictEqual(onDisk.projects['paper-1'].sessions[0].status, 'stopped');
  assert.strictEqual(onDisk.projects['paper-1'].active, 'run1');
  assert.deepStrictEqual(onDisk.projects['paper-1'].sessions[0].messages, run.messages);
  assert.deepStrictEqual(Object.keys(onDisk.projects).sort(), ['empty', 'fallback', 'paper-1']);
  assert.ok(!onDiskText.includes('sk-session'));
  assert.ok(!onDiskText.includes('apiKey'));
  assert.ok(!onDiskText.includes('top-secret'));
  assert.ok(!onDiskText.includes('__proto__'));
});

test('missing files initialize cleanly and non-empty sessions round-trip', async () => {
  const io = makeMockIO();
  const {store} = createSandbox(io);
  assert.deepStrictEqual(toPlain(await store.init(STORE_PATH)), {loaded:false, recovered:0});
  assert.deepStrictEqual(toPlain(store.project('p')), { sessions: [], active: null });
  const created = store.create('p', 'chat');
  store.liveProject('p').sessions[0].messages.push({role:'user', text:'test'});
  await store.flush();
  const restarted = createSandbox(io).store;
  assert.deepStrictEqual(toPlain(await restarted.init(STORE_PATH)), {loaded:true, recovered:0});
  assert.strictEqual(restarted.project('p').sessions[0].id, created.id);
  assert.strictEqual(restarted.project('p').active, created.id);
});

test('broken JSON and incompatible versions remain untouched even after a later mutation', async () => {
  for (const invalid of ['{broken json', '[]', '{"version":1,"projects":[]}', '{"version":2,"projects":{}}']) {
    const io = makeMockIO();
    writeFixture(io, STORE_PATH, invalid);
    const {store} = createSandbox(io);
    await assert.rejects(store.init(STORE_PATH), /会话文件/);
    assert.deepStrictEqual(toPlain(store.project('p')), {sessions:[],active:null});
    store.create('p','opencode');
    await store.flush();
    assert.strictEqual(io.stats.writeCalls,0);
    assert.strictEqual(io.files.get(STORE_PATH),invalid);
  }
});

test('a failed re-open disarms the previous writer and permits explicit recovery', async () => {
  const io = makeMockIO();
  const {store} = createSandbox(io);
  await store.init(STORE_PATH);
  const {id} = store.create('p','chat');
  store.rename('p',id,'original');
  await store.flush();
  const original = io.files.get(STORE_PATH);
  writeFixture(io,STORE_PATH,'{broken');
  await assert.rejects(store.init(STORE_PATH), /会话文件/);
  store.rename('p',id,'not persisted');
  await store.flush();
  assert.strictEqual(io.files.get(STORE_PATH),'{broken');
  writeFixture(io,STORE_PATH,original);
  await store.init(STORE_PATH);
  assert.strictEqual(store.project('p').sessions[0].title,'original');
  store.rename('p',id,'updated');
  await store.flush();
  assert.strictEqual(JSON.parse(io.files.get(STORE_PATH)).projects.p.sessions[0].title,'updated');
});

test('persists atomically, coalesces touches, and serializes concurrent flushes', async () => {
  const io = makeMockIO();
  const { store, scheduler } = createSandbox(io);
  await store.init(STORE_PATH);

  const s1 = toPlain(store.create('p', 'chat'));
  store.touch();
  store.touch();
  assert.strictEqual(scheduler.pending(), 1);
  await store.flush();
  assert.strictEqual(scheduler.pending(), 0);
  assert.strictEqual(io.stats.writeCalls, 1);
  assert.ok(io.files.has(STORE_PATH));

  assert.deepStrictEqual(io.log,[{path:STORE_PATH,tmpPath:STORE_PATH+'.tmp',flush:true}]);
  assert.deepStrictEqual([...io.files.keys()],[STORE_PATH]);

  // A synchronous burst of mutations produces one coalesced write.
  const beforeWrites = io.stats.writeCalls;
  const s2 = toPlain(store.create('p', 'opencode'));
  assert.strictEqual(store.rename('p', s2.id, '第二次'), true);
  assert.strictEqual(store.select('p', s1.id), true);
  store.touch();
  assert.strictEqual(scheduler.pending(), 1);
  await store.flush();
  assert.strictEqual(io.stats.writeCalls, beforeWrites + 1);
  let disk = JSON.parse(io.files.get(STORE_PATH));
  assert.deepStrictEqual(disk.projects.p.sessions.map((s) => s.id), [s2.id, s1.id]);
  assert.strictEqual(disk.projects.p.sessions[0].title, '第二次');
  assert.strictEqual(disk.projects.p.active, s1.id);

  // Serialize writes while a slow write is in flight; mutations made during
  // that write are included in one following write once it completes.
  const gate = makeGate();
  io._gate = gate;
  assert.strictEqual(store.rename('p', s1.id, '第一版'), true);
  const writesBeforeConcurrent = io.stats.writeCalls;
  const firstFlush = store.flush();
  await waitUntil(() => io.stats.writeCalls === writesBeforeConcurrent + 1);
  assert.strictEqual(io.stats.activeWrites, 1);

  assert.strictEqual(store.rename('p', s1.id, '第二版'), true);
  const s3 = toPlain(store.create('p', 'chat'));
  const secondFlush = store.flush();
  assert.strictEqual(io.stats.maxActiveWrites, 1);
  gate.release();
  await Promise.all([firstFlush, secondFlush]);
  io._gate = null;

  assert.strictEqual(io.stats.maxActiveWrites, 1);
  assert.strictEqual(io.stats.writeCalls, writesBeforeConcurrent + 2);
  disk = JSON.parse(io.files.get(STORE_PATH));
  const persistedS1 = disk.projects.p.sessions.find((s) => s.id === s1.id);
  assert.strictEqual(persistedS1.title, '第二版');
  assert.deepStrictEqual(disk.projects.p.sessions.map((s) => s.id), [s3.id, s2.id, s1.id]);
  assert.strictEqual(disk.projects.p.active, s3.id);
  assert.strictEqual(io.files.size, 1);
});

test('an interrupted atomic swap leaves the last committed session readable and retryable', async () => {
  const io = makeMockIO();
  const {store} = createSandbox(io);
  await store.init(STORE_PATH);
  const {id} = store.create('p','chat');
  store.rename('p', id, '上次提交');
  await store.flush();
  const original = io.files.get(STORE_PATH);
  io._failCommit = true;
  store.rename('p', id, '覆盖写入');
  await assert.rejects(store.flush(), /commit failure/);
  assert.strictEqual(io.files.get(STORE_PATH),original);
  assert.match(io.files.get(STORE_PATH+'.tmp'),/覆盖写入/);
  const restarted = createSandbox(io).store;
  await restarted.init(STORE_PATH);
  assert.strictEqual(restarted.project('p').sessions[0].title,'上次提交');
  io._failCommit = false;
  await store.flush();
  assert.deepStrictEqual([...io.files.keys()],[STORE_PATH]);
  assert.strictEqual(JSON.parse(io.files.get(STORE_PATH)).projects.p.sessions[0].title,'覆盖写入');
});

test('fork copies messages through the target assistant answer and refuses invalid requests', async () => {
  const io = makeMockIO();
  const sourceSession = {
    id: 'src',
    title: '原会话',
    backend: 'opencode',
    messages: [
      { role: 'user', text: '问题一', id: 'm0', extra: { keep: true } },
      {
        role: 'assistant',
        text: '回答一',
        id: 'm1',
        source: { text: '引文', pageIndex: 3, attachmentID: 'att-1', extraSource: 's' },
        citations: [{ key: 'c1' }],
        nested: { arr: [1, { deep: 'yes' }] }
      },
      { role: 'user', text: '问题二', id: 'm2' },
      { role: 'assistant', text: '回答二', id: 'm3' }
    ],
    archived: false,
    status: 'idle',
    draft: '未发送草稿',
    effort: 'high',
    remoteId: 'remote-42'
  };
  writeFixture(io, STORE_PATH, {
    version: 1,
    projects: { p: { active: 'src', sessions: [sourceSession] } }
  });
  const { store } = createSandbox(io);
  await store.init(STORE_PATH);

  const original = toPlain(store.project('p'));
  assert.strictEqual(original.active, 'src');

  const forked = toPlain(store.fork('p', 'src', 1));
  assert.ok(forked);
  assert.notStrictEqual(forked.id, 'src');
  assert.ok(forked.id.length > 0);
  assert.ok(forked.title.includes(sourceSession.title));
  assert.strictEqual(forked.backend, 'opencode');
  assert.strictEqual(forked.effort, 'high');
  assert.strictEqual(forked.draft, '');
  assert.strictEqual(forked.remoteId, null);
  assert.strictEqual(forked.status, 'idle');
  assert.strictEqual(forked.archived, false);
  assert.deepStrictEqual(forked.messages, original.sessions[0].messages.slice(0, 2));
  assert.strictEqual(forked.messages.length, 2);
  assert.strictEqual(forked.messages[1].source.pageIndex, 3);
  assert.strictEqual(forked.messages[1].source.extraSource, 's');
  assert.strictEqual(forked.messages[1].nested.arr[1].deep, 'yes');

  let view = toPlain(store.project('p'));
  assert.deepStrictEqual(view.sessions.map((s) => s.id), [forked.id, 'src']);
  assert.strictEqual(view.active, forked.id);
  assert.deepStrictEqual(view.sessions[1], original.sessions[0]);

  // Mutating a returned copy cannot mutate the stored fork or source.
  const copy = store.project('p');
  copy.sessions[0].messages[1].source.pageIndex = 99;
  copy.sessions[0].messages[1].nested.arr[1].deep = 'changed';
  copy.sessions[0].title = 'tampered';
  view = toPlain(store.project('p'));
  assert.strictEqual(view.sessions[0].title, forked.title);
  assert.strictEqual(view.sessions[0].messages[1].source.pageIndex, 3);
  assert.strictEqual(view.sessions[0].messages[1].nested.arr[1].deep, 'yes');
  assert.strictEqual(view.sessions[1].messages[1].source.pageIndex, 3);

  // Forking at the final assistant answer keeps all four messages.
  const fullFork = toPlain(store.fork('p', 'src', 3));
  assert.ok(fullFork);
  assert.strictEqual(fullFork.messages.length, 4);
  assert.strictEqual(fullFork.title, forked.title);
  assert.deepStrictEqual(fullFork.messages, original.sessions[0].messages);
  assert.strictEqual(toPlain(store.project('p')).active, fullFork.id);

  // Invalid ids, indexes, and non-assistant targets fail without mutation.
  const before = toPlain(store.project('p'));
  const invalidIndexes = [-1, 4, 1.5, '1', null, undefined, 0, 2];
  for (const index of invalidIndexes) {
    assert.strictEqual(store.fork('p', 'src', index), null, 'index ' + String(index));
  }
  assert.strictEqual(store.fork('p', 'missing', 1), null);
  assert.strictEqual(store.fork('missing', 'src', 1), null);
  assert.strictEqual(store.fork('__proto__', 'src', 1), null);
  assert.deepStrictEqual(toPlain(store.project('p')), before);
});

test('a busy session resists destructive changes, and a persisted request recovers after restart', async () => {
  const io = makeMockIO();
  const {store,sandbox} = createSandbox(io);
  const S = sandbox.Scholar;
  S.core=require("./core.cjs");
  await store.init(STORE_PATH);
  const gate = makeGate();
  Object.assign(S, {
    mount:()=>({render(){},destroy(){}}),alert:(_,error)=>assert.fail(error),
    endpoint:value=>value,config:()=>({baseURL:'https://example.invalid',model:'local'}),
    generate:async opts=>{opts.onDelta('半句');await gate.promise;return '完整回答';}
  });
  vm.runInContext(fs.readFileSync(path.join(path.dirname(STORE_FILE),'agent-turn.js'),'utf8'),sandbox);
  vm.runInContext(fs.readFileSync(path.join(path.dirname(STORE_FILE),'controller.js'),'utf8'),sandbox);
  const view=S.connect({key:'p',win:{AbortController},title:'paper'});
  const pending=view.act('send','问题');
  const session=view.state().session;
  assert.strictEqual(session.messages[1].text,'半句');
  assert.strictEqual(session.status,'running');
  assert.strictEqual(store.select('p','missing'),false);

  // Selecting is non-destructive and stays allowed.
  assert.strictEqual(store.select('p', session.id), true);
  const snapshot = toPlain(store.project('p'));

  assert.strictEqual(store.rename('p', session.id, '不能改'), false);
  assert.strictEqual(store.archive('p', session.id, true), false);
  assert.strictEqual(store.archive('p', session.id, false), false);
  assert.strictEqual(store.remove('p', session.id), false);
  assert.strictEqual(store.fork('p', session.id, 1), null);
  assert.deepStrictEqual(toPlain(store.project('p')), snapshot);

  await store.flush();
  const persisted = JSON.parse(io.files.get(STORE_PATH));
  assert.strictEqual(persisted.projects.p.sessions[0].status, 'running');

  const restarted = createSandbox(io).store;
  const res = await restarted.init(STORE_PATH);
  assert.strictEqual(res.recovered, 1);
  const recovered = toPlain(restarted.project('p'));
  assert.strictEqual(recovered.sessions[0].status, 'stopped');

  // Once idle, destructive operations work again.
  assert.strictEqual(recovered.sessions[0].messages[1].failed,true);
  assert.match(recovered.sessions[0].messages[1].text,/半句.*中断/s);
  gate.release();
  await pending;
  view.destroy();
  assert.strictEqual(session.status,'idle');
  assert.strictEqual(store.rename('p', session.id, '可以改'), true);
  assert.strictEqual(toPlain(store.project('p')).sessions[0].title, '可以改');
});

test('keeps state and retries when a write fails', async () => {
  const io = makeMockIO();
  const errors=[];
  const { store, scheduler } = createSandbox(io,{extraGlobals:{Zotero:{logError:e=>errors.push(e)}}});
  await store.init(STORE_PATH);
  const session = toPlain(store.create('p', 'chat'));

  io._failWrites = true;
  await assert.rejects(store.flush(),/mock write failure/);
  assert.ok(!io.files.has(STORE_PATH));
  assert.strictEqual(toPlain(store.project('p')).sessions[0].id, session.id);

  io._failWrites = false;
  await store.flush();
  const disk = JSON.parse(io.files.get(STORE_PATH));
  assert.deepStrictEqual(disk.projects.p.sessions.map((s) => s.id), [session.id]);

  // Automatic scheduled writes that fail leave no unhandled rejection and
  // keep the state dirty for a later retry.
  io._failWrites = true;
  assert.strictEqual(store.rename('p', session.id, '重试'), true);
  scheduler.runAll();
  await waitUntil(() => io.stats.writeCalls >= 3);
  await waitUntil(()=>errors.length===1);
  assert.match(errors[0].message,/mock write failure/);
  assert.strictEqual(toPlain(store.project('p')).sessions[0].title, '重试');
  assert.strictEqual(JSON.parse(io.files.get(STORE_PATH)).projects.p.sessions[0].title, '新对话');

  io._failWrites = false;
  await store.flush();
  assert.strictEqual(JSON.parse(io.files.get(STORE_PATH)).projects.p.sessions[0].title, '重试');
});

test('coalesces without timers, rejects unavailable IO, needs no move support and leaks no globals', async () => {
  // No timer functions: touch falls back to a microtask write.
  const io = makeMockIO();
  const noTimers = createSandbox(io, { noTimers: true });
  assert.strictEqual(noTimers.scheduler.pending(), 0);
  const res = await noTimers.store.init(STORE_PATH);
  assert.strictEqual(res.loaded, false);
  const session = toPlain(noTimers.store.create('p', 'chat'));
  await waitUntil(() => io.files.has(STORE_PATH));
  const disk = JSON.parse(io.files.get(STORE_PATH));
  assert.strictEqual(disk.projects.p.sessions[0].id, session.id);

  // Explicit failure prevents a session from appearing to have been saved.
  for (const missing of [null,'exists','readUTF8','writeUTF8']) {
    const partial = makeMockIO();
    if (missing) delete partial[missing];
    const {store}=createSandbox(partial,{noIO:!missing});
    await assert.rejects(store.init(STORE_PATH),/读写接口不可用/);
    store.touch();
    await store.flush();
    assert.strictEqual(partial.stats.writes,0);
  }
  assert.equal(io.move,undefined);

  // No accidental globals escape the IIFE.
  assert.strictEqual(noTimers.sandbox.projects, undefined);
  assert.strictEqual(noTimers.sandbox.statePath, undefined);
  assert.strictEqual(noTimers.sandbox.touch, undefined);
  assert.strictEqual(noTimers.sandbox.store, undefined);
  assert.strictEqual(noTimers.sandbox.window, undefined);
  assert.strictEqual(noTimers.sandbox.document, undefined);
  assert.strictEqual(noTimers.sandbox.fetch, undefined);
  assert.strictEqual(noTimers.sandbox.URL, undefined);
});

test('a fork title identifies its parent', async () => {
  const {store} = createSandbox(makeMockIO());
  await store.init(STORE_PATH);
  const {id} = store.create('p','chat');
  store.rename('p',id,'讨论');
  store.liveProject('p').sessions[0].messages.push({role:'assistant',text:'回答'});
  assert.equal(store.fork('p',id,0).title,'分叉 · 讨论');
});

test('a suspended background job, child agent, and guidance recover even with an idle reader', async () => {
  const io=makeMockIO();
  const states=['queued','sending','tool','follow','missed','cancelled','batch'];
  const messages=[
    {role:'assistant',text:'已完成的回答'},
    {role:'assistant',local:true,text:'迁移',study:{kind:'migration',status:'进行中',remoteIds:['ses_one'],
      activity:[{steps:[{tool:'migration_read',status:'completed'},{tool:'migration_propose',status:'running'}]}]}},
    {role:'assistant',local:true,agent:'repair',text:'试排',partial:true,steps:[{tool:'repair_apply',status:'running'}]},
    ...states.map(state=>({role:'user',text:'引导',local:true,to:'repair',guide:{state}})),
    {role:'assistant',local:true,agent:'translator',text:'正在补译',partial:true},
    {role:'assistant',text:'后续对话'}
  ];
  writeFixture(io,STORE_PATH,{version:1,projects:{p:{active:'id',sessions:[{id:'id',status:'idle',messages}]}}});
  const {store}=createSandbox(io);
  assert.equal((await store.init(STORE_PATH)).recovered,1);
  const [session]=store.allSessions();
  assert.equal(session.status,'idle');
  const saved=toPlain(session.messages);
  assert.deepEqual(saved[0],messages[0]);
  assert.equal(saved[1].study.status,'已中断');
  assert.equal(saved[1].failed,undefined);
  assert.deepEqual(saved[1].study.remoteIds,['ses_one']);
  assert.deepEqual(saved[1].study.activity[0].steps.map(s=>s.status),['completed','stopped']);
  assert.equal(saved[2].steps[0].status,'stopped');
  for(const msg of [saved[2],saved.at(-2)]){
    assert.equal(msg.failed,true);
    assert.equal(msg.partial,undefined);
    assert.match(msg.text,/中断/);
  }
  assert.deepEqual(saved.filter(m=>m.guide).map(m=>m.guide.state),['interrupted','interrupted',...states.slice(2)]);
  assert.deepEqual(saved.at(-1),messages.at(-1));
  await store.flush();
  assert.deepEqual(JSON.parse(io.files.get(STORE_PATH)).projects.p.sessions[0].messages,saved);
  assert.equal((await store.init(STORE_PATH)).recovered,0);
  assert.deepEqual(toPlain(store.allSessions()[0].messages),saved);
});

test('forking a completed response freezes background activity only on the new branch', async () => {
  const {store}=createSandbox(makeMockIO());
  await store.init(STORE_PATH);
  const {id}=store.create('p','opencode');
  const source=store.liveProject('p').sessions[0];
  source.messages.push(
    {role:'assistant',text:'翻译',local:true,study:{kind:'full',status:'进行中'}},
    {role:'user',text:'请核对引用',local:true,guide:{state:'queued'}},
    {role:'assistant',text:'当前回答'}
  );
  const branch=store.fork('p',id,2);
  assert.equal(branch.messages[0].study.status,'已中断');
  assert.equal(branch.messages[1].guide.state,'interrupted');
  assert.equal(source.messages[0].study.status,'进行中');
  assert.equal(source.messages[1].guide.state,'queued');
});

test('a chat composer round-trips its selected effort, draft and pending status independently', async () => {
  const {store}=createSandbox(makeMockIO());
  await store.init(STORE_PATH);
  const draft=store.compose('p','chat');
  draft.effort='high';
  draft.draft='未发送';
  store.touch();
  await store.flush();
  await store.init(STORE_PATH);
  const project=store.liveProject('p');
  assert.equal(project.composer.effort,'high');
  assert.equal(project.composer.draft,'未发送');
  assert.equal(project.composer.pending,true);
  assert.equal(project.active,null);
  assert.equal(project.sessions.length,0);
});

test('restart keeps the choice and interrupts a pending write without replaying it',async()=>{
  const io=makeMockIO();
  const choice={kind:'tag',value:'待读',status:'running',targets:['ABCDEFGH']};
  const messages=[{role:'assistant',local:true,text:'写入中…',choice}];
  writeFixture(io,STORE_PATH,{version:1,projects:{p:{active:'id',sessions:[{id:'id',status:'idle',messages}]}}});
  const {store}=createSandbox(io);
  assert.equal((await store.init(STORE_PATH)).recovered,1);
  const [session]=store.allSessions();
  assert.deepEqual(toPlain(session.messages[0].choice),{...choice,status:'error'});
  assert.match(session.messages[0].text,/核对结果/);
});

test('restart retains checked drafts and their owning session without replaying interrupted writes', async()=>{
  const io=makeMockIO();
  const snapshot={version:1,file:{library:1,key:'SOURCE',stamp:42},revision:'abc',
    drafts:[{id:'p1.2',comment:'段落旁注',checked:false},{id:'p1.3',comment:'保留',checked:true}]};
  const messages=['写入中','撤销中','添加原文中'].map((status,index)=>({role:'assistant',local:true,
    text:'任务',study:{id:'task'+index,kind:index===2?'full':'margin',status,
      ...(index===2?{}:{bindingOwner:'id',remoteId:'ses_one',snapshot})}}));
  writeFixture(io,STORE_PATH,{version:1,projects:{p:{active:'id',sessions:[{id:'id',status:'idle',messages}]}}});
  const {store}=createSandbox(io);
  assert.equal((await store.init(STORE_PATH)).recovered,1);
  await store.flush();
  assert.equal((await store.init(STORE_PATH)).recovered,0);
  const [session]=store.allSessions();
  const saved=toPlain(session.messages);
  assert.ok(saved.every(m=>m.study.status==='已中断'));
  assert.deepEqual(saved[0].study.snapshot,snapshot);
  assert.equal(saved[0].study.bindingOwner,session.id);
  assert.equal(saved[0].study.remoteId,'ses_one');
});

test('usage survives restart as counters only and is not charged to a fork', async () => {
  const io=makeMockIO();
  const {sandbox,store}=createSandbox(io);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../plugin/src/usage.js'),'utf8'),sandbox);
  await store.init(STORE_PATH);
  const owner=store.createLive('paper','chat');
  owner.messages.push({role:'user',text:'question'},{role:'assistant',text:'reply'});
  sandbox.Scholar.usage.record(owner,'chat',{prompt_tokens:100,completion_tokens:15});
  owner.usage.chat.payload='do-not-save';
  await store.flush();
  assert.ok(!io.files.get(STORE_PATH).includes('do-not-save'));
  await store.init(STORE_PATH);
  assert.equal(store.project('paper').sessions[0].usage.chat.total,115);
  assert.equal(store.fork('paper',owner.id,1).usage,undefined);
});
