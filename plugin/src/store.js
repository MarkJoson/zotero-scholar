/* global Scholar, IOUtils */
(function (S) {
  'use strict';

  if (!S || typeof S !== 'object') return;

  const VERSION = 1;
  const DEFAULT_TITLE = '新对话';
  const BACKENDS = ['chat', 'opencode'];
  const EFFORTS = ['default', 'low', 'medium', 'high'];
  const STATUSES = ['idle', 'running', 'error', 'stopped'];
  const DEBOUNCE_MS = 300;
  const MAX_DEPTH = 64;

  let idCounter = 0;
  let projects = new Map();
  const book = S.core && new S.core.TaskBook(row=>plans.get(row.owner+"/"+row.id));
  const links = new Map(), detached = new Map();
  let migration, migrationChanges=[];
  // Services register when the application is assembled. Restorers operate
  // on hydrated records before the initial import commit. Open observers
  // can then query the journal. Commit listeners only see durable writes.
  const restoring=new Set(),openedListeners=new Set(),committed=new Set();
  let accounting;
  function listen(list,fn){
    list.add(fn);
    return ()=>list.delete(fn);
  }
  function notifyCommit(change){
    for(const listener of committed){
      try{listener(change);}
      catch(error){globalThis.Zotero?.logError?.(error);}
    }
  }

  // A link is a runtime presentation handle only. The saved task row owns
  // the checkpoint. Opening it needs no conversation and sends no prompt.
  function registerTask(session,message,key) {
    const study=message.study;
    if(!book || !study?.id || study.forkOwner)return;
    const known=book.record(study.id);
    const projectId=key ?? known?.projectId ?? [...projects].find(([,p])=>p.sessions.includes(session))?.[0];
    if(projectId==null)return;
    const row=book.register({id:study.id,projectId,owner:session.id,backend:session.backend,effort:session.effort,study});
    message.study=row.study;
    message.taskRef={taskId:row.id};
    links.set(row.id,{session,message});
    return row;
  }
  function taskEntries(project){
    const key=typeof project==="string"?project:project && [...projects].find(([,v])=>v===project)?.[0];
    if(!book || project && key===undefined)return;
    return [...book.records(key)].map(row=>links.get(row.id)).filter(Boolean);
  }
  function removeTask(message){
    const id=message.study?.id;
    if(!id || message.study.forkOwner || links.get(id)?.message!==message)return;
    const {session}=links.get(id);
    links.delete(id);
    book.remove(id);
    if(detached.has(session.id) && !session.messages.some(m=>links.get(m.study?.id)?.session===session)){
      detached.delete(session.id);
      for(const project of projects.values())if(project.taskView===session)delete project.taskView;
    }
  }
  function taskRow(row){
    const {session,message}=links.get(row.id);
    const {study,taskRef,...view}=message;
    const data={...row,view,backend:session.backend,effort:session.effort};
    delete data.detachedUsage;
    if(detached.has(session.id)){
      accounting?.addTaskCosts(data.detachedUsage={},study,session.usage);
      data.taskDraft=session.draft;
      data.notes=session.messages.filter(m=>m.batchNote===row.id);
    }
    return data;
  }
  function loadTasks(raw,recovered){
    book?.reset();links.clear();detached.clear();
    if(!book)return;
    const owners=new Map();
    for(const project of projects.values())for(const session of project.sessions)owners.set(session.id,session);
    for(const row of raw.tasks || []){
      const {id,owner,projectId,study,view,backend,effort,detachedUsage}=row;
      if(!study?.id || !projects.has(projectId))throw Error("任务缺少项目或编号");
      const task=book.register({id,owner,projectId,study,backend,effort});
      const original=owners.get(owner);
      const link=original?.messages.find(m=>m.taskRef?.taskId===id && !m.taskRef.readOnly);
      const message=link || {...view,role:"assistant",local:true,taskRef:{taskId:id}};
      let session=original;
      if(!link){
        session=detached.get(owner);
        if(!session){
          session={id:owner,backend,effort,title:study.title || "项目任务",status:"idle",draft:row.taskDraft || "",
            messages:[],usage:{},remoteId:null,remoteIds:[],pending:true,taskView:true};
          detached.set(owner,session);
        }
        session.messages.push(message,...(row.notes || []));
        accounting?.addTaskCosts(session.usage,study,detachedUsage);
      }
      message.study=task.study;
      if(interruptTranscript([message]))recovered.count++;
      links.set(id,{session,message});
    }
  }
  function openTask(key,session,message){
    const project=projects.get(key);
    if(!project || book?.record(message.study?.id)?.projectId!==key || links.get(message.study.id)?.session!==session)return false;
    if(!session.taskView)return select(key,session.id);
    project.active=null;
    project.taskView=session;
    return true;
  }
  function detach(key,session,receipts){
    if(!remove(key,session.id))return false;
    const owned=new Set(receipts.map(m=>m.study.id));
    const messages=session.messages.filter(m=>receipts.includes(m) || owned.has(m.batchNote));
    const {id,backend,effort,usage}=session;
    const costs={};
    for(const {study} of receipts)accounting?.addTaskCosts(costs,study,usage);
    for(const prop of Object.keys(session))delete session[prop];
    Object.assign(session,{id,backend,effort,messages,usage:costs,status:"idle",draft:"",pending:true,taskView:true,
      title:receipts[0].study.title || "项目任务",remoteId:null,remoteIds:[]});
    detached.set(id,session);
    return true;
  }
  let plans = new Map(), templates = [], research = {};
  let statePath = null;
  let dirty = false, journal, records, migrationNotice = "";
  const drafts = new Map();
  const changedTasks=new Set(),changedResearch=new Set(),changedSessions=new Map();
  function delta(){
    const changes={drafts:[...drafts.values()],sessions:[],messages:[],plans:[],tasks:[],research:{}};
    for(const [session,items] of changedSessions){
      const {messages}=session;
      const header=exportSession({...session,messages:[]},true);
      changes.sessions.push({...header,messages});
      for(const msg of items){
        const index=messages.indexOf(msg);
        if(index>=0)changes.messages.push({sessionId:session.id,seq:(session.historyOffset || 0)+index,body:sanitizeValue(msg,0,[])});
      }
    }
    for(const id of changedTasks){
      const row=book?.record(id);
      if(!row)continue;
      changes.tasks.push(taskRow(row));
      const plan=plans.get(row.owner+"/"+id);
      if(plan)changes.plans.push(plan);
    }
    for(const key of changedResearch)if(research[key])changes.research[key]=research[key];
    return changes;
  }
  function clearChanges(){
    drafts.clear();changedTasks.clear();changedResearch.clear();changedSessions.clear();
  }
  let debounceTimer = null;
  let queue = Promise.resolve();
  let operations = new Map(), intents = null;
  function serialize(write) {
    queue = queue.catch(() => {}).then(write);
    return queue;
  }

  // Journal actions share the same writer as drafts, snapshots and shutdown.
  function intentWriter(db) {
    const actions = new S.core.Intents(db, (edit, save) => {
      const {intent,receipt}=edit.entry;
      const {sessionId,taskId}=intent.owner;
      if(intent.kind==="model" && sessionId){
        if(!records.hasOwner(sessionId,taskId))return persist([edit]);
        if(receipt && !save){
          const session=links.get(taskId)?.session || S.store.allSessions().find(s=>s.id===sessionId);
          const task=taskId && session?.messages.find(m=>m.study?.id===taskId)?.study;
          if(accounting && session?.usage && (!taskId || task))
            return records.saveUsage(sessionId,accounting.normalize(session.usage),task,edit);
        }
      }
      return save ? persist([edit]) : db.commit(new Map(), [], [edit]);
    });
    return Object.fromEntries(["begin","update","finish","pending","lookup"].map(name=>[
      name, (...args)=>serialize(()=>actions[name](...args))
    ]));
  }

  async function persist(edits=[]) {
    if (records) await records.save(snapshot(),edits);
    else await IOUtils.writeUTF8(statePath, JSON.stringify(snapshot()), {
      tmpPath: statePath + ".tmp", flush: true
    });
    notifyCommit({full:true});
  }

  function operation(id) {
    const saved = operations.get(id);
    return saved && JSON.parse(saved);
  }

  function acceptOperation(id, receipt, prepare, rollback) {
    return serialize(async()=>{
      const existing = operation(id);
      if(existing){
        if(existing.fingerprint!==receipt.fingerprint)throw Error("请求编号已用于其他操作。");
        return false;
      }
      try {
        await prepare?.();
        const value=JSON.stringify(receipt);
        if (!journal?.operations) operations.set(id,value);
        if(statePath)await persist(journal?.operations?[{operation:id,value}]:[]);
        operations.set(id,value);
        return receipt;
      } catch(error) {
        operations.delete(id);
        rollback?.();
        throw error;
      }
    });
  }

  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function isSafeKey(key) {
    return typeof key === 'string' && key.length > 0 &&
      key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
  }

  function defineOwn(target, key, value) {
    Object.defineProperty(target, key, {
      value: value,
      enumerable: true,
      writable: true,
      configurable: true
    });
  }

  // Deep-copy JSON-safe data. Drops functions, symbols, undefined, cycles and
  // non-finite numbers so callers can never inject live objects into the store.
  function sanitizeValue(value, depth, seen) {
    if (value === null) return null;
    const type = typeof value;
    if (type === 'string' || type === 'boolean') return value;
    if (type === 'number') return Number.isFinite(value) ? value : null;
    if (type !== 'object') return undefined;
    if (depth > MAX_DEPTH) return undefined;
    if (seen.indexOf(value) !== -1) return undefined;

    let out;
    seen.push(value);
    if (Array.isArray(value)) {
      out = [];
      for (let i = 0; i < value.length; i++) {
        const item = sanitizeValue(value[i], depth + 1, seen);
        out.push(item === undefined ? null : item);
      }
    } else {
      out = {};
      const keys = Object.keys(value);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (key === '__proto__') continue;
        const item = sanitizeValue(value[key], depth + 1, seen);
        if (item !== undefined) defineOwn(out, key, item);
      }
    }
    seen.pop();
    return out;
  }

  // Messages keep all extra properties (sources, citations, ids, etc.).
  function normalizeMessage(raw) {
    if (!isPlainObject(raw)) return null;
    const message = {};
    defineOwn(message, 'role', raw.role === 'assistant' ? 'assistant' : 'user');
    defineOwn(message, 'text', typeof raw.text === 'string' ? raw.text : '');
    const keys = Object.keys(raw);
    const seen = [raw];
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === 'role' || key === 'text' || key === '__proto__') continue;
      const value = sanitizeValue(raw[key], 1, seen);
      if (value !== undefined) defineOwn(message, key, value);
    }
    if(Array.isArray(message.memoryKeys)){
      message.contextUsage ||= {keys:message.memoryKeys};
      delete message.memoryKeys;
    }
    return message;
  }

  function normalizeMessages(raw) {
    const messages = [];
    if (!Array.isArray(raw)) return messages;
    for (let i = 0; i < raw.length; i++) {
      const message = normalizeMessage(raw[i]);
      if (message) messages.push(message);
    }
    return messages;
  }

  // A background agent can still be streaming after the reader has finished.
  // A restored transcript or fork owns none of the original executions.
  function interruptTranscript(messages) {
    let changed = false;
    function stopSteps(steps) {
      if (!Array.isArray(steps)) return;
      for (const step of steps) {
        if (step?.status !== 'running') continue;
        step.status = 'stopped';
        changed = true;
      }
    }
    for (const [index, message] of messages.entries()) {
      if (message.guide?.state === 'queued' || message.guide?.state === 'sending') {
        message.guide.state = 'interrupted';
        changed = true;
      }
      if (['queued','running','writing'].includes(message.study?.state) ||
          !message.study?.state && ['排队中','暂停中','进行中','写入中','撤销中','添加原文中'].includes(message.study?.status)) {
        message.study.state = 'interrupted';
        message.study.status = '已中断';
        for(const step of message.study.stages || []){
          if(step.state==="running")step.state="waiting";
        }
        changed = true;
      }
      if(message.choice?.status==="running"){
        message.choice.status="error";
        message.text="上次操作已中断，请核对结果。";
        changed=true;
      }
      if(message.arxiv?.state==="running"){
        message.arxiv.state="error";
        message.arxiv.phase="上次导入已中断，可使用本地缓存重试。";
        changed=true;
      }
      stopSteps(message.steps);
      stopSteps(message.toolEvents);
      stopSteps(message.timeline);
      stopSteps(message.study?.timeline);
      if (Array.isArray(message.study?.activity)) {
        for (const turn of message.study.activity) { stopSteps(turn?.steps); stopSteps(turn?.timeline); }
      }
      if (message.role !== 'assistant' || !message.partial) continue;
      message.text += '\n上次回复已中断';
      message.failed = true;
      delete message.partial;
      const question = messages[index - 1];
      if (!message.local && question?.role === 'user' && !question.guide) question.failed = true;
      changed = true;
    }
    return changed;
  }

  function makeId(usedIds) {
    for (let attempt = 0; attempt < 100; attempt++) {
      idCounter = (idCounter + 1) % 0xffffff;
      const stamp = Date.now().toString(36);
      const seq = idCounter.toString(36);
      const rand = Math.floor(Math.random() * 0x7fffffff).toString(36);
      const id = 'sess_' + stamp + '_' + seq + '_' + rand;
      if (!usedIds || usedIds.indexOf(id) === -1) return id;
    }
    idCounter = (idCounter + 1) % 0xffffff;
    return 'sess_' + Date.now().toString(36) + '_' + idCounter.toString(36) + '_x';
  }

  // Whitelisted session shape: unknown persisted fields (credentials, config,
  // live state, etc.) are always dropped.
  function normalizeSession(raw, usedIds, recovered) {
    if (!isPlainObject(raw)) return null;

    let id = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : null;
    if (!id || usedIds.indexOf(id) !== -1) id = makeId(usedIds);
    usedIds.push(id);

    let title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!title) title = DEFAULT_TITLE;

    const backend = BACKENDS.indexOf(raw.backend) !== -1 ? raw.backend : 'chat';
    const messages = normalizeMessages(raw.messages);
    const usage = accounting?.normalize(raw.usage);
    const archived = raw.archived === true;

    let status = STATUSES.indexOf(raw.status) !== -1 ? raw.status : 'idle';
    if (interruptTranscript(messages) || status === 'running') recovered.count += 1;
    if (status === 'running') status = 'stopped';

    const draft = typeof raw.draft === 'string' ? raw.draft : '';
    const effort = EFFORTS.indexOf(raw.effort) !== -1 ? raw.effort : 'default';
    const remoteId = typeof raw.remoteId === 'string' && raw.remoteId.length > 0 ?
      raw.remoteId : null;

    return {
      id: id,
      title: title,
      backend: backend,
      messages: messages,
      ...(raw.historyOffset>0?{historyOffset:raw.historyOffset}:{}),
      ...(usage && Object.keys(usage).length?{usage}:{}),
      ...(Array.isArray(raw.documentQueue)?{documentQueue:raw.documentQueue}:{}),
      ...(isPlainObject(raw.documentPlan)?{documentPlan:raw.documentPlan}:{}),
      ...(raw.papers?.length?{papers:S.papers.normalize(raw.papers)}:{}),
      archived: archived,
      status: status,
      draft: draft,
      effort: effort,
      endpoint: typeof raw.endpoint === "string" ? raw.endpoint : null,
      remoteIds: Array.isArray(raw.remoteIds) ? raw.remoteIds.filter(id=>typeof id==="string") : [],
      ...(remoteId && Array.isArray(raw.remoteKeys)?{remoteKeys:[...raw.remoteKeys]}:{}),
      remoteId: remoteId
    };
  }

  function normalizeProject(raw, usedIds, recovered) {
    const sessions = [];
    if (isPlainObject(raw) && Array.isArray(raw.sessions)) {
      for (let i = 0; i < raw.sessions.length; i++) {
        const session = normalizeSession(raw.sessions[i], usedIds, recovered);
        if (session) sessions.push(session);
      }
    }

    let active = null;
    if (isPlainObject(raw) && typeof raw.active === 'string') {
      for (let i = 0; i < sessions.length; i++) {
        if (sessions[i].id === raw.active && !sessions[i].archived) {
          active = raw.active;
          break;
        }
      }
    }
    // A draft can remain open while older conversations are still available.
    let composer = null;
    if (isPlainObject(raw.composer) && BACKENDS.includes(raw.composer.backend)) {
      composer = blank(raw.composer.backend, raw.composer.effort, usedIds);
      usedIds.push(composer.id);
      if (EFFORTS.includes(raw.composer.effort)) composer.effort = raw.composer.effort;
      if(raw.composer.papers?.length)composer.papers=S.papers.normalize(raw.composer.papers);
      if (typeof raw.composer.draft === "string") composer.draft = raw.composer.draft;
    }
    if (active === null && !(composer && raw.active === null)) {
      for (let i = 0; i < sessions.length; i++) {
        if (!sessions[i].archived) {
          active = sessions[i].id;
          break;
        }
      }
    }
    // 0.5.0 eagerly created a blank conversation when opening the sidebar.
    const empty = sessions.find(s => s.id === active && !s.messages.length &&
      !s.usage && !s.remoteId && !s.endpoint && s.title === DEFAULT_TITLE && s.status === "idle");
    if (empty && !composer) {
      sessions.splice(sessions.indexOf(empty), 1);
      composer = {...empty, pending:true};
      active = null;
    }
    return { sessions, active, composer };
  }

  function normalizeLoaded(raw, recovered) {
    const result = new Map();
    const source = raw.projects;
    const usedIds = [];
    const keys = Object.keys(source);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!isSafeKey(key) || !isPlainObject(source[key])) continue;
      result.set(key, normalizeProject(source[key], usedIds, recovered));
    }
    return result;
  }

  function exportSession(session, persist=false) {
    return {
      id: session.id,
      ...(session.historyOffset?{historyOffset:session.historyOffset}:{}),
      title: session.title,
      backend: session.backend,
      messages: sanitizeValue(persist ? session.messages.map(m=>{
        if(!m.taskRef || m.taskRef.readOnly)return m;
        const {study,...link}=m;
        return link;
      }) : session.messages, 0, []),
      ...(accounting && session.usage?{usage:accounting.normalize(session.usage)}:{}),
      ...(session.papers?.length?{papers:S.papers.normalize(session.papers)}:{}),
      ...(persist && session.documentQueue?.length?{documentQueue:sanitizeValue(session.documentQueue,0,[])}:{}),
      ...(persist && session.documentPlan?{documentPlan:sanitizeValue(session.documentPlan,0,[])}:{}),
      archived: session.archived,
      status: session.status,
      draft: session.draft,
      effort: session.effort,
      endpoint: session.endpoint ?? null,
      remoteIds: [...(session.remoteIds || [])],
      ...(session.remoteId && session.remoteKeys?{remoteKeys:[...session.remoteKeys]}:{}),
      remoteId: session.remoteId
    };
  }

  function snapshot() {
    const projectsOut = {};
    projects.forEach(function (project, key) {
      const sessionsOut = [];
      for (let i = 0; i < project.sessions.length; i++) {
        sessionsOut.push(exportSession(project.sessions[i],true));
      }
      const saved = { sessions: sessionsOut, active: project.active };
      if (project.composer) {
        const {backend,effort,draft} = project.composer;
        saved.composer = {backend,effort,draft};
        if(project.composer.papers?.length)saved.composer.papers=S.papers.normalize(project.composer.papers);
      }
      defineOwn(projectsOut, key, saved);
    });
    const records = Array.from(plans.values());
    return { version: VERSION, projects: projectsOut,
      ...(migration?{migration}:{}),
      ...(book?{tasks:[...book.records()].map(taskRow)}:{}),
      ...(!journal?.operations && operations.size ? {operations:[...operations]} : {}),
      ...(Object.keys(research).length ? {research} : {}),
      ...(book ? {taskSchema:1} : {}), ...(templates.length ? {templates} : {}), ...(records.length ? {plans:records} : {}) };
  }

  // Capture before awaiting I/O. Any intervening edit belongs to the next
  // commit. A rejected transaction retries from live state, never a stale delta.
  function flush() {
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = null;
    return serialize(async () => {
      if ((!dirty && !drafts.size && !changedTasks.size && !changedSessions.size && !changedResearch.size) || !statePath) return;
      const partial = !dirty && records;
      const edits = partial && delta();
      clearChanges();
      dirty = false;
      try {
        if (partial && await records.commit(edits)){
          notifyCommit({full:false,tasks:edits.tasks.map(row=>row.id),
            sessions:edits.sessions.map(row=>row.id),collections:Object.keys(edits.research)});
          return;
        }
        await persist();
      } catch (err) {
        dirty = true;
        throw err;
      }
    });
  }

  async function close() {
    try { await flush(); }
    finally {
      const db = journal;
      statePath = null;
      journal = records = intents = null;
      await db?.close();
    }
  }

  function touchDraft(project, session) {
    if(session.taskView){
      for(const m of session.messages)if(m.study)touch({task:m.study.id});
      return;
    }
    const id = session.pending ? null : session.id;
    drafts.set(JSON.stringify([project,id]),{project,id,text:session.draft});
    schedule();
  }

  // Structural edits use a snapshot. Streamed answers, task events and
  // research edits only encode the affected rows when this writer runs.
  function touch(change) {
    const {task,session,messages=[],collection}=change || {};
    if(session && !session.pending){
      if(!changedSessions.has(session))changedSessions.set(session,new Set());
      for(const m of messages)changedSessions.get(session).add(m);
    }else if(task && book?.record(task))changedTasks.add(task);
    else if(collection && Object.hasOwn(research,collection))changedResearch.add(collection);
    else dirty=true;
    schedule();
  }

  function schedule() {
    if (debounceTimer === null) {
      const save = () => flush().catch(error => {
        if (typeof globalThis.Zotero?.logError === 'function') Zotero.logError(error);
        else console.error(error);
      });
      if (typeof setTimeout === 'function' && typeof clearTimeout === 'function')
        debounceTimer = setTimeout(save, DEBOUNCE_MS);
      else save();
    }
  }

  async function init(path, database) {
    if (statePath) await flush();
    // Disarm writes even when re-opening the same file. A read or schema
    // failure must never let a later touch overwrite the damaged source.
    statePath = null;
    if (typeof IOUtils === 'undefined' || !IOUtils ||
        ['exists', 'readUTF8', 'writeUTF8'].some(name => typeof IOUtils[name] !== 'function')) {
      throw new Error('会话文件读写接口不可用，已停止写入。');
    }
    if (database) {
      journal = database;
      records = new S.core.Records(database);
    }
    clearChanges();
    const legacy = await IOUtils.exists(path);
    const digest = records && legacy ? await IOUtils.computeHexDigest(path,"sha256") : null;
    const opened = await records?.open(digest,{paged:true});
    migrationChanges=[];
    const loaded = !!opened?.state || legacy;
    migrationNotice = opened?.changed ? "旧版会话文件已发生变化。当前使用 3.0 数据库，两边的改动已分别保留，未自动合并。" : "";
    let raw = opened?.state || {version: VERSION, projects: {}};
    if (!opened?.state && legacy) {
      const text = await IOUtils.readUTF8(path);
      try { raw = JSON.parse(text); }
      catch { throw new Error('无法解析会话文件，已保留原文件并停止写入。'); }
    }
    if (raw?.version !== VERSION || !isPlainObject(raw.projects)) {
      throw new Error("无法识别会话文件，已停止写入。");
    }
    operations = journal?.operations ? await journal.operations() : new Map(raw.operations || []);
    intents = journal?.lookup ? intentWriter(journal) : null;
    const recovered = { count: 0 };
    if(records && legacy && !opened.state)records.importLegacy(raw);
    if(records && legacy && opened.changed){
      try{
        migrationChanges=await records.compareLegacy(JSON.parse(await IOUtils.readUTF8(path)));
      }catch{
        // A stale or damaged legacy file must never replace a working private database.
        migrationNotice+=" 旧版文件无法对账，请检查原文件。";
      }
    }
    if(S.core?.migrateTasks)raw=S.core.migrateTasks(raw);
    migration=raw.migration;
    if(migration?.issues?.length)migrationNotice=[migrationNotice,...migration.issues].filter(Boolean).join(" ");
    projects = normalizeLoaded(raw, recovered);
    loadTasks(raw,recovered);
    research = isPlainObject(raw.research) ? raw.research : {};
    // Legacy requests lack a reliable binding to the actual selection. Reserve
    // their numbers without treating an absent digest as permission to replay.
    const imported=[];
    function importReceipt(id,value){
      if(operations.has(id))return;
      operations.set(id,value);
      imported.push({operation:id,value});
    }
    if(journal?.operations && !opened.state)
      for(const [id,value] of raw.operations || [])importReceipt(id,value);
    function reserve(origin,requestId){
      if(!requestId)return;
      const id="operation/"+JSON.stringify([origin,requestId]);
      importReceipt(id,JSON.stringify({fingerprint:"",value:{operationId:id}}));
    }
    for(const project of projects.values())for(const session of project.sessions){
      for(const {study} of session.messages){
        if(!study || study.forkOwner)continue;
        reserve(session.id,study.templateRequest);
        const request=study.requestId;
        if(typeof request==="string" && request.includes("/")){
          const split=request.indexOf("/");
          reserve(request.slice(0,split),request.slice(split+1));
        }
      }
    }
    for(const group of research.batches?.groups || [])reserve(["library",group.library],group.request);
    templates = Array.isArray(raw.templates) ? raw.templates.filter(t=>t && typeof t.id==="string") : [];
    plans = new Map();
    for (const plan of Array.isArray(raw.plans) ? raw.plans : []) {
      if (!isPlainObject(plan) || !plan.owner || !plan.id || !Array.isArray(plan.phases) ||
          !Array.isArray(plan.events) || !Array.isArray(plan.runs) || !Number.isSafeInteger(plan.seq)) continue;
      try { S.core?.planGraph?.validate(plan.phases); } catch { continue; }
      plans.set(plan.owner + "/" + plan.id, plan);
    }
    dirty = !journal?.operations && imported.length>0;
    if(!records && book && loaded && !raw.taskSchema && IOUtils.copy && !await IOUtils.exists(path+".pre-plans")){
      await IOUtils.copy(path,path+".pre-plans",{noOverwrite:true});
    }
    for(const restore of restoring)await restore({projects,detached});
    if (records && !opened.state) {
      if (legacy && digest !== await IOUtils.computeHexDigest(path,"sha256"))
        throw Error("导入时旧会话文件已变更，请重新启动。");
      const first = snapshot();
      const omitted = (raw.plans?.length || 0) - (first.plans?.length || 0);
      if (omitted > 0) migrationNotice = omitted+" 条孤立或不兼容计划仍保存在旧文件中。";
      await records.save(first,journal.operations?imported:[]);
      dirty = false;
    }else if(journal?.operations && imported.length)await journal.commit(new Map(),[],imported);
    for(const listener of openedListeners)await listener({intents});
    statePath = path;
    if (recovered.count || dirty) touch();
    return {loaded, recovered: recovered.count};
  }

  function project(key) {
    if (!isSafeKey(key)) return { sessions: [], active: null };
    const entry = projects.get(key);
    if (!entry) return { sessions: [], active: null };

    const sessions = [];
    for (let i = 0; i < entry.sessions.length; i++) {
      sessions.push(exportSession(entry.sessions[i]));
    }
    let active = entry.active;
    if (active !== null && findSession(entry, active) === null) active = null;
    return { sessions: sessions, active: active };
  }

  function findSession(entry, id) {
    if (!entry || typeof id !== 'string' || id.length === 0) return null;
    for (let i = 0; i < entry.sessions.length; i++) {
      if (entry.sessions[i].id === id) return entry.sessions[i];
    }
    return null;
  }

  function sessionIndex(entry, id) {
    if (!entry || typeof id !== 'string' || id.length === 0) return -1;
    for (let i = 0; i < entry.sessions.length; i++) {
      if (entry.sessions[i].id === id) return i;
    }
    return -1;
  }

  function ensureProject(key) {
    if (!isSafeKey(key)) return null;
    let entry = projects.get(key);
    if (!entry) {
      entry = { sessions: [], active: null };
      projects.set(key, entry);
    }
    return entry;
  }

  function firstActiveId(entry) {
    for (let i = 0; i < entry.sessions.length; i++) {
      if (!entry.sessions[i].archived) return entry.sessions[i].id;
    }
    return null;
  }

  function collectIds() {
    const ids = [];
    projects.forEach(function (entry) {
      if (entry.composer) ids.push(entry.composer.id);
      for (let i = 0; i < entry.sessions.length; i++) {
        ids.push(entry.sessions[i].id);
      }
    });
    return ids;
  }

  function blank(backend, effort, usedIds) {
    return {id:makeId(usedIds), pending:true, title:DEFAULT_TITLE, backend, messages:[],
      archived:false, status:"idle", draft:"", remoteId:null,
      effort:backend==="opencode" && EFFORTS.includes(effort) ? effort : "default"};
  }

  function compose(key, backend, effort) {
    if (!BACKENDS.includes(backend)) return null;
    const entry=ensureProject(key);
    if (!entry) return null;
    delete entry.taskView;
    const draft=entry.composer ||= blank(backend,effort,collectIds());
    if (draft.backend!==backend) {
      draft.backend=backend;
      draft.effort=backend==="opencode" && EFFORTS.includes(effort) ? effort : "default";
    }
    entry.active=null;
    return draft;
  }

  // Preserve object identity for callbacks, across views and the first send.
  function promote(key, draft) {
    const entry=projects.get(key);
    if(entry?.taskView===draft && detached.get(draft.id)===draft){
      delete entry.taskView;
      delete draft.taskView;
      delete draft.pending;
      detached.delete(draft.id);
      entry.sessions.unshift(draft);
      entry.active=draft.id;
      touch();
      return;
    }
    if (!entry || entry.active!==null || entry.composer!==draft) throw new Error("当前草稿已切换。");
    delete draft.pending;
    entry.composer=null;
    entry.sessions.unshift(draft);
    entry.active=draft.id;
    touch();
  }

  // Reserve an identity for the task without publishing a conversation while
  // its request is still waiting for the writer.
  function stageSession(key, backend, effort, activate=true) {
    if (!isSafeKey(key)) return null;
    if (backend !== 'chat' && backend !== 'opencode') return null;
    const entry = ensureProject(key);
    if (!entry) return null;

    const session = blank(backend,effort,collectIds());
    if (EFFORTS.includes(effort)) session.effort = effort;
    delete session.pending;
    const previous = entry.active, composer = entry.composer;
    return {
      session,
      apply() {
        entry.sessions.unshift(session);
        if (activate && entry.active===previous && entry.composer===composer) entry.active=session.id;
      },
      rollback() {
        const index=entry.sessions.indexOf(session);
        if(index<0 || session.messages.length || session.draft)return;
        entry.sessions.splice(index,1);
        if(entry.active===session.id)entry.active=previous;
      }
    };
  }

  function createLive(key, backend, effort, activate=true) {
    const staged=stageSession(key,backend,effort,activate);
    if(!staged)return null;
    staged.apply();
    touch();
    return staged.session;
  }

  function create(key, backend, effort) {
    const session = createLive(key, backend, effort);
    return session && exportSession(session);
  }

  function select(key, id) {
    if (!isSafeKey(key)) return false;
    const entry = projects.get(key);
    if (!entry) return false;
    const session = findSession(entry, id);
    if (!session || session.archived) return false;
    delete entry.taskView;
    if (entry.active === id) return true;
    entry.active = id;
    touch();
    return true;
  }

  function rename(key, id, title) {
    if (!isSafeKey(key)) return false;
    const entry = projects.get(key);
    if (!entry) return false;
    const session = findSession(entry, id);
    if (!session) return false;
    if (session.status === 'running') return false;
    if (typeof title !== 'string') return false;
    const nextTitle = title.trim();
    if (!nextTitle) return false;
    if (session.title === nextTitle) return true;
    session.title = nextTitle;
    touch();
    return true;
  }

  function archive(key, id, flag) {
    if (!isSafeKey(key)) return false;
    const entry = projects.get(key);
    if (!entry) return false;
    const session = findSession(entry, id);
    if (!session) return false;
    if (session.status === 'running') return false;

    const nextArchived = !!flag;
    if (session.archived === nextArchived) return true;
    session.archived = nextArchived;

    if (nextArchived) {
      if (entry.active === id) entry.active = firstActiveId(entry);
    } else if (entry.active === null) {
      entry.active = id;
    }
    touch();
    return true;
  }

  function remove(key, id) {
    if (!isSafeKey(key)) return false;
    const entry = projects.get(key);
    if (!entry) return false;
    const index = sessionIndex(entry, id);
    if (index === -1) return false;
    const session = entry.sessions[index];
    if (session.status === 'running') return false;

    entry.sessions.splice(index, 1);
    if (entry.active === id) entry.active = firstActiveId(entry);
    touch();
    return true;
  }

  // Reading for inference/export must not change the page the reader sees.
  // Serialize concurrent scroll requests and reject responses from an old DB.
  function earlier(session,{all=false,prepend=false,current}={}) {
    const source=records;
    return serialize(async()=>{
      if(!source || source!==records || !session.historyOffset)return [];
      let before=session.historyOffset;
      const pages=[];
      do{
        const rows=await source.messages(session.id,before,all?500:50);
        if(!rows.length || rows[0].seq+rows.length!==before)throw Error("本地历史记录有缺失，请检查数据库。");
        if(source!==records || current && !current())return [];
        const messages=normalizeMessages(rows.map(row=>row.body));
        if(messages.length!==rows.length)throw Error("无法读取早期对话。");
        pages.push(messages);
        before=rows[0].seq;
      }while(all && before);
      const prefix=pages.reverse().flat();
      if(prepend){
        session.messages=prefix.concat(session.messages);
        session.historyOffset=before;
      }
      return prefix;
    });
  }

  function fork(key, id, messageIndex, beforeAnswer=false) {
    if (!isSafeKey(key)) return null;
    const entry = projects.get(key);
    if (!entry) return null;
    const source = findSession(entry, id);
    if (!source) return null;
    if (source.status === 'running') return null;
    if (typeof messageIndex !== 'number' || !Number.isInteger(messageIndex)) return null;
    if (messageIndex < 0 || messageIndex >= source.messages.length) return null;

    const target = source.messages[messageIndex];
    if (!target || target.role !== 'assistant' || target.study) return null;
    if(beforeAnswer ? source.messages[messageIndex-1]?.role!=="user" : target.failed || target.partial)return null;

    const messages = [];
    for (let i = 0; i <= messageIndex-(beforeAnswer?1:0); i++) {
      messages.push(sanitizeValue(source.messages[i], 0, []));
    }
    interruptTranscript(messages);
    for(const m of messages){
      if(m.choice)delete m.choice.undo;
      if(m.study?.id && book){
        m.study.forkOwner ||= source.id;
        const current=m.taskRef?.snapshot || plans.get(source.id+"/"+m.study.id);
        m.taskRef={taskId:m.study.id,readOnly:true,revisionId:m.study.edition};
        if(current)m.taskRef.snapshot={...sanitizeValue(current,0,[]),readOnly:true};
      }
      if(m.editionRef)m.editionRef.forkOwner=m.editionRef.forkOwner || source.id;
    }

    const newId = makeId(collectIds());
    const forked = {
      id: newId,
      title: '分叉 · ' + source.title,
      ...(source.papers?.length?{papers:S.papers.normalize(source.papers)}:{}),
      backend: source.backend,
      messages: messages,
      archived: false,
      status: 'idle',
      draft: '',
      effort: source.effort,
      endpoint: source.endpoint,
      remoteId: null
    };
    entry.sessions.unshift(forked);
    entry.active = newId;
    touch();
    return exportSession(forked);
  }

  S.store = {
    book, registerTask, removeTask, detach, openTask, taskEntries,
    installAccounting(adapter){accounting=adapter;},
    onRestore:fn=>listen(restoring,fn),
    onOpen:fn=>listen(openedListeners,fn),
    onCommit:fn=>listen(committed,fn),
    hasTasks:key=>!!book && !book.records(key).next().done,
    taskEntry(id,key) {
      if(key!==undefined && book?.record(id)?.projectId!==key)return;
      return links.get(id);
    },
    taskOwners:()=>[...S.store.allSessions(),...detached.values()],
    init, close, touchDraft, operation, acceptOperation,
    get intents(){return intents;},
    readPersisted: () => records.read(),
    earlier,
    get migrationChanges() {return migrationChanges;},
    get migrationNotice() {return migrationNotice;},
    research(key) {
      if (!isSafeKey(key) || Object.hasOwn(Object.prototype,key)) throw Error('研究数据键无效');
      if (!isPlainObject(research[key])) research[key] = {};
      return research[key];
    },
    plans: () => plans, templates: () => templates,
    project: project,
    // The controller needs stable references during streaming.
    liveProject: ensureProject,
    entries: () => projects.entries(),
    allSessions: () => Array.from(projects.values()).flatMap(p=>p.sessions),
    compose, promote, createLive, stageSession,
    create: create,
    select: select,
    rename: rename,
    archive: archive,
    remove: remove,
    fork: fork,
    touch: touch,
    flush: flush
  };
})(Scholar);
