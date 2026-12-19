const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")

function fixture() {
  const Scholar = {}, entries = new Map()
  const logins = {
    findLogins(origin, form, realm) {
      assert.deepEqual([origin, form, realm], ["chrome://zotero-scholar", null, "Scholar API Key"])
      return [...entries.values()]
    },
    async addLoginAsync(item) {
      if (item.password === "fixture-rejected") throw Error(item.password)
      assert.ok(!entries.has(item.username))
      entries.set(item.username, item)
      return item
    },
    modifyLogin(old, next) {
      assert.equal(entries.get(old.username).password, old.password)
      entries.set(next.username, next)
    },
    removeLogin(item) { assert.ok(entries.delete(item.username)) }
  }
  const Components = { interfaces:{}, classes:{
    "@mozilla.org/login-manager/loginInfo;1":{createInstance:()=>({
      init(origin, form, realm, username, password) {Object.assign(this, {username,password})}
    })}
  }}
  vm.runInNewContext(fs.readFileSync("plugin/src/credentials.js","utf8"),{Scholar,Services:{logins},Components})
  const endpoints = ["one","two"].map(id=>({id, url:"https://example.invalid/v1", keyUsed:true}))
  return { ...Scholar.credentials, entries, logins, endpoints }
}

test("same URL, different endpoints and paths never borrow credentials", async()=>{
  const {edit, read, endpoints, entries} = fixture()
  const [a,b] = endpoints
  const draft = edit(endpoints)
  draft.values.set(a.id,"first").set(b.id,"second")
  await draft.save(endpoints,()=>{})
  assert.deepEqual([...read(endpoints).values.values()],["first","second"])
  assert.equal(read([{...a,url:a.url+"/other"}]).values.size,0)
  await edit(endpoints).save([b],()=>{})
  assert.equal(entries.size,1)
  assert.equal(read([b]).values.get(b.id),"second")
})

test("failed second credential rolls back the first and never discloses the error payload",async()=>{
  const {edit,read,endpoints} = fixture()
  let saved = false
  const draft = edit(endpoints)
  draft.values.set("one","first").set("two","fixture-rejected")
  await assert.rejects(draft.save(endpoints,()=>{saved=true}),e=>!e.message.includes("fixture-rejected"))
  assert.equal(saved,false)
  assert.equal(read(endpoints).values.size,0)
})

test("locked manager and stale settings cannot erase a newer credential",async()=>{
  const {edit,read,endpoints,logins} = fixture()
  const draft=edit(endpoints)
  draft.values.set("one","first")
  await draft.save(endpoints,()=>{})
  const stale=edit(endpoints), fresh=edit(endpoints)
  fresh.values.set("one","second")
  await fresh.save(endpoints,()=>{})
  let saved=false
  await assert.rejects(stale.save([],()=>{saved=true}))
  assert.equal(read(endpoints).values.get("one"),"second")
  logins.findLogins=()=>{throw Error("locked")}
  const locked=edit(endpoints)
  assert.equal(locked.unavailable,true)
  await assert.rejects(locked.save([],()=>{saved=true}),/解锁/)
  assert.equal(saved,false)
})
