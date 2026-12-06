from __future__ import annotations

_BOOTSTRAP_TEMPLATE = '''\
import builtins as _dc_b, io as _dc_io, os as _dc_os, posixpath as _dc_pp
import sys as _dc_sys
_DC_ROOT = {project_root!r}
_DC_TMP = _dc_os.path.join(_DC_ROOT, ".dc_tmp")
_dc_sys.argv = ["-"]  # 与旧 stdin 模式一致（-c 模式默认是 ['-c']）

def _dc_fix_str(s):
    if not s or _dc_os.path.isabs(s):
        return s
    n = _dc_pp.normpath(s.replace("\\\\", "/"))
    if n == ".dc_tmp" or n.startswith(".dc_tmp/"):
        rest = n[7:].lstrip("/")
        return _dc_os.path.join(_DC_TMP, *rest.split("/")) if rest else _DC_TMP
    return s

def _dc_fix(p):
    try:
        s = _dc_os.fspath(p)
    except TypeError:
        return p
    if isinstance(s, bytes):
        t = s.decode("utf-8", "surrogateescape")
        r = _dc_fix_str(t)
        return p if r is t else r.encode("utf-8", "surrogateescape")
    r = _dc_fix_str(s)
    return p if r is s else r

# 包装器用可调用对象而非 Python 函数：pathlib._NormalAccessor 把 os.stat/
# os.open 等抓成类属性（3.9/3.10），Python 函数经实例访问会变绑定方法多塞
# 一个 self（实证 TypeError: open() takes at most 3 positional arguments
# (4 given)）；可调用对象不是描述符，不会被绑定。
class _dc_W1:
    __slots__ = ("fn",)
    def __init__(self, fn):
        self.fn = fn
    def __call__(self, p, *a, **k):
        return self.fn(_dc_fix(p), *a, **k)

class _dc_W1d:
    __slots__ = ("fn",)
    def __init__(self, fn):
        self.fn = fn
    def __call__(self, p=_dc_os.curdir, *a, **k):
        return self.fn(_dc_fix(p), *a, **k)

class _dc_W2:
    __slots__ = ("fn",)
    def __init__(self, fn):
        self.fn = fn
    def __call__(self, p, q, *a, **k):
        return self.fn(_dc_fix(p), _dc_fix(q), *a, **k)

_dc_open = _dc_io.open
_dc_b.open = _dc_W1(_dc_open)
_dc_io.open = _dc_b.open
for _dc_n in ("stat", "lstat", "mkdir", "makedirs", "remove", "unlink",
              "rmdir", "chdir", "access", "open", "truncate", "utime",
              "readlink"):
    setattr(_dc_os, _dc_n, _dc_W1(getattr(_dc_os, _dc_n)))
for _dc_n in ("listdir", "scandir"):
    setattr(_dc_os, _dc_n, _dc_W1d(getattr(_dc_os, _dc_n)))
for _dc_n in ("rename", "replace", "link", "symlink"):
    setattr(_dc_os, _dc_n, _dc_W2(getattr(_dc_os, _dc_n)))
# cmd/shell 执行保持原样（2026-11-16 用户定调）：不补丁 subprocess.Popen /
# os.system、不做命令串替换——只在上方 Python IO 层拦截。
'''

_EXEC_TAIL = (
    "import sys as _dc_s; "
    "exec(compile(_dc_s.stdin.read(), '<stdin>', 'exec'))"
)


def build_bootstrap(project_root: str) -> str:
    return _BOOTSTRAP_TEMPLATE.format(project_root=project_root) + _EXEC_TAIL
