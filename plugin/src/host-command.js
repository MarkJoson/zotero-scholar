(function (S) {
  "use strict";
  const TOOL_NAME = "host_command";
  const GROUP = "reader";
  const MAX_OUTPUT = 16000;


  function fail(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
  }

  function abortedError() {
    return fail("ABORTED", "本机命令已取消");
  }

  function validateInputs(args) {
    if (!args || typeof args !== "object")
      throw fail("INVALID_ARGUMENT", "缺少命令参数");
    const { command, directory, reason } = args;
    if (typeof command !== "string" || command.length === 0)
      throw fail("INVALID_ARGUMENT", "command 必须是非空字符串");
    if (typeof directory !== "string" || directory.length === 0)
      throw fail("INVALID_ARGUMENT", "directory 必须是非空字符串");
    if (typeof reason !== "string")
      throw fail("INVALID_ARGUMENT", "reason 必须是字符串");
    if (/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(command+directory+reason))
      throw fail("INVALID_ARGUMENT", "参数不能包含隐藏控制字符");
    if (!directory.startsWith("/"))
      throw fail("INVALID_ARGUMENT", "directory 必须是绝对路径");
    return { command, directory, reason };
  }

  function checkEnvironment() {
    if (!Services || !Services.appinfo || Services.appinfo.OS !== "Linux")
      throw fail("UNSUPPORTED_ENV", "仅支持 Linux 主机");
    if (S.access.localOnly())
      throw fail("UNSUPPORTED_ENV", "仅本机访问模式下，宿主机命令已停用。");
  }

  async function invoke(scope, args) {
    const {command,directory,reason} = validateInputs(args);
    checkEnvironment();
    const signal = scope && scope.signal;
    if (signal && signal.aborted) throw abortedError();
    if (!S || typeof S.confirmHostCommand !== "function")
      throw fail("NO_APPROVAL", "缺少主机命令授权接口");
    scope.progress?.("等待本机命令授权");
    const request = Object.freeze({ directory, command, reason });
    const approved = await S.confirmHostCommand(scope.ctx?.win, request, signal);
    if (signal && signal.aborted) throw abortedError();
    if (approved !== true) throw fail("DENIED", "用户未授权执行本机命令");

    checkEnvironment();
    scope.progress?.("执行本机命令");
    const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
    // GNU timeout supervises the shell process group, including its children.
    const proc = await Subprocess.call({
      command: "/usr/bin/timeout",
      arguments: ["--kill-after=2s","120s","/usr/bin/bash","--noprofile","--norc","-c",command],
      workdir: directory,
      environment: {PATH:"/usr/local/bin:/usr/bin:/bin",LANG:"C.UTF-8"},
      stderr: "stdout"
    });
    const stop = () => proc.kill(3000).catch(()=>{});
    signal?.addEventListener("abort",stop,{once:true});
    try {
      if(signal?.aborted)throw abortedError();
      await proc.stdin.close();
      let output="",truncated=false,nextUpdate=0,tail="";
      for(;;){
        const chunk=await proc.stdout.readString();
        if(!chunk)break;
        if(output.length+chunk.length>MAX_OUTPUT)truncated=true;
        output+=chunk.slice(0,MAX_OUTPUT-output.length);
        tail=(tail+chunk).slice(-4000);
        if(Date.now()>=nextUpdate){
          S.events.output?.(args,{stdout:tail});
          nextUpdate=Date.now()+150;
        }
      }
      const {exitCode}=await proc.wait();
      if(signal?.aborted)throw abortedError();
      return {exitCode,stdout:S.events.redact(output),truncated,
        ...(exitCode===124?{error:"本机命令超时或返回退出码 124"}:{})};
    } catch(error) {
      await stop();
      throw error;
    } finally {
      signal?.removeEventListener("abort",stop);
    }
  }

  const toolDefinition = {
    name: TOOL_NAME,
    description: "仅在用户明确需要宿主机时使用，在用户指定的 Linux 绝对目录执行 Bash，每次单独授权。论文排版与普通工作区操作使用 scholar_bash。用户拒绝时不要重复申请。",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "传给 /usr/bin/bash -c 的命令文本" },
        directory: { type: "string", description: "命令工作目录，必须是 Linux 绝对路径" },
        reason: { type: "string", description: "请求人工授权的原因" },
      },
      required: ["command", "directory", "reason"],
      additionalProperties: false,
    },
  };

  S.toolLabels[TOOL_NAME]="宿主机命令";
  S.agents.registerTools(GROUP,[toolDefinition],(name,scope,args)=>invoke(scope,args));
})(Scholar);
