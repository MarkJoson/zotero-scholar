const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const S={};
new Function("Scholar",fs.readFileSync("plugin/src/repair-policy.js","utf8"))(S);
const plan=(issues,opts)=>S.repairPlan({pdfReady:true,issues},opts);

test("A01: raw severity, wording and volume are never a reason to pay for repair",()=>{
  const issues=Array.from({length:200},()=>({kind:"numeric_change",severity:"warning"}));
  for(const kind of ["overflow","vertical_overflow","page_change","body_loss","image_loss","untranslated","float_queue"])
    issues.push({kind,severity:"error",message:"页面几乎全白，仅有页码或无正文。"});
  assert.equal(plan(issues).start,false);
  assert.equal(plan([{kind:"audit"}]).reason,"页面未验证");
});
test("A02–06: distinguish verified damage from plausible layout and content warnings",()=>{
  for(const kind of ["layout_gap","image_overlap","caption_gap","page_overflow","text_overlap","untranslated_segment",
    "numbering","body_loss","glyphs","references","blank_page","sparse_cover"]){
    const warning={kind,confirmed:true,severity:"warning"};
    assert.deepEqual(plan([warning]).targets,[warning]);
    assert.equal(plan([warning]).start,true,kind);
    assert.equal(plan([{kind,confirmed:false,severity:"error"}]).start,false,kind);
  }
  for(const kind of ["blank_page","blank_cover","inline_fallback","unresolved_reference"])
    assert.equal(plan([{kind,severity:"error"}]).start,true);
  assert.equal(plan([{kind:"blank_page"}],{source:true}).start,false);
  for(const report of [{pdfReady:false},{error:"failure"},{unresolved:true},{missingGlyphs:3}])
    assert.equal(S.repairPlan(report,{source:true}).start,true);
});
test("A07–08: opt-out, manual intervention and intentional continuation are separate",()=>{
  assert.equal(plan([]).start,false);
  assert.equal(plan([],{manual:true}).start,true);
  assert.equal(plan([],{continueRepair:true}).start,true);
  assert.equal(plan([{kind:"blank_page"}],{enabled:false,manual:true}).start,false);
});

test("page-only warnings share a line, retaining navigable pages and separate source samples",()=>{
  const warning={kind:"untranslated",severity:"warning",message:"检测到连续英文。"};
  const sample={...warning,page:5,id:"paragraph",pair:{source:"sentence"}};
  const issues=[{...warning,page:2},{...warning,page:5},sample,{...warning,page:2}];
  const before=structuredClone(issues);
  const rows=S.reportRows(issues);
  assert.deepEqual(rows.map(r=>r.pages),[[2,5],undefined]);
  assert.equal(rows[1],sample);
  assert.deepEqual(issues,before);
  assert.equal(plan(issues).start,false);
});
