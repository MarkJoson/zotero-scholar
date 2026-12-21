"""Linux host smoke test with an isolated profile, application copy and Xvfb display."""
import json
import io
import tarfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from zipfile import ZipFile

# Optional replay with the original source and a reviewed translation dictionary.
paper = os.environ.get("SCHOLAR_TEST_2401")
translations = json.loads((Path(paper)/"zh.json").read_text()) if paper else {}

# Optional reviewed answers for the mock repair model only. Never use them
# for the first pass, which deliberately preserves defects in the old cache.
corrections = os.environ.get("SCHOLAR_TEST_CORRECTIONS")
reviewed = json.loads(Path(corrections).read_text()) if corrections else {}

class PaperReplay:
    """Serve reviewed translations without depending on request ordering."""
    def __init__(self, root, work):
        prepared = json.loads(subprocess.check_output(
            [sys.executable, "-B", root/"plugin/latex.py", "prepare", work], timeout=60))
        if reviewed:
            assert any("Using versatile policies for walking" in row["text"] for row in prepared["segments"]), (
                "2401 Remark prose was silently excluded by the extractor"
            )
        # Encode the local reference pairs in the same notation the service sees.
        pairs = [[r["text"], translations[r["id"]]] for r in prepared["segments"]]
        encoded = subprocess.check_output(["node", "-e", """
const S={},fs=require("node:fs");
new Function("Scholar",fs.readFileSync(process.argv[1],"utf8"))(S);
const pairs=JSON.parse(fs.readFileSync(0,"utf8"));
console.log(JSON.stringify(pairs.map(([source,answer])=>{
  const math=S.mathPlan(source);
  return [math.text,math.mask(answer)];
})));
""",root/"plugin/src/translator.js"],input=json.dumps(pairs).encode(),timeout=30)
        self.by_text = dict(json.loads(encoded))
        self.lock = threading.Lock()
        self.active = self.calls = self.peak = 0
        self.seen = set()

    def translate(self, text):
        parts = text.split("\n\n\\par\n\n")
        with self.lock:
            self.calls += 1
            self.active += 1
            self.peak = max(self.peak, self.active)
            self.seen.update(parts)
        time.sleep(.10)
        with self.lock:
            self.active -= 1
        return "\n\n\\par\n\n".join(self.by_text[p] for p in parts)

    def verify(self, work):
        if reviewed:
            verify_remarks(work/"verified.pdf")
        print(f"2401 replay: {self.calls} requests, peak {self.peak}", flush=True)
        if not (2 <= self.peak <= 16 and self.calls < 150 and self.seen == self.by_text.keys()):
            raise AssertionError("Expected bounded concurrency and complete LaTeX blocks")

def verify_remarks(pdf):
    # An empty list of fallbacks cannot detect prose missing before translation.
    text = subprocess.check_output(["pdftotext", "-raw", pdf, "-"]).decode()
    normalized = "".join(text.split())
    assert "robotexhibitsthecapabilitytodevelopitsowncontactstrategy" not in normalized
    assert "??" not in normalized


candidate_text="这段人工构造的示例用于验证文本能否在双栏论文的栏宽内正常换行，并检查重新编译后是否还会出现内容超出栏宽的问题。"

live = None
if os.environ.get("SCHOLAR_TEST_LIVE") == "1":
    from live_agent import LiveAgent
    live = LiveAgent()

class Model(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path=="/runtime" and os.environ.get("SCHOLAR_TEST_ARCHIVE"):
            archive=Path(os.environ["SCHOLAR_TEST_ARCHIVE"])
            assert not self.headers.get("Authorization")
            self.send_response(200)
            self.send_header("Content-Type","application/octet-stream")
            self.send_header("Content-Length",str(archive.stat().st_size))
            self.end_headers()
            with archive.open("rb") as stream:
                shutil.copyfileobj(stream,self.wfile)
            return
        if self.path != "/v1/models":
            self.send_error(404)
            return
        if self.headers.get("Authorization") != "Bearer synthetic-test" and self.headers.get("x-api-key")!="synthetic-test":
            self.send_error(401)
            return
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.end_headers()
        ids=["demo","translate","agent","agent2","full"] + [f"model-{i}" for i in range(31)]
        self.wfile.write(json.dumps({"data":[{"id":mid} for mid in ids]}).encode())

    def protocol_turn(self, body):
        # Require a real round trip through the OpenCode MCP bridge before
        # returning any final text. Never use an external model in this test.
        anthropic = self.path == "/v1/messages"
        probe = "scholar_model_test" in str(body["tools"])
        name = "scholar_model_test" if probe else "scholar_repair_report"
        code = self.probe_code(body) if probe else None
        args = '{}' if probe else '{"offset":0}'
        assert body["stream"] and name in [t.get("name") for t in body["tools"]]
        assert body["model"] == "agent2"
        if anthropic:
            assert self.headers.get("x-api-key")=="synthetic-test" and self.headers.get("anthropic-version")
        else:
            assert self.headers.get("Authorization")=="Bearer synthetic-test"
        self.send_response(200)
        self.send_header("Content-Type","text/event-stream")
        self.end_headers()
        def event(kind, **data):
            packet = json.dumps(dict(type=kind, **data))
            self.wfile.write(f"event: {kind}\ndata: {packet}\n\n".encode())
        if anthropic:
            done = code or "report-from-mcp" in str(body["messages"])
            event("message_start",message=dict(id="msg_test",type="message",role="assistant",model="agent2",
                content=[],stop_reason=None,stop_sequence=None,usage=dict(input_tokens=10,output_tokens=0)))
            if done:
                event("content_block_start",index=0,content_block=dict(type="text",text=""))
                event("content_block_delta",index=0,delta=dict(type="text_delta",text=code or "anthropic-ok"))
            else:
                event("content_block_start",index=0,content_block=dict(type="tool_use",id="toolu_report",name=name,input={}))
                event("content_block_delta",index=0,delta=dict(type="input_json_delta",partial_json=args))
            event("content_block_stop",index=0)
            event("message_delta",delta=dict(stop_reason="end_turn" if done else "tool_use",stop_sequence=None),usage=dict(output_tokens=5))
            event("message_stop")
        else:
            done = code or any(i.get("type")=="function_call_output" and "report-from-mcp" in str(i) for i in body["input"])
            response = dict(id="resp_result" if done else "resp_tool",created_at=1,model="agent2",object="response",output=[],status="in_progress")
            event("response.created",response=response)
            if done:
                item = dict(type="message",id="msg_result",role="assistant",status="in_progress",content=[])
                event("response.output_item.added",output_index=0,item=item)
                part = dict(type="output_text",text="",annotations=[])
                event("response.content_part.added",output_index=0,item_id=item["id"],content_index=0,part=part)
                part["text"]=code or "responses-ok"
                event("response.output_text.delta",output_index=0,item_id=item["id"],content_index=0,delta=part["text"])
                event("response.output_text.done",output_index=0,item_id=item["id"],content_index=0,text=part["text"])
                event("response.content_part.done",output_index=0,item_id=item["id"],content_index=0,part=part)
                item["content"]=[part]
            else:
                item = dict(type="function_call",id="fc_report",call_id="call_report",name=name,status="in_progress",arguments="")
                event("response.output_item.added",output_index=0,item=item)
                item["arguments"]=args
                event("response.function_call_arguments.delta",output_index=0,item_id=item["id"],delta=item["arguments"])
                event("response.function_call_arguments.done",output_index=0,item_id=item["id"],arguments=item["arguments"])
            item["status"]="completed"
            event("response.output_item.done",output_index=0,item=item)
            response.update(output=[item],status="completed",usage=dict(input_tokens=10,output_tokens=5,total_tokens=15))
            event("response.completed",response=response)

    def probe_code(self,body):
        assert len(body["tools"])==1
        assert "先概括核心结论" not in str(body) and "MIME" not in str(body)
        match=re.search(r'"code"\s*:\s*"([0-9a-f]{12})"',str(body))
        return match[1] if match else None

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if live:
            return live.handle(self,body)
        if self.path in ("/v1/responses","/v1/messages"):
            return self.protocol_turn(body)
        if self.headers.get("Authorization") != "Bearer synthetic-test":
            self.send_error(401)
            return
        if self.path != "/v1/chat/completions" or not body.get("stream"):
            self.send_error(400)
            return
        if body["model"]=="model-1":
            self.send_response(404)
            self.send_header("Content-Type","application/json")
            self.end_headers()
            self.wfile.write(b'{"error":{"code":"model_not_found","message":"PRIVATE"}}')
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        messages=body["messages"]
        user=next(m["content"] for m in reversed(messages) if m["role"]=="user")
        text_all=str(messages)
        def send_usage():
            usage=dict(prompt_tokens=52000,completion_tokens=350,total_tokens=52350,
                       prompt_tokens_details=dict(cached_tokens=41000),completion_tokens_details=dict(reasoning_tokens=100))
            self.wfile.write(("data: "+json.dumps(dict(id="chatcmpl-1",object="chat.completion.chunk",
                created=1,model=body["model"],choices=[],usage=usage))+"\n\n").encode())
        def send_rows(rows):
            chunk={"id":"chatcmpl-research","object":"chat.completion.chunk","model":body["model"],"created":1,
                   "choices":[{"index":0,"delta":{"content":rows if isinstance(rows,str) else json.dumps(rows,ensure_ascii=False)},"finish_reason":"stop"}]}
            self.wfile.write(("data: "+json.dumps(chunk)+"\n\n").encode())
            send_usage()
            self.wfile.write(b"data: [DONE]\n\n")
        if "scholar_model_test" in str(body.get("tools")):
            code=self.probe_code(body)
            if code:
                return send_rows(code)
            call=dict(index=0,id="call_probe",type="function",function=dict(name="scholar_model_test",arguments="{}"))
            chunk={"id":"chatcmpl-probe","object":"chat.completion.chunk","model":body["model"],"created":1,
                   "choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[call]},"finish_reason":"tool_calls"}]}
            self.wfile.write(("data: "+json.dumps(chunk)+"\n\ndata: [DONE]\n\n").encode())
            return
        if user.startswith("The robot walks."):
            return send_rows("机器人行走。 $M1$\n\n\\par\n\n机器人停止。" if body["model"]=="full" else "机器人行走。")
        if "Scholar · 定向补译" in text_all and body["model"]=="full":
            row=json.loads(user)
            assert "artificial example" in row["source"] and row["instruction"]=="保留缩写"
            self.wfile.write(("data: "+json.dumps({"choices":[{"delta":{"content":candidate_text}}]})+"\n\ndata: [DONE]\n\n").encode())
            return
        if body["model"]=="full" or "Scholar · 段落旁注" in text_all:
            if "Scholar · LaTeX 全文翻译" in text_all:
                if replay and (work/"paper-replay").exists():
                    return send_rows(replay.translate(user))
                def translate(part):
                    if "artificial example" in part:
                        return "A"*120
                    if "probability" in part:
                        assert "$M1$" in part and "p=0.5" not in part
                        return "MIME 数据库描述文件与应用程序。一条规则的概率为 $M1$。"
                    assert part=="Shared MIME-info Database", part
                    return "共享文件类型数据库"
                sep="\n\n\\par\n\n"
                return send_rows(sep.join(map(translate,user.split(sep))))
            rows=json.loads(user)
            def line(row):
                if row["id"] in translations:
                    return translations[row["id"]]
                if body["model"]=="demo":
                    if "version 0.21" in row["text"]:return "版本 0.21，更新于 2018 年"
                    if "Many programs" in row["text"]:return "根据文件名或内容识别类型"
                    return "记录类型描述与可用应用"
                if "artificial example" in row["text"]:return "A"*120
                if "A rule has probability" in row["text"]:return "MIME 数据库描述文件与应用程序。一条规则的概率为"
                if row["id"]=="p1.1" or (not row["id"].startswith("p") and "Shared MIME-info Database" in row["text"]):
                    return "共享文件类型数据库"
                first=["","X 桌面工作组（http://www.freedesktop.org）","托马斯·伦纳德","tal197 at users.sf.net","1. 引言","1.1 版本","本规范版本为 0.21，最后更新于 2018 年 10 月 2 日。","1.2 这份规范的用途","许多程序和桌面环境通过 MIME 系统表示文件类型。系统需要判断文件的正确类型，通常会检查文件名或文件内容，再到数据库中查询。","为每个类型存储简短的文字描述和可使用的应用程序列表同样有帮助。","如果程序各自维护一套数据库，用户就需要重复配置。","该规范定义了共享数据库的存放方式和更新机制。","统一的规则使不同桌面环境可以共享同一份文件类型信息。"]
                number = re.fullmatch(r"(?:p1\.)?([1-9]\d*)",row["id"])
                if number and 1 < int(number[1]) <= len(first):
                    return first[int(number[1])-1]
                return "桌面系统根据扩展名和内容特征识别文件类型，应用程序共享同一套规则。"
            return send_rows([{"id":r["id"],"text":line(r)} for r in rows])
        if body.get("model") in ("agent","agent2") or (body["model"]=="demo" and "在阅读页导入并翻译" in user):
            name=body["model"]
            tools = sorted(t["function"]["name"] for t in body.get("tools", []))
            source="Scholar · 原稿修复" in str(user)
            repair="Scholar · 修复排版" in str(user)
            migration="Scholar · 迁移 Agent。" in str(user)
            margin="Scholar · 旁注 Agent。" in str(user)
            # Each turn advertises exactly one focus action for the current surface.
            if not (source or margin or migration or repair):
                assert ("scholar_focus" in tools) != ("scholar_open_focus" in tools), tools
                tools=sorted("scholar_focus" if t=="scholar_open_focus" else t for t in tools)
            assert tools == (["scholar_bash","scholar_project"] if source else ["scholar_margin_propose","scholar_margin_read"] if margin else ["scholar_migration_list","scholar_migration_propose","scholar_migration_read","scholar_migration_search"] if migration else ["scholar_bash","scholar_project","scholar_repair_apply","scholar_repair_decide","scholar_repair_read","scholar_repair_report","scholar_translation_draft","scholar_translation_read"] if repair else ["scholar_arxiv_import","scholar_bash","scholar_batches","scholar_catalog","scholar_evidence","scholar_focus","scholar_grep","scholar_host_command","scholar_ls","scholar_margin_start","scholar_memory","scholar_migration_preview","scholar_plan","scholar_project","scholar_propose_comment","scholar_propose_note","scholar_read","scholar_repair_start","scholar_research_notes","scholar_revision","scholar_task_continue","scholar_task_control","scholar_task_create","scholar_task_read","scholar_template","scholar_translation_draft","scholar_translation_read","scholar_translation_start","scholar_watch"]), tools
            messages=body["messages"]
            last=max(i for i,m in enumerate(messages) if m["role"]=="user")
            incoming=str(messages[last]["content"])
            results=[str(m["content"]) for m in messages[last+1:] if m["role"]=="tool"]
            def call(tool,args):
                delta={"role":"assistant","tool_calls":[{"id":"call_"+str(last)+"_"+str(len(results)),
                        "type":"function","index":0,"function":{"name":"scholar_"+tool,"arguments":json.dumps(args)}}]}
                if source and len(results)==2:
                    delta["content"]="日志确认了未定义命令，我会在副本中修复。"
                for d,finish in [(delta,None),({},"tool_calls")]:
                    chunk={"id":"chatcmpl-tools","object":"chat.completion.chunk","created":1,"model":name,
                           "choices":[{"index":0,"delta":d,"finish_reason":finish}]}
                    self.wfile.write(("data: "+json.dumps(chunk)+"\n\n").encode())
                self.wfile.write(b"data: [DONE]\n\n")
            if source:
                assert "diagnostic" in incoming and "xelatex" in incoming
                if not results:
                    return call("project",{"action":"list","path":"logs"})
                logs=json.loads(results[0])
                if len(results)==1:
                    path=next(r["path"] for r in logs["rows"] if r["path"].endswith(".stdout"))
                    return call("project",{"action":"read","path":path})
                assert "UnexpectedIndent" in results[1], results[1]
                if len(results)==2:
                    return call("bash",{"command":"printf 'live-%s' check; sleep 1; sed -i 's/UnexpectedIndent/noindent/' main.tex"})
                edit=json.loads(results[2])
                assert edit["exitCode"]==0 and edit["changes"][0]["path"]=="src/main.tex", edit
                if len(results)==3:
                    return call("project",{"action":"status"})
                assert "edit" in json.loads(results[3])["capabilities"]
                if len(results)==4:
                    return call("project",{"action":"edit","path":"main.tex","oldText":"Test MIME Title","newText":"Shared MIME-info Database"})
                assert json.loads(results[4])["changes"][0]["path"]=="src/main.tex"
                if len(results)==5:
                    return call("project",{"action":"check"})
                assert json.loads(results[-1])["ok"], results[-1]
                return send_rows("原稿复编成功，已核对。")
            if repair:
                if paper and "核对双栏" in incoming:
                    if not results:
                        return call("repair_report",{})
                    assert "vertical_overflow" in results[0]
                    target=re.search(r'\bl[0-9a-f]{16}\b',results[0])[0]
                    if len(results)==1:
                        return call("repair_read",{"id":target})
                    assert "balance" in results[1] and "disable" in results[1]
                    if len(results)%2:
                        trial=json.loads(results[-1])
                        assert trial.get("candidate") and not trial["accepted"], str(trial)[:180]
                        if reviewed:
                            before=set(trial["before"]["fallbackIds"])
                            after=set(trial["candidate"]["fallbackIds"])
                            assert not after or after < before, (before,after)
                        return call("repair_decide",{"trial":trial["trial"],"adopt":True,"reason":"已核对试排"})
                    if len(results)==2:
                        state=json.loads(results[0])
                        changes=[{"id":target,"action":"disable"}]
                    else:
                        last_trial=json.loads(results[-1])
                        assert last_trial["accepted"]
                        state=last_trial["report"]
                        changes=[]
                    if reviewed:
                        changes.extend({"id":key,"text":reviewed[key]} for key in state["fallbackIds"][:9])
                    if changes:
                        return call("repair_apply",{"edits":changes})
                    return send_rows([{"text":"已核对双栏。"}])
                assert "保留缩写" in incoming
                if not results:
                    return call("repair_report",{})
                assert "超宽" in results[0]
                segment=re.search(r'\bb-[0-9a-f]{16}\b',results[0])[0]
                if len(results)==1:
                    return call("repair_read",{"id":segment})
                if len(results)==2:
                    assert "artificial example" in results[1]
                    return call("translation_read",{"query":"MIME"})
                if len(results)==3:
                    assert "MIME" in results[2]
                    return call("translation_draft",{"id":segment,"instruction":"保留缩写"})
                if len(results)==4:
                    assert "previous" in results[3] and candidate_text in results[3]
                    return call("repair_apply",{"edits":[{"id":segment,"text":candidate_text}]})
                if len(results)==5:
                    trial=json.loads(results[-1])
                    assert trial["scholar_user_guidance"]==["请核实引用后再采用"]
                    assert trial["candidate"] and not trial["accepted"]
                    return call("repair_decide",{"trial":trial["trial"],"adopt":True,"reason":"已核对试排"})
                assert json.loads(results[-1])["accepted"]
                name="已调用修复工具并复验。"
            if "请解释 MIME" in incoming:
                time.sleep(2)
            if "测试独立配置" in incoming:
                assert "先概括核心结论" in incoming
            if margin:
                if not results:
                    return call("margin_read",{"limit":50})
                if len(results)==1:
                    items=json.loads(results[0])["rows"]
                    if "保留 MIME" in incoming:
                        first=next(r for r in items if r["state"]=="draft")
                        assert not first["checked"]
                        return call("margin_propose",{"rows":[{"id":first["id"],"comment":"MIME 识别文件类型"}]})
                    return call("margin_propose",{"rows":[{"id":r["id"],"comment":"识别文件类型" if len(items)==1 or len(r["text"])>50 else ""} for r in items]})
                name="已提炼段落要点。"
            elif migration:
                assert all(tool in incoming for tool in tools)
                if not results:
                    return call("migration_list",{"side":"A"})
                def payload(index):
                    return json.loads(results[index])
                entries=payload(0)["rows"]
                line=next(r for r in entries if r["type"]=="underline")
                title=next(r for r in entries if r["type"]=="highlight")
                if "仅核对清单" in incoming:
                    assert title["state"]=="include"
                    name="已经核对上次提交的清单。"
                elif len(results)==1:
                    return call("migration_search",{"side":"B","key":line["key"]})
                elif len(results)==2:
                    assert not payload(1)["rows"]
                    return call("migration_read",{"side":"A","page":1,"limit":14})
                elif len(results)==3:
                    assert "Many programs" in results[2]
                    return call("migration_search",{"side":"B","query":"许多程序"})
                elif len(results)==4:
                    assert payload(3)["rows"]
                    return call("migration_search",{"side":"B","key":title["key"]})
                elif len(results)==5:
                    decisions=[dict(key=title["key"],target=payload(4)["rows"][0]["id"],quote=title["text"],action="include",reason="标题相同"),
                               dict(key=line["key"],target=payload(3)["rows"][0]["id"],quote="错误的引文",action="include")]
                    decisions.extend(dict(key=r["key"],action="include") for r in entries if r["type"]=="note" and r["state"]=="pending")
                    return call("migration_propose",{"decisions":decisions})
                elif len(results)==6:
                    assert payload(5)["remaining"]==1 and "error" in payload(5)["results"][1]
                    return call("migration_propose",{"decisions":[dict(key=line["key"],target=payload(3)["rows"][0]["id"],
                        quote="许多程序和桌面环境",action="include",reason="同一段落描述 MIME 类型识别")]})
                else:
                    assert payload(6)["remaining"]==0
                    name="按英文搜索未命中，改查中文后已找到对应原句。"
            elif "在阅读页导入并翻译" in incoming:
                if not results:
                    return call("arxiv_import",{"arxiv":"2401.00010v1"})
                receipt=json.loads(results[0])
                assert not receipt["created"] and receipt["paperKey"]
                if len(results)==1:
                    return call("translation_start",{"paperKey":receipt["paperKey"]})
                assert json.loads(results[1])["paperKey"]==receipt["paperKey"]
                name="已交给翻译 Agent。"
            elif "请导入 arXiv 2401.00010v1，下载并翻译" in incoming:
                if not results:
                    return call("translation_start",{"arxiv":"2401.00010v1","addOriginal":True})
                receipt=json.loads(results[0])
                assert receipt["job"] and receipt["paperKey"] and receipt["background"] and receipt["originalAttached"],receipt
                name="已提交翻译。"
            elif "诊断这次翻译任务并帮我续跑" in incoming:
                if not results:
                    return call("task_read",{})
                task=json.loads(results[0])["rows"][0]
                if len(results)==1:
                    return call("task_control",{"job":task["job"],"action":"diagnose"})
                diagnosis=json.loads(results[1])
                assert "模拟源码" in diagnosis["failure"] and diagnosis["cache"]["original"],diagnosis
                if len(results)==2:
                    return call("task_control",{"job":task["job"],"action":"retry"})
                assert json.loads(results[2])["background"]
                name="已续跑。"
            elif "查一下刚才迁移的结果" in incoming:
                if not results:
                    return call("task_read",{})
                task=json.loads(results[0])["rows"][0]
                if len(results)==1:
                    return call("task_read",{"job":task["job"]})
                assert all(r["state"]=="existing" for r in json.loads(results[1])["rows"])
                name="已核对已有的批注和笔记，没有新增副本。"
            elif "演示工具引导" in incoming:
                if not results:
                    time.sleep(1.6)
                    return call("ls",{"path":"papers"})
                assert "scholar_user_guidance" in results[0] and "优先核对第二页" in results[0],results[0][:200]
                name="收到工具引导"
            elif "委托迁移预览 " in incoming:
                a,b=re.search(r"委托迁移预览 (\w{8}) (\w{8})",incoming).groups()
                follow="自动核对回执" in incoming
                saved=globals().get("_migrationFollow") or {}
                job=saved.get("job")
                continuation=bool(job and job in incoming)
                if continuation:
                    assert "委托迁移预览" in incoming and a and b,"continuation carries original goal"
                    lowered=incoming.lower()
                    assert "status" in lowered and "summary" in lowered and "title" in lowered,incoming[:500]
                    if not results:
                        return call("task_read",{"job":job})
                    task=json.loads(results[-1])
                    assert str(task.get("job"))==str(job),task
                    status=str(task.get("status") or task.get("state") or "")
                    assert status and status.lower() not in ("running","pending","queued") and "fail" not in status.lower(),task
                    name="后台迁移已完成，回执核对无误。"
                elif not results:
                    return call("migration_preview",{"source":a,"target":b,"followUp":follow})
                else:
                    assert "migration" in results[0] and "background" in results[0]
                    if follow:
                        receipt=json.loads(results[-1])
                        job=receipt.get("job") or receipt.get("id")
                        assert job,receipt
                        globals()["_migrationFollow"]={"job":str(job),"goal":incoming}
                        name="已交给迁移 Agent，完成后自动核对回执。"
                    else:
                        name="已交给迁移 Agent"
            elif "委托全文翻译当前 PDF" in incoming:
                if not results:
                    return call("translation_start",{"source":"pdf"})
                assert "translator" in results[0] and "background" in results[0]
                name="已委托翻译"
            elif "请帮忙清点藏书" in incoming:
                if not results:
                    return call("catalog",{"action":"统计","value":"文库"})
                m=re.search(r"共有 \d+ 条文献。",results[-1])
                name=m[0] if m else "count failed"
            elif "查找文库里的 MIME" in incoming:
                if not results:
                    return call("catalog",{"action":"检索","value":"MIME"})
                name="找到文献" if "MIME" in results[-1] else "search failed"
            elif "整理到组会笔记" in incoming:
                anno=re.search(r"papers/\w{8}/\w{8}\.annotations\.md",incoming)
                note=re.search(r"papers/\w{8}/\w{8}\.note\.md",incoming)
                if not anno or not note:
                    name="missing paths"
                elif not results:
                    return call("read",{"path":anno[0]})
                elif len(results)==1:
                    return call("read",{"path":note[0]})
                elif len(results)==2:
                    cite=re.search(r"\[\w{8}:1\]",results[0])
                    if cite and "桌面环境" in results[0] and "核心机制" in results[1]:
                        return call("propose_note",{"path":note[0],"action":"insert","heading":"核心机制",
                            "text":"共享 MIME 数据库让桌面环境可以复用文件类型的识别规则。"+cite[0]+"\n- 按文件名和内容特征识别类型\n- 默认打开方式由应用关联决定"})
                    name="failed to read annotations or note"
                elif len(results)==3 and "pending" in results[-1]:
                    key=re.search(r"annotationKey=(\w{8})",results[0])[1]
                    return call("propose_comment",{"annotationKey":key,"text":"区分文件类型识别与应用关联。"})
                elif len(results)==4 and "pending" in results[-1]:
                    name="我把高亮整理成了两项改动。你可以分别确认。"
                else:
                    name="invalid proposals"
            elif "从文件查证" in incoming:
                path=re.search(r"papers/\w{8}/\w{8}\.txt",incoming)
                assert path and "freedesktop" not in incoming
                if not results:
                    chunk={"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":name,
                           "choices":[{"index":0,"delta":{"role":"assistant","content":"我先核对当前 PDF 的正文。"},"finish_reason":None}]}
                    self.wfile.write(("data: "+json.dumps(chunk)+"\n\n").encode())
                    self.wfile.flush()
                    time.sleep(.85)
                    return call("read",{"path":path[0]})
                time.sleep(2)
                mark=re.search(r"\[\w{8}:1\]",results[-1])
                name="读取成功 "+mark[0] if mark and "freedesktop" in results[-1] else "read failed"
            elif "在全库查证" in incoming:
                if not results:
                    return call("ls",{"path":"papers/"})
                if len(results)==1 and "MIME" in results[0]:
                    return call("grep",{"pattern":"freedesktop","path":"papers"})
                match=re.search(r"papers/\w{8}/\w{8}\.txt",results[-1])
                if len(results)==2 and match:
                    return call("read",{"path":match[0]})
                name="文库查证成功" if len(results)==3 and "freedesktop" in results[-1] else "lookup failed"
            for text in [name, ""]:
                chunk={"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":name,
                       "choices":[{"index":0,"delta":{"content":text},"finish_reason":None if text else "stop"}]}
                self.wfile.write(("data: "+json.dumps(chunk)+"\n\n").encode())
            send_usage()
            self.wfile.write(b"data: [DONE]\n\n")
            return
        for text in ["例如，双击一份 PDF 时，桌面环境需要先判断文件类型。", "\n\nMIME 数据库记录了文件扩展名和内容特征等识别规则。系统识别出 application/pdf 后，就可以根据你的设置选择阅读器。"]:
            chunk = {"choices":[{"index":0,"delta":{"content":text}}]}
            self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
            self.wfile.flush()
            time.sleep(.1)
        send_usage()
        self.wfile.write(b"data: [DONE]\n\n")


server = ThreadingHTTPServer(("127.0.0.1", 0), Model)
threading.Thread(target=server.serve_forever, daemon=True).start()
root = Path(__file__).resolve().parents[1]
credentials = os.environ.get("SCHOLAR_TEST_CREDENTIALS") == "1"
script = root/"tests"/("live-host.js" if live else "credentials-host.js" if credentials else "host-smoke.js")
editions = os.environ.get("SCHOLAR_TEST_EDITIONS")
if editions:
    script = root/"tests"/"editions-host.js"
elif os.environ.get("SCHOLAR_TEST_RESEARCH"):
    script = root/"tests"/"research-host.js"
if os.environ.get("SCHOLAR_TEST_CORE"):
    script = root/"tests"/"core-host.js"
if os.environ.get("SCHOLAR_TEST_INTERACTION"):
    script = root/"tests"/"interaction-host.js"
subprocess.run(["node","--check",script],check=True)
work = Path(tempfile.mkdtemp(prefix="scholar-test-"))
restart_research = os.environ.get("SCHOLAR_TEST_RESEARCH") == "restart"
if editions:
    for v in ("v1", "v2"):
        for extname in ("json", "pdf"):
            name = f"{v}.{extname}"
            shutil.copyfile(Path(editions)/name, work/name)
elif restart_research:
    (work/"restart-research").touch()
print(work, flush=True)
paper_tex = rb"""\documentclass{article}
\begin{document}
\section{Shared MIME-info Database}
The MIME database describes files and applications. A rule has probability $p=0.5$.

This artificial example needs to be reflowed.

\end{document}"""
with tarfile.open(work/"multi-root.tar","w") as package:
    for filename, body in [("paper/main.tex", paper_tex),
                           ("appendix/main.tex", rb"\documentclass{article}\begin{document}Supplement.\end{document}")]:
        member = tarfile.TarInfo(filename)
        member.size = len(body)
        package.addfile(member, io.BytesIO(body))
if live:
    cases=json.loads((root/"tests/migration-cases.json").read_text())
    only=os.environ.get("SCHOLAR_LIVE_CASE","")
    if only not in ("","migration","margin","translate","repair","source","toolchain"):
        raise ValueError("Invalid SCHOLAR_LIVE_CASE")
    if only=="toolchain":
        with tarfile.open(work/"broken.tar","w") as package:
            for name,body in [
                ("main.tex", rb"""\documentclass{article}
\usepackage{bbm}
\usepackage[backend=biber]{biblatex}
\addbibresource{refs.bib}
\begin{document}
Synthetic test of the indicator $\mathbbm{1}$ and one citation \cite{demo}.
\printbibliography
\end{document}"""),
                ("refs.bib", b"@book{demo, title={Synthetic Book}, author={Example, Alice}, year={2024}}")]:
                entry=tarfile.TarInfo(name)
                entry.size=len(body)
                package.addfile(entry,io.BytesIO(body))
    (work/"live.json").write_text(json.dumps(dict(cases=cases,model=live.model,token=live.token,only=only)))
if paper:
    shutil.copyfile(Path(paper)/"source.tar",work/"source.tar")
    if reviewed:
        (work/"check-omissions").touch()
recovery=os.environ.get("SCHOLAR_TEST_RECOVER_2401")
if recovery:
    for filename in ("source.tar","zh.json","quality.json"):
        shutil.copyfile(Path(recovery)/filename,work/("saved-"+filename))
replay = PaperReplay(root,work) if paper else None
profile = work / "profile"
ext = profile / "extensions"
ext.mkdir(parents=True)
if os.environ.get("SCHOLAR_TEST_CACHE"):
    if os.environ.get("SCHOLAR_TEST_ARCHIVE"):
        raise ValueError("Choose either a runtime cache or an archive")
    cached = Path(os.environ["SCHOLAR_TEST_CACHE"])
    staged = profile / "scholar-opencode" / "runtime" / "2.6.4-linux-x64"
    staged.mkdir(parents=True)
    for name in ("opencode", "verified.json"):
        shutil.copy2(cached / name, staged / name)
(work / "data").mkdir()
app = work / "app"
shutil.copytree(Path(sys.argv[1]).resolve(), app, ignore=shutil.ignore_patterns(
    "updated", "updates", "active-update.xml", "lock", ".parentlock"))
shutil.copyfile(sys.argv[2], work / "fixture.pdf")
prefs = {
    "extensions.zoteroOpenOfficeIntegration.skipInstallation": True,
    "extensions.zotero.Knowledge4Zotero.latestTourVersion": 1,
    "extensions.zotero.postUpgradeBannerVersionShown": 10,
    "intl.locale.requested": "zh-CN",
    "extensions.logging.enabled": True, "browser.dom.window.dump.enabled": True,
    "extensions.zotero.useDataDir": True, "extensions.zotero.dataDir": str(work/"data"),
    "extensions.zotero.firstRun2": False, "extensions.zotero.firstRun": False, "extensions.zotero.sync.autoSync": False,
    "extensions.zotero.httpServer.enabled": False, "extensions.zotero.automaticScraperUpdates": False,
    "extensions.autoDisableScopes": 0, "extensions.enabledScopes": 15, "extensions.update.enabled": False,
    "app.update.auto": False, "app.update.enabled": False, "network.proxy.type": 1,
    "network.proxy.http": "127.0.0.1", "network.proxy.http_port": 1,
    "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": 1
}
if os.environ.get("SCHOLAR_TEST_CORE"):
    legacy = {"version":1,"projects":{"legacy":{"active":"old","sessions":[
        {"id":"old","backend":"chat","draft":"old draft","title":"legacy",
         "messages":[{"role":"user","text":"legacy sample"}]}]}}}
    (profile/"scholar-sessions.json").write_text(json.dumps(legacy))
(profile/"user.js").write_text("".join(f'user_pref("{k}", {json.dumps(v)});\n' for k,v in prefs.items()))
if len(sys.argv)>3:
    shutil.copyfile(sys.argv[3], ext/"Knowledge4Zotero@windingwind.com.xpi")
version = json.loads((root/"plugin/manifest.json").read_text())["version"]
if os.environ.get("SCHOLAR_TEST_LIFECYCLE"):
    shutil.copyfile(root/f"dist/scholar-{version}.xpi",ext/"scholar@zotero-scholar.local.xpi")
    (work/"scholar-disposable").write_text(version)
    observer = json.loads((root/"plugin/manifest.json").read_text())
    observer.pop("icons")
    observer["name"] = "Scholar lifecycle observer"
    observer["applications"]["zotero"]["id"] = "observer@scholar.local"
    with ZipFile(ext/"observer@scholar.local.xpi", "w") as bundle:
        bundle.writestr("manifest.json", json.dumps(observer))
        bundle.write(root/"tests/lifecycle-host.js", "bootstrap.js")
else:
    with ZipFile(root/f"dist/scholar-{version}.xpi") as src, ZipFile(ext/"scholar@zotero-scholar.local.xpi","w") as dest:
        for name in src.namelist():
            data = src.read(name)
            if name == "bootstrap.js":
                data += b"\n" + script.read_bytes().replace(b":1234/", f":{server.server_port}/".encode())
            dest.writestr(name,data)
env = dict(os.environ, PATH="/usr/bin:/bin", HOME=str(work), XDG_CONFIG_HOME=str(work/".config"), XDG_CACHE_HOME=str(work/".cache"),
           XDG_DATA_HOME=str(work/".local"), MOZ_ENABLE_WAYLAND="0", GDK_BACKEND="x11")
def launch(log):
    return subprocess.Popen(["xvfb-run","-a","-s","-screen 0 1360x860x24","sh","-c",
        'echo "$DISPLAY" > "$HOME/display"; echo "$XAUTHORITY" > "$HOME/auth"; exec "$@"', "sh",str(app/"zotero-bin"),
        "-app",str(app/"app/application.ini"),"-no-remote","-profile",str(profile),"-ZoteroDebugText"],
        env=env,stdout=log,stderr=log,start_new_session=True)

if credentials:
    for step, count in enumerate((2, 1, 0), 1):
        with (work/f"log-{step}").open("w") as log:
            p = launch(log)
            try:
                if p.wait(timeout=45):
                    raise RuntimeError(f"Zotero failed on launch {step}")
            finally:
                if p.poll() is None:
                    os.killpg(p.pid,signal.SIGTERM)
                    p.wait(timeout=10)
        result = (work/f"keys-{step}").read_text()
        if result != "OK":
            sys.exit(result)
        for path in [profile/"prefs.js", *profile.glob("logins*.json")]:
            if b"fixture-secret-" in path.read_bytes():
                sys.exit(f"Plaintext credential in {path.name}")
        entries = json.loads((profile/"logins.json").read_text())["logins"]
        if sum(row["hostname"] == "chrome://zotero-scholar" for row in entries) != count:
            sys.exit("Unexpected number of Scholar logins")
        print(f"Launch {step} OK, {count} Scholar logins, no plaintext in prefs or logins", flush=True)
    sys.exit(0)

with (work/"log").open("w") as log:
    p = launch(log)
    try:
        for _ in range(3000 if live else 1800 if paper or recovery else 600):
            if (work/"result").exists() or p.poll() is not None:
                break
            for shot in ("usage","planexpanded","sourcefixed","threads","threadlink","main","modelerror","stagepause","responses","supplement","foldercard","folderdone","notechoice","picker","agents","copyreport","progress","recovered","report","delete","inline401","query","querydone","writing","screen","library","selection","settings","managed","validation","results","popup","count","thinking","tools","changes","applied","margin","annotated","translated","migration","crosspaper","pickpdf","steer","zhpaper"):
                if not (work/("capture-"+shot)).exists() or (work/(shot+".png")).exists() or not shutil.which("import"):
                    continue
                subprocess.run(["import","-window","root",str(work/(shot+".png"))],
                    env={**env,"DISPLAY":(work/"display").read_text().strip(),"XAUTHORITY":(work/"auth").read_text().strip()}, timeout=4)
            time.sleep(.2)
        result = (work/"result").read_text() if (work/"result").exists() else "TIMEOUT"
        print(result, flush=True)
        if result != "OK":
            sys.exit(1)
        if replay:
            replay.verify(work)
    finally:
        if p.poll() is None:
            os.killpg(p.pid,signal.SIGTERM)
            p.wait(timeout=10)

if restart_research or editions:
    for name in ("checks","result"):
        (work/name).rename(work/(name+"-before"))
    with (work/"log-reopen").open("w") as log:
        p = launch(log)
        try:
            for _ in range(300):
                if (work/"result").exists() or p.poll() is not None:
                    break
                time.sleep(.2)
            result = (work/"result").read_text() if (work/"result").exists() else "TIMEOUT"
            print("Restart", result, flush=True)
            if result != "OK":
                sys.exit(1)
        finally:
            if p.poll() is None:
                os.killpg(p.pid,signal.SIGTERM)
                p.wait(timeout=10)
