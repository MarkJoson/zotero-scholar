const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")

const S = {}
for (const name of ["study", "translator"]) {
  new Function("Scholar",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S)
}

const sources = ["Landing", "The robot", "moves", "forward", "Training"]
const rows = sources.map((text,i)=>({id:"local-"+i,text}))
const merged = [
  {id:"local-0",text:sources[0],parts:["local-0"]},
  {id:"local-1",text:"The robot [[1]] moves [[2]] forward",parts:["local-1","local-2","local-3"]},
  {id:"local-4",text:sources[4],parts:["local-4"]}
]
const answer = (id,text)=>({id,text})
const landing = answer("1","着陆")
const training = answer("5","训练")

// Script the exact requests as well as the responses. Resending a correct
// neighbor, leaking a compiler ID or binding a result by position fails here.
function scenario(steps, input=rows, units=null) {
  const job = {win:{AbortController},signal:new AbortController().signal,config:{},opts:{mode:"tex"},update(){}}
  let i = 0
  const run = async()=>{
    const result = await S.translateRows(job,input,units,null,async(task,system,payload,role,session,signal)=>{
      assert.equal(task,job)
      assert.equal(role,"full")
      assert.equal(session,null)
      assert.equal(signal.aborted,false)
      assert.ok(i < steps.length,"unexpected request after "+i+" calls")
      const [ids,reply,direct=false] = steps[i++]
      assert.deepEqual(payload.map(p=>p.id),ids.split(" "))
      for (const item of payload) {
        const source = input[Number(item.id)-1]
        const unit = units?.find(u=>u.parts[0]===source.id)
        assert.ok(item.text===source.text || item.text===unit?.text)
        assert.deepEqual(Object.keys(item).sort(),["id","text"])
      }
      if (direct) assert.match(system,/仅输出译文纯文本/)
      return typeof reply==="string" ? reply : JSON.stringify(reply)
    })
    assert.equal(i,steps.length)
    assert.deepEqual([...result.keys()],input.map(row=>row.id))
    return [...result.values()]
  }
  return run()
}

test("乱序、数字编号、值相同的重复项与额外编号可按原文位置复原",async()=>{
  const reply = {translations:[training,answer(4,"前进"),answer(3,"移动"),answer(" 2 ","机器人"),
    answer(1," 着陆 "),landing,answer(42,"多余项"),null]}
  const result = await scenario([["1 2 3 4 5","```json\n"+JSON.stringify(reply)+"\n```"]])
  assert.deepEqual(result,["着陆","机器人","移动","前进","训练"])
})

test("同号响应冲突时仅重发冲突项，不能静默选择第一条或最后一条",async()=>{
  const result = await scenario([
    ["1 2 5",[training,answer(2,"错误"),landing,answer("2","不同译文"),answer(2,"错误")]],
    ["2",answer(2,"机器人[[1]]移动[[2]]向前")]
  ],rows,merged)
  assert.deepEqual(result,["着陆","机器人","移动","向前","训练"])
})

test("混合空白、非字符串和无效编号时保留成功项，不按数组位置错配",async()=>{
  const result = await scenario([
    ["1 2 3 4 5",[answer("1","\n "),answer("2",null),answer(3,"移动"),answer(true,"无效"),
      answer("04","错号"),answer(4.1,"错号"),answer("4",{}),training]],
    ["1 2 4",{results:[answer(4,"向前"),landing,answer("2","机器人")]}]
  ])
  assert.deepEqual(result,["着陆","机器人","移动","向前","训练"])
})

test("截断的 JSON 数组保留完整对象，转义引号和花括号不切断译文",async()=>{
  const text = '着陆时显示 {"模式":"A"}'
  const truncated = '['+JSON.stringify(answer(1,text))+',{"id":2,"text":"机器人"},{"id":3,"text":"未完'
  const result = await scenario([
    ["1 2 3 4 5",truncated],
    ["3 4 5",{data:[answer("3","移动"),answer(4,"向前"),training]}]
  ])
  assert.deepEqual(result,[text,"机器人","移动","向前","训练"])
})

for(const malformed of [
  "机器人向前","机器人[[2]]移动[[1]]向前","机器人[[1]]移动[[1]]向前",
  "机器人[[1]] [[2]]向前","机器人[[1]]移动[[2]]向前[[3]]额外"
]) {
  test("合并单元边界损坏时直接拆成原片段，只补一次："+malformed,async()=>{
    const result = await scenario([
      ["1 2 5",[landing,answer("2",malformed),training]],
      ["2 3 4",[answer(4,"向前"),answer("2","机器人"),answer("3","移动")]]
    ],rows,merged)
    assert.deepEqual(result,["着陆","机器人","移动","向前","训练"])
  })
}

test("整批损坏时分小批补一次，仍缺号就指出缺口",async()=>{
  await assert.rejects(scenario([
    ["1 2 3 4 5","网关返回了无效文本"],
    ["1 2 3",[landing,answer(2,"机器人"),answer(3,"移动")]],
    ["4 5",[training,answer(123,"错号")]]
  ]),/第 1 批第 4 号/)
})

test("数字不匹配交给本地审查，翻译服务只请求一次",async()=>{
  const input=[rows[0],{id:"local-1",text:"Tested over 42 trials."}]
  const result=await scenario([
    ["1 2",[landing,answer(2,"进行 43 次测试。")]]
  ],input)
  assert.deepEqual(result,["着陆","进行 43 次测试。"])
})

test("纯文本兜底仍收到错号 JSON 时明确报告批次和编号，绝不回填 JSON",async()=>{
  await assert.rejects(scenario([
    ["1 2",[landing]],["2",answer(99,"错误译文"),true]
  ],rows.slice(0,2)),/第 1 批第 2 号/)
})

test("清洗后只有空白的控制字符不算译文",async()=>{
  const result=await scenario([
    ["1 2",[landing,answer(2,"\u0000\u0007")]],
    ["2",[answer(2,"机器人")]]
  ],rows.slice(0,2))
  assert.deepEqual(result,["着陆","机器人"])
})

test("单段不能凭空出现占位符，即使标号和原文数字相同",async()=>{
  const input=[rows[0],{id:"local-1",text:"See Figure 1."}]
  const result=await scenario([
    ["1 2",[landing,answer("2","见图 [[ 1 ]]。")]],
    ["2",[answer("2","见图 1。")]]
  ],input)
  assert.deepEqual(result,["着陆","见图 1。"])
})

function fallback(raw) {
  return scenario([["1",[]],["1",raw,true]],rows.slice(0,1))
}

test("最终兜底可读取单独的 JSON 字符串，也允许方括号开头的正常文本",async()=>{
  assert.deepEqual(await fallback('"着陆"'),["着陆"])
  assert.deepEqual(await fallback("[摘要]着陆"),["[摘要]着陆"])
})

test("最终兜底不能把空值、元数据或截断的 JSON 对象当成正文",async()=>{
  for (const raw of ["null","false","{}","[]",'[{"id":"1","text":"着陆']) {
    await assert.rejects(fallback(raw),/第 1 批第 1 号/)
  }
})

test("中文数字表达方式变化不触发重译",async()=>{
  const input=[{id:"local-0",text:"Tested over 42 trials."}]
  const result=await scenario([
    ["1",[answer(1,"测了四十二次。")]]
  ],input)
  assert.deepEqual(result,["测了四十二次。"])
})

test("中文调序跨过行内引用，且占位符变全角时在本机还原",async()=>{
  const source=[{id:"x",text:"After 3 tests, as shown in Fig."},{id:"y",text:", we compare 4 policies."}]
  const combined=[{id:"x",parts:["x","y"],text:source[0].text+" [[1]] "+source[1].text}]
  const result=await scenario([["1",[answer(1,"如图［［１］］所示，测试 3 次后比较了 4 个策略。")]]],source,combined)
  assert.deepEqual(result,["如图","所示，测试 3 次后比较了 4 个策略。"])
})
