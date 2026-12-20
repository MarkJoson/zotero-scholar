"""Per-job TeX sources, inspectable process records and isolated draft editing."""

import codecs
import ctypes as C
import difflib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import select
import shlex
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time


if "restrict" not in globals():
    from isolation import restrict


def bubblewrap_probe(env):
    """Select isolation before running anything from the user or agent."""
    try:
        check = subprocess.run(["/usr/bin/bwrap", "--unshare-all", "--die-with-parent",
                                "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib",
                                "--symlink", "usr/lib64", "/lib64", "/usr/bin/true"],
                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.PIPE, env=env, timeout=5)
        if check.returncode == 0:
            return None
        return check.stderr.decode("utf8", "replace").strip()[:500] or f"bwrap: {check.returncode}"
    except (OSError, subprocess.TimeoutExpired) as exc:
        return str(exc)


class ProcessMonitor:
    """Sample the worker's own logs without moving the writer's file position."""
    def __init__(self, stdout, stderr):
        self.paths = {"stdout": stdout, "stderr": stderr}
        self.sizes = dict.fromkeys(self.paths, 0)

    def poll(self):
        sizes = {key: path.stat().st_size for key, path in self.paths.items()}
        if self.sizes == sizes:
            return
        self.sizes = sizes
        tails = {}
        for key, path in self.paths.items():
            with path.open("rb") as stream:
                stream.seek(max(0, sizes[key] - 16000))
                data = stream.read(16000)
            # Ignore partial UTF-8 at the ends of the window. Do not consume
            # an incomplete final character until the next snapshot.
            text = codecs.utf_8_decode(data, "ignore", False)[0]
            tails[key] = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", text)[-4000:]
        print(json.dumps(dict(event="process", phase="output", **tails), ensure_ascii=False),
              file=sys.stderr, flush=True)


def isolated_process(argv, env, out, err, cwd, setup, monitor):
    # The worker is dedicated to this one request. Reap background children
    # before inspecting or moving the edited tree, including on timeout.
    if C.CDLL(None).prctl(36, 1, 0, 0, 0):  # PR_SET_CHILD_SUBREAPER
        raise OSError("cannot supervise command")
    with subprocess.Popen(argv, env=env, cwd=cwd, preexec_fn=setup, start_new_session=True,
                          stdin=subprocess.DEVNULL, stdout=out, stderr=err) as process:
        try:
            # Do not reap the group leader until cleanup. This keeps its PID
            # reserved while we signal the process group.
            fd = os.pidfd_open(process.pid)
            try:
                watch = select.poll()
                watch.register(fd, select.POLLIN)
                deadline = time.monotonic() + 40
                while not watch.poll(180):
                    if time.monotonic() >= deadline:
                        raise subprocess.TimeoutExpired(argv, 40)
                    monitor.poll()
            finally:
                os.close(fd)
        finally:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
            deadline = time.monotonic() + 3
            while True:
                try:
                    if not os.waitpid(-1, os.WNOHANG)[0]:
                        if time.monotonic() >= deadline:
                            raise subprocess.TimeoutExpired(argv, 43)
                        time.sleep(.01)
                except ChildProcessError:
                    break
        return process.returncode


def source_files(root):
    """A shell may leave links, sockets or arbitrary paths, unlike the archive."""
    files = {}
    total = 0
    for index, path in enumerate(root.rglob("*")):
        name = path.relative_to(root)
        info = path.lstat()
        if (index >= 5000 or len(name.parts) > 14 or len(str(name)) > 480
                or re.search(r"[\x00-\x1f\\]", str(name))):
            raise ValueError("项目路径或文件数量超限。")
        str(name).encode("utf8")
        if stat.S_ISDIR(info.st_mode):
            continue
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError(f"无法保存链接或特殊文件 {name}。")
        total += info.st_size
        if total > 160 * 1024**2 or info.st_size > 64 * 1024**2:
            raise ValueError("项目文件过大。")
        with path.open("rb") as f:
            h = hashlib.sha256()
            for chunk in iter(lambda: f.read(65536), b""):
                h.update(chunk)
        files[str(name)] = h.hexdigest()
    return files


def draft_changes(original, edited, before):
    after = source_files(edited)
    changes = []
    budget = 12000
    for name in sorted(before.keys() | after.keys()):
        if before.get(name) == after.get(name):
            continue
        status = "added" if name not in before else "deleted" if name not in after else "modified"
        change = {"path": "src/" + name, "status": status}
        paths = (original / name, edited / name)
        if budget and all(not p.is_file() or p.stat().st_size <= 512 * 1024 for p in paths):
            try:
                lines = [p.read_text().splitlines() if p.is_file() else [] for p in paths]
                if not any("\0" in line for page in lines for line in page):
                    diff = difflib.unified_diff(*lines, fromfile=name, tofile=name, n=2, lineterm="")
                    change["diff"] = "\n".join(diff)[:budget]
                    budget -= len(change["diff"])
            except UnicodeDecodeError:
                pass
        changes.append(change)
    return changes


def bash_limits():
    for kind, value in (
        (resource.RLIMIT_CPU, 30), (resource.RLIMIT_FSIZE, 64 * 1024**2),
        (resource.RLIMIT_AS, 1200 * 1024**2), (resource.RLIMIT_CORE, 0),
        (resource.RLIMIT_NOFILE, 128),
    ):
        resource.setrlimit(kind, (value, value))


def link_evidence(source, target):
    """Fork immutable observations. New logs use exclusive creation, builds replace the tree."""
    if source.is_symlink() or not source.is_dir():
        raise ValueError("无法复制工程证据目录。")
    target.mkdir(mode=0o700)
    for path in source.iterdir():
        dest = target / path.name
        mode = path.lstat().st_mode
        if stat.S_ISDIR(mode):
            link_evidence(path, dest)
        elif stat.S_ISREG(mode):
            os.link(path, dest, follow_symlinks=False)
        else:
            raise ValueError("不能复制链接或特殊文件。")


class TaskWorkspace:
    @staticmethod
    def project_path(directory, job):
        if not isinstance(job, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", job):
            raise ValueError("任务编号无效。")
        path = directory / ("project-" + job)
        if path.is_symlink():
            raise ValueError("任务目录不支持链接。")
        return path

    @classmethod
    def fork(cls, directory, job, parent, stem):
        """Branch verified inputs only. Never open the parent as a writable task."""
        dest = cls.project_path(directory, job)
        old = cls.project_path(directory, parent)
        if old == dest or dest.exists():
            raise ValueError("不能覆盖已有任务。")
        archive = directory / "source.tar"
        if archive.is_symlink() or not archive.is_file() or archive.stat().st_size > 64 * 1024**2:
            raise ValueError("无法读取原始源码包。")
        sha = hashlib.sha256(archive.read_bytes()).hexdigest()
        result = {"ok": True, "approved": False, "cached": False}
        with tempfile.TemporaryDirectory(dir=directory) as tmp:
            stage = Path(tmp)
            if old.exists():
                lock = os.open(old, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
                try:
                    fcntl.flock(lock, fcntl.LOCK_SH)
                    index, meta, pdf = (old / n for n in ("state.json", stem + ".json", stem + ".pdf"))
                    if any(path.is_symlink() for path in (index, meta, pdf)):
                        raise ValueError("不能复制链接。")
                    state = json.loads(index.read_text()) if index.is_file() else {}
                    revision = state.get("approved") if state.get("sha") == sha else None
                    if revision:
                        src = cls.snapshot_path(old, revision)
                        source_files(src)
                        shutil.copytree(src, stage / revision, symlinks=True)
                        source_files(stage / revision)
                        (stage / "state.json").write_text(json.dumps({"sha": sha, "approved": revision}))
                        result["approved"] = True
                    if meta.is_file() and pdf.is_file():
                        saved = json.loads(meta.read_text())
                        if saved.get("sha") == sha and saved.get("revision") == revision:
                            shutil.copyfile(meta, stage / meta.name)
                            shutil.copyfile(pdf, stage / pdf.name)
                            result["cached"] = True
                    for name in ("logs", "build"):
                        if (old / name).exists() or (old / name).is_symlink():
                            link_evidence(old / name, stage / name)
                finally:
                    os.close(lock)
            # Reserve the new ID exclusively after all validation and copying.
            dest.mkdir(mode=0o700)
            for path in stage.iterdir():
                path.rename(dest / path.name)
        return result

    def __init__(self, directory, job, mode):
        self.paper = mode == "paper"
        self.base = directory if self.paper else self.project_path(directory, job)
        self.logs = self.base / "logs"
        self.build = self.base / "build"
        self.archive = directory / "source.tar"
        self.index = self.base / "state.json"
        for path in (self.base, self.logs, self.build):
            if path.is_symlink():
                raise ValueError("任务目录不支持链接。")
            path.mkdir(mode=0o700, exist_ok=True, parents=self.paper)
        self.run = f"{mode}-{time.time_ns()}"
        self.commands = []

    def __enter__(self):
        self.lock = os.open(self.base, os.O_DIRECTORY | os.O_RDONLY)
        fcntl.flock(self.lock, fcntl.LOCK_EX)
        return self

    def __exit__(self, *exc):
        os.close(self.lock)

    def materialize(self, root, unpack, use_draft, action):
        self.root = root
        self.views = {"src": root, "logs": self.logs, "build": self.build}
        self.state = {}
        if action.get("action") == "environment":
            return
        if self.index.is_symlink() or not self.paper and self.archive.is_symlink():
            raise ValueError("任务目录不支持链接。")
        state = json.loads(self.index.read_text()) if self.index.is_file() else {}
        if not isinstance(state, dict):
            raise ValueError("任务状态无效。")
        if self.paper:
            self.state = state
        elif self.archive.is_file():
            if self.archive.stat().st_size > 64 * 1024**2:
                raise ValueError("源码包超过 64 MiB。")
            sha = hashlib.sha256(self.archive.read_bytes()).hexdigest()
            self.state = state if state.get("sha") == sha else {"sha": sha}
        self.revision = (use_draft and self.state.get("draft")) or self.state.get("approved")
        operation = action.get("action")
        if operation in ("reset", "diff"):
            return
        # Logs and build products remain independent of draft materialization.
        if operation in ("list", "read", "search"):
            parts = Path(action.get("path") or ("src" if operation == "search" else ".")).parts
            if not parts or parts[0] in ("build", "logs"):
                return
        if self.revision:
            original = self.snapshot(self.revision)
            source_files(original)
            shutil.copytree(original, root, dirs_exist_ok=True)
        elif not self.paper:
            unpack(self.archive, root)

    def bind(self, stem, segments):
        """Preserve IDs across preamble-only edits, never realign changed prose by guess."""
        saved = self.base / (stem + ".json")
        self.reference = self.base / (stem + ".pdf")
        try:
            cached = json.loads(saved.read_text())
        except (OSError, ValueError):
            cached = {}
        self.baseline = cached if cached.get("sha") == self.state["sha"] else {}
        signature = hashlib.sha256()
        for path, _, _, key, text in segments:
            signature.update(json.dumps([str(path.relative_to(self.root)), key.startswith("b-"), text]).encode())
        ids = self.baseline.get("ids", [])
        if self.baseline.get("signature") == signature.hexdigest() and len(ids) == len(segments):
            segments = [(p, a, b, key, text) for (p, a, b, _, text), key in zip(segments, ids)]
        self.metadata = dict(signature=signature.hexdigest(), ids=[s[3] for s in segments],
                             revision=self.revision)
        return segments

    def cached_report(self):
        pdf = self.reference
        if (self.baseline.get("report") and not pdf.is_symlink() and pdf.is_file()
                and self.baseline.get("size") == pdf.stat().st_size
                and self.baseline.get("pdfHash") == hashlib.sha256(pdf.read_bytes()).hexdigest()
                and all(self.baseline.get(k) == v for k, v in self.metadata.items())):
            return dict(self.baseline["report"], cached=True)

    @staticmethod
    def snapshot_path(base, revision):
        if not isinstance(revision, str) or not re.fullmatch(r"src-[0-9]+", revision):
            raise ValueError("任务源码版本无效。")
        path = base / revision
        if path.is_symlink():
            raise ValueError("任务源码不支持链接。")
        return path

    def snapshot(self, revision):
        return self.snapshot_path(self.base, revision)

    def save(self, key, revision):
        old = self.state.pop(key, None)
        if revision:
            self.state[key] = revision
        # Switch one pointer only after the entire new tree has been validated.
        temp = self.base / "state.tmp"
        temp.write_text(json.dumps(self.state))
        temp.replace(self.index)
        if old and old != revision:
            shutil.rmtree(self.snapshot(old), ignore_errors=True)

    def promote(self):
        draft = self.state.pop("draft", None)
        if draft:
            self.save("approved", draft)

    def resolve(self, value, root=None):
        if not isinstance(value, str) or re.search(r"[\x00-\x1f\\]", value):
            raise ValueError("工程路径无效。")
        path = Path(value)
        if path.is_absolute() or ".." in path.parts:
            raise ValueError("请使用任务内相对路径。")
        if path.parts and path.parts[0] not in self.views:
            path = Path("src") / path
        if root is not None and (len(path.parts) < 2 or path.parts[0] != "src"):
            raise ValueError("请指定 src 内的文件，logs 和 build 只读。")
        target = None
        if path.parts:
            target = root or self.views[path.parts[0]]
            for part in path.parts[1:]:
                target /= part
                if target.is_symlink():
                    raise ValueError("不支持链接。")
        return path, target

    def edit_file(self, request, edited):
        _, target = self.resolve(request.get("path"), edited)
        if target.exists() and not target.is_file():
            raise ValueError("请指定普通文本文件。")
        if request["action"] == "write":
            if target.exists() and request.get("overwrite") is not True:
                raise ValueError("文件已存在，请使用 edit 局部修改，或用 overwrite=true 覆盖。")
            content = request.get("content")
        else:
            old, new = request.get("oldText"), request.get("newText")
            if not isinstance(old, str) or not old or not isinstance(new, str):
                raise ValueError("请提供非空 oldText 和字符串 newText。")
            if not target.is_file():
                raise ValueError("找不到文件，请先查看目录。")
            try:
                text = target.read_bytes().decode("utf8")
            except UnicodeError:
                raise ValueError("edit 仅支持 UTF-8 文本。") from None
            count = text.count(old)
            if not count:
                raise ValueError("没有匹配 oldText，请重新读取文件并核对上下文。")
            if count > 1 and request.get("replaceAll") is not True:
                raise ValueError(f"匹配到 {count} 处，请补充上下文，或用 replaceAll=true 全部替换。")
            content = text.replace(old, new)
        if not isinstance(content, str) or "\0" in content:
            raise ValueError("请提供有效的文本内容。")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content.encode("utf8"))

    def search(self, request):
        query = request.get("query")
        if not isinstance(query, str) or not query:
            raise ValueError("请提供检索文本 query。")
        path, target = self.resolve(request.get("path") or "src")
        if not target or not target.exists():
            raise ValueError("请指定存在的工程文件或目录。")
        offset = max(0, int(request.get("offset") or 0))
        limit = max(1, min(100, int(request.get("limit") or 30)))
        rows, total = [], 0
        paths = sorted(target.rglob("*")) if target.is_dir() else [target]
        for file in paths:
            if file.is_symlink() or not file.is_file():
                continue
            with file.open(errors="replace") as stream:
                if "\0" in stream.read(2048):
                    continue
                stream.seek(0)
                for number, line in enumerate(stream, 1):
                    index = line.find(query)
                    if index < 0:
                        continue
                    if offset <= total < offset + limit:
                        start = max(0, index - 120)
                        rows.append({"path": str(path / file.relative_to(target)), "line": number,
                                     "text": line[start:start+500].rstrip("\r\n")})
                    total += 1
        return dict(rows=rows, total=total, offset=offset, nextOffset=offset+limit if offset+limit < total else None)

    def inspect(self, request):
        path, target = self.resolve(request.get("path") or ".")
        offset = max(0, int(request.get("offset") or 0))
        result = {"path": str(path), "offset": offset, "draft": bool(self.state.get("draft"))}
        if request["action"] == "list":
            limit = max(1, min(200, int(request.get("limit") or 100)))
            entries = (sorted((p.name, p) for p in target.iterdir() if not p.is_symlink())
                       if target else sorted(self.views.items()))
            total = len(entries)
            result["rows"] = [
                {"path": str(path / name), "size": p.stat().st_size,
                 "type": "directory" if p.is_dir() else "file"}
                for name, p in entries[offset:offset+limit]
            ]
        else:
            if not target or not target.is_file():
                raise ValueError("请提供可读取的文件路径。")
            limit = max(1, min(32000, int(request.get("limit") or 8000)))
            with target.open(errors="replace", newline="") as f:
                if "\0" in f.read(1024):
                    raise ValueError("二进制文件可通过 bash 工具检查。")
                f.seek(0)
                text = f.read()
            total = len(text)
            result["text"] = text[offset:offset+limit]
        return dict(result, total=total, nextOffset=offset+limit if offset+limit < total else None)

    def start(self, program, args):
        entry = {"program": program, "args": args, "command": shlex.join([program, *args])}
        prefix = f"{self.run}-{len(self.commands)+1}-{program}"
        entry["logs"] = [f"logs/{prefix}.{stream}" for stream in ("stdout", "stderr")]
        self.commands.append(entry)
        print(json.dumps(dict(event="process", phase="start", **entry)), file=sys.stderr, flush=True)
        paths = [self.base / name for name in entry["logs"]]
        self.monitor = ProcessMonitor(*paths)
        return paths

    def finish(self, code, log=None):
        entry = self.commands[-1]
        entry["exitCode"] = code
        for stream, name in zip(("stdout", "stderr"), entry["logs"]):
            path = self.base / name
            with path.open("rb") as f:
                f.seek(max(0, path.stat().st_size - (8000 if entry["program"] == "bash" else 2000)))
                entry[stream] = f.read().decode("utf8", "replace")
        if log and log.is_file():
            name = str(Path(entry["logs"][0]).with_suffix(".log"))
            with log.open("rb") as src, (self.base / name).open("xb") as dest:
                shutil.copyfileobj(src, dest)
            entry["logs"].append(name)
        record = Path(entry["logs"][0]).with_suffix(".json")
        with (self.base / record).open("x") as f:
            json.dump(entry, f)
        print(json.dumps(dict(event="process", phase="exit", **entry)), file=sys.stderr, flush=True)
        return entry

    def compiler(self, main, out, pdf=None):
        if out.is_dir():
            # A failed converter may leave a readable but incomplete PDF.
            # Only a verified artifact may occupy the result path.
            pending = out / "result.pdf"
            if pending.is_file():
                pending.replace(out / "failed.pdf")
            # Preserve the exact generated TeX with the line numbers in this run's
            # log. src/ stays editable without injecting patches into a translation.
            for path in self.root.rglob("*.tex"):
                if path.is_file():
                    target = out / "source" / path.relative_to(self.root)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    path.replace(target)
            for source, name in ((self.reference, "baseline.pdf"), (pdf, "result.pdf")):
                if source and not source.is_symlink() and source.is_file():
                    dest = out / name
                    dest.unlink(missing_ok=True)
                    try:
                        os.link(source, dest)
                    except OSError:
                        shutil.copyfile(source, dest)
            shutil.rmtree(self.build)
            out.replace(self.build)
        last = self.commands[-1] if self.commands else {}
        return dict(last, main=main, commands=self.commands,
                    logs=[name for item in self.commands for name in item["logs"]])

    def environment(self):
        # Probe in an empty working copy with the exact PATH and isolation used
        # by ordinary commands. Never load shell files from the paper.
        command = r"""
for tool in bash python3 xelatex xdvipdfmx kpsewhich biber bibtex latexmk mf-nowin gftopk gs pdftotext; do
    path=$(command -v "$tool") || path=
    version=
    if [ -n "$path" ]; then
        flag=--version
        if [ "$tool" = pdftotext ]; then flag=-v; fi
        version=$("$path" "$flag" 2>&1 | head -n 1)
    fi
    printf '%s\t%s\t%s\n' "$tool" "$path" "$version"
done
"""
        result = self.bash(command.strip(), probe_only=True)
        if result.get("exitCode") != 0:
            return dict(result, ok=False, error=result.get("error") or result.get("stderr") or "隔离环境不可用。")
        tools = {}
        for line in result["stdout"].splitlines():
            fields = line.split("\t", 2)
            if len(fields) == 3:
                name, path, version = fields
                tools[name] = {"path": path or None, "version": version or None}
        return dict(result, ok=True, tools=tools, platform=os.uname().machine, network=False,
                    writable=["src", "$TMPDIR"], readOnly=["logs", "build"])

    def build_dependency(self, request):
        """Build one requested TeX input. The agent selects the tool and verifies via check."""
        if self.paper:
            raise ValueError("请指定 LaTeX 工程。")
        path, main = self.resolve(request.get("path") or "main.tex")
        if path.parts[0] != "src" or not main or main.suffix != ".tex" or not main.is_file():
            raise ValueError("请用 path 指定 src 中的 TeX 主文件。")
        tool = request.get("tool")
        folder = main.parent.relative_to(self.root)
        steps = ["set -eu", 'build="$PWD/../build"', "cd -- " + shlex.quote(str(folder)), 'here="$PWD"']
        if tool == "metafont":
            font = request.get("font")
            if not isinstance(font, str) or not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_-]{0,90}", font):
                raise ValueError("请提供不带扩展名的字体名 font。")
            result = font + ".600pk"
            steps += ['cd "$TMPDIR"', "kpsewhich " + font + ".mf",
                      r"mf-nowin '\mode:=ljfour; nonstopmode; input " + font + ";'",
                      "gftopk " + font + ".600gf output"]
        elif tool == "biber":
            result = main.with_suffix(".bbl").name
            steps += ['biber --output-file "$TMPDIR/output.bbl" --logfile "$TMPDIR/biber.blg" "$build/scholar.bcf"',
                      'mv "$TMPDIR/output.bbl" "$TMPDIR/output"']
        elif tool == "bibtex":
            result = main.with_suffix(".bbl").name
            steps += ['cp "$build/scholar.aux" "$TMPDIR/scholar.aux"', 'cd "$TMPDIR"',
                      'BIBINPUTS="$here:" BSTINPUTS="$here:" bibtex scholar', 'mv scholar.bbl output']
        else:
            raise ValueError("请指定 biber、bibtex 或 metafont。")
        steps += ['test -s "$TMPDIR/output"', 'mv -- "$TMPDIR/output" "$here"/' + shlex.quote(result)]
        response = self.bash("\n".join(steps), atomic=True)
        response["ok"] = response.get("exitCode") == 0 and not response.get("error")
        if response["ok"]:
            response["artifact"] = (path.parent / result).as_posix()
        return response

    def bash(self, command, probe_only=False, atomic=False):
        if not command.strip() or "\0" in command:
            raise ValueError("请输入命令。")
        before = source_files(self.root)
        work = self.root.parent / "work"
        work.mkdir()
        edited = work / "src"
        shutil.copytree(self.root, edited)
        bins = sorted(Path("/usr/local/texlive").glob("20??/bin/x86_64-linux"), reverse=True)
        env = dict(PATH=":".join(map(str, [*bins, "/usr/bin", "/bin"])), HOME="/tmp", TMPDIR="/tmp", LANG="C.UTF-8")
        probe = bubblewrap_probe(env)
        shell = ["/bin/bash", "--noprofile", "--norc", "-c", command]
        if probe is None:
            backend = "bubblewrap"
            setup = bash_limits
            argv = ["/usr/bin/bwrap", "--unshare-all", "--die-with-parent", "--new-session",
                    "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"]
            for path in ("/usr/bin", "/usr/lib", "/usr/lib64", "/usr/share", "/usr/local/texlive",
                         "/etc/fonts", "/etc/texmf", "/etc/ld.so.cache", "/var/cache/fontconfig",
                         "/var/lib/texmf"):
                argv += ["--ro-bind-try", path, path]
            for directory in ("bin", "lib", "lib64"):
                argv += ["--symlink", "usr/" + directory, "/" + directory]
            argv += ["--bind", str(edited), "/work/src", "--ro-bind", str(self.logs), "/work/logs",
                     "--ro-bind", str(self.build), "/work/build", "--chdir", "/work/src", *shell]
        else:
            backend = "landlock+seccomp"
            scratch = work / "tmp"
            scratch.mkdir(mode=0o700)
            (work / "logs").symlink_to(self.logs)
            (work / "build").symlink_to(self.build)
            env.update(HOME=str(scratch), TMPDIR=str(scratch))
            argv = shell

            def setup():
                restrict(Path(shell[0]), edited, scratch, evidence=(self.logs, self.build))

        stdout, stderr = self.start("bash", ["-c", command])
        self.commands[-1]["sandbox"] = backend
        if probe:
            self.commands[-1]["sandboxProbe"] = probe
            self.commands[-1]["sandboxNote"] = "已改用 Landlock + seccomp 隔离。chmod 不生效，临时文件请用 $TMPDIR。"
        timed_out = False
        failure = None
        with stdout.open("xb") as out, stderr.open("xb") as err:
            try:
                code = isolated_process(argv, env, out, err, edited, setup, self.monitor)
            except subprocess.TimeoutExpired:
                timed_out, code = True, 124
            except (OSError, subprocess.SubprocessError) as exc:
                code = 125
                failure = f"无法启动 {backend} 隔离，未执行命令。{exc}"
                err.write(failure.encode())
        result = dict(self.finish(code), command=command, changes=[])
        if failure:
            return dict(result, error=failure, failureKind="sandbox", alternatives=["read", "search", "edit", "write"])
        if timed_out:
            return dict(result, error="命令超时，未保存修改。", failureKind="timeout")
        if code:
            result["failureKind"] = "command"
        if probe_only or atomic and code:
            return result
        return self.commit_edit(edited, before, result)

    def commit_edit(self, edited, before, result):
        try:
            changes = draft_changes(self.root, edited, before)
        except (OSError, ValueError) as exc:
            return dict(result, error=str(exc))
        if changes:
            revision = "src-" + str(time.time_ns())
            edited.replace(self.snapshot(revision))
            self.state["diff"] = changes[:100]
            self.state["diffTotal"] = len(changes)
            self.save("draft", revision)
        return dict(result, changes=changes[:100], total=len(changes), draft=bool(self.state.get("draft")))

    def project_result(self, action, request):
        rows = []
        for current, directories, names in os.walk(self.root, followlinks=False):
            for name in directories:
                path = Path(current) / name
                if path.is_symlink():
                    raise ValueError("不支持链接。")
            for name in names:
                path = Path(current) / name
                if path.is_symlink():
                    raise ValueError("不支持链接。")
                rows.append({"path": str(path.relative_to(self.root)), "size": path.stat().st_size})
        rows.sort(key=lambda row: row["path"])
        total = self.state.get("diffTotal", 0)
        offset = max(0, int(request.get("offset") or 0))
        limit = max(1, min(200, int(request.get("limit") or 100)))
        capabilities = ["status", "diff", "report", "list", "read", "search", "edit", "write", "environment", "bash"]
        if not self.paper:
            capabilities += ["build", "check", "reset"]
        status = {"ok": True, "paper": self.paper, "draft": bool(self.state.get("draft")),
                  "capabilities": capabilities, "revision": self.revision,
                  "files": rows[offset:offset+limit], "total": len(rows), "changesTotal": total,
                  "offset": offset, "nextOffset": offset+limit if offset+limit < len(rows) else None}
        if not self.paper:
            status["archiveHash"] = self.state.get("sha")
            status["approved"] = self.state.get("approved")
            status["build"] = [path.name for path in sorted(self.build.iterdir())
                               if not path.is_symlink() and path.is_file()]
        if action == "status":
            return status
        return dict(status, summary={
            "files": len(rows), "bytes": sum(row["size"] for row in rows),
            "changes": total, "draft": bool(self.state.get("draft"))
        })

    def handle(self, request):
        action = request.get("action")
        if action in ("list", "read"):
            return self.inspect(request)
        if action == "bash":
            return self.bash(request.get("command", ""))
        if action == "build":
            return self.build_dependency(request)
        if action == "environment":
            return self.environment()
        if action == "search":
            return self.search(request)
        if action in ("write", "edit"):
            before = source_files(self.root)
            edited = self.root.parent / "edited"
            shutil.copytree(self.root, edited)
            self.edit_file(request, edited)
            return self.commit_edit(edited, before, {"path": request["path"]})
        if action == "reset":
            self.state.pop("diff", None)
            self.state.pop("diffTotal", None)
            self.save("draft", None)
            return {"ok": True, "draft": False}
        if action == "diff":
            return {"ok": True, "changes": self.state.get("diff", []), "total": self.state.get("diffTotal", 0)}
        if action in ("status", "report"):
            return self.project_result(action, request)
        raise ValueError("未知任务操作。")
