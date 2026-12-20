"""Shared Linux file and syscall isolation for TeX and the private command runner."""
import ctypes as C
import os
from pathlib import Path
import resource


def restrict(binary, src, out, *, evidence=None):
    # Compiler processes get a single executable, never fork or create sockets.
    # Shell commands additionally need pipelines, editor temp files and TeX tools.
    shell = evidence is not None
    if os.uname().machine != "x86_64":
        raise OSError("unsupported platform")
    libc = C.CDLL(None, use_errno=True)
    sc = C.CDLL("libseccomp.so.2")
    if libc.prctl(1, 9, 0, 0, 0):  # PR_SET_PDEATHSIG, stop if Zotero cancels the worker
        raise OSError("cannot configure parent exit")
    if libc.syscall(444, 0, 0, 1) < 3 or libc.prctl(38, 1, 0, 0, 0):
        raise OSError("Landlock unavailable")
    fields = C.c_uint64((1 << 15) - 1)
    fd = libc.syscall(444, C.byref(fields), 8, 0)
    if fd < 0:
        raise OSError("Landlock rules unavailable")

    def allow(name, bits):
        p = Path(name)
        if not p.exists():
            return
        descriptor = os.open(p, os.O_PATH | os.O_CLOEXEC)
        try:
            rule = (C.c_uint64 * 2)(bits, descriptor)
            if libc.syscall(445, fd, 1, C.byref(rule), 0):
                raise OSError("Landlock rule failed")
        finally:
            os.close(descriptor)

    # EXECUTE=1, WRITE_FILE=2, READ_FILE=4, READ_DIR=8,
    # REMOVE_FILE=32, MAKE_REG=256, TRUNCATE=16384.
    for name in (
        src,
        "/usr/lib",
        "/usr/lib64",
        "/usr/share/texlive",
        "/usr/share/texmf",
        "/var/lib/texmf",
        "/etc/texmf",
        "/etc/fonts",
        "/usr/share/fonts",
        "/var/cache/fontconfig",
        "/usr/share/fontconfig",
        "/usr/share/locale",
    ):
        allow(name, 12)
    if shell:
        for path in evidence:
            allow(path, 12)
        for path in ("/usr/bin", "/usr/lib", "/usr/lib64", "/usr/local/texlive"):
            allow(path, 13)
        allow("/usr/share", 12)
        # No special files. Permit renaming within the private trees only.
        write_tree = 12 | 2 | 16 | 32 | 128 | 256 | 4096 | 8192 | 16384
        allow(src, write_tree)
        allow(out, write_tree | 1)
    if str(binary).startswith("/usr/local/texlive/"):
        allow(binary.parents[2], 12)
    allow(binary, 5)
    allow("/lib64/ld-linux-x86-64.so.2", 5)
    allow("/etc/ld.so.cache", 4)
    allow("/dev/null", 6)
    allow("/dev/urandom", 4)
    if not shell:
        allow(out, 12 | 2 | 32 | 256 | 16384)
    if libc.syscall(446, fd, 0):
        raise OSError("Landlock enforcement failed")
    os.close(fd)
    resource.setrlimit(resource.RLIMIT_AS, (1200 * 1024**2,) * 2)
    resource.setrlimit(resource.RLIMIT_CPU, (30, 30))
    resource.setrlimit(resource.RLIMIT_FSIZE, (64 * 1024**2,) * 2)
    resource.setrlimit(resource.RLIMIT_NOFILE, (100, 100))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    sc.seccomp_init.restype = C.c_void_p
    ctx = C.c_void_p(sc.seccomp_init(0x50001))  # EPERM
    if not ctx:
        raise OSError("seccomp unavailable")
    calls = """execve read write readv writev pread64 pwrite64 open openat close dup dup2 dup3
        access faccessat faccessat2 newfstatat stat fstat lstat statx statfs fstatfs
        getdents64 readlink readlinkat getcwd lseek fcntl ioctl unlink unlinkat
        mmap mprotect munmap madvise mremap brk arch_prctl set_tid_address set_robust_list
        rseq futex sched_getaffinity rt_sigaction rt_sigprocmask rt_sigreturn sigaltstack
        getpid getppid getuid getgid geteuid getegid gettid getgroups uname getrandom
        getrlimit getrusage time gettimeofday times clock_gettime clock_getres
        exit exit_group""".split()
    if shell:
        # Descendants inherit both policies. Never grant signal, ptrace, mount,
        # process-group changes, socket, io_uring, chmod or chown syscalls.
        calls += """fork vfork wait4 waitid pipe pipe2 poll ppoll select pselect6
            getpgrp getpgid getsid getresuid getresgid sysinfo getcpu chdir fchdir
            umask mkdir mkdirat rmdir rename renameat renameat2 symlink symlinkat
            ftruncate fsync fdatasync sendfile copy_file_range close_range
            nanosleep clock_nanosleep alarm setitimer getitimer
            sched_yield restart_syscall rt_sigsuspend rt_sigtimedwait""".split()

    class Compare(C.Structure):
        _fields_ = [("arg", C.c_uint), ("op", C.c_uint),
                    ("mask", C.c_uint64), ("value", C.c_uint64)]

    def filtered(name, condition):
        n = sc.seccomp_syscall_resolve_name(name)
        if n < 0 or sc.seccomp_rule_add_array(ctx, 0x7fff0000, n, 1, C.byref(condition)):
            raise OSError("seccomp filter unavailable")

    filtered(b"prlimit64", Compare(0, 4, 0, 0))  # self only
    if shell:
        filtered(b"prctl", Compare(0, 4, 15, 0))  # PR_SET_NAME used by Biber
        # This workspace does not support ACLs. Editors can use their normal
        # fallback when extended attributes are unsupported.
        for name in (b"fgetxattr", b"fsetxattr", b"fremovexattr"):
            if sc.seccomp_rule_add(ctx, 0x5005f, sc.seccomp_syscall_resolve_name(name), 0):
                raise OSError("seccomp ACL filter unavailable")
        # PAR (standalone Biber) and sed restore file modes. Landlock cannot
        # confine chmod to the draft, so emulate it without touching any inode.
        for name in (b"chmod", b"fchmod", b"fchmodat", b"fchmodat2"):
            n = sc.seccomp_syscall_resolve_name(name)
            if n >= 0 and sc.seccomp_rule_add(ctx, 0x50000, n, 0):  # ERRNO(0)
                raise OSError("seccomp mode emulation failed")
        # glibc uses clone after ENOSYS. Disallow CLONE_PARENT and namespaces.
        filtered(b"clone", Compare(0, 7, 0x7e028000, 0))
        if sc.seccomp_rule_add(ctx, 0x50026, sc.seccomp_syscall_resolve_name(b"clone3"), 0):
            raise OSError("seccomp process rules unavailable")
    for call in set(calls):
        n = sc.seccomp_syscall_resolve_name(call.encode())
        if n >= 0 and sc.seccomp_rule_add(ctx, 0x7FFF0000, n, 0):
            raise OSError("seccomp rule failed")
    if sc.seccomp_load(ctx):
        raise OSError("seccomp enforcement failed")
