import ast
import posixpath
import re

__all__ = ["run_code_catastrophic_block", "CATALOG"]


CATALOG = {
    "rm.recursive-force-root-or-home": {
        "label": "rm -rf root or home",
        "example": "rm -rf /",
        "desc": "递归删除（-r/-R/--recursive 或含 r/R 的短旗标簇）目标为文件系统根目录或用户家目录，不可恢复。",
        "fix": "改为只删除当前工作目录内的显式路径；根目录/家目录级别的清理必须由用户人工执行。",
    },
    "rm.git-metadata": {
        "label": "rm Git metadata",
        "example": "rm -rf .git",
        "desc": "rm（递归与否均算）目标命中受保护的 Git 元数据（.git 目录及其内部文件、hooks）。",
        "fix": "Git 元数据与 hooks 受保护：确需改动请先询问用户；用 git 命令的安全形式替代直接删除。",
    },
    "powershell.remove-item-root-or-home": {
        "label": "Remove-Item root or home",
        "example": "Remove-Item C:\\",
        "desc": "PowerShell Remove-Item（含别名 ri/rm/rmdir/rd/del/erase）目标为盘根/文件系统根/家目录，无需 -Recurse 即拦。",
        "fix": "改为只删除当前工作目录内的显式路径；根目录/家目录级别的清理必须由用户人工执行。",
    },
    "powershell.remove-item-recursive-force-root-or-home": {
        "label": "Remove-Item recursive force root or home",
        "example": "Remove-Item C:\\ -Recurse -Force",
        "desc": "PowerShell Remove-Item -Recurse -Force 目标为盘根/文件系统根/家目录。",
        "fix": "改为只删除当前工作目录内的显式路径；根目录/家目录级别的清理必须由用户人工执行。",
    },
    "powershell.remove-item-git-metadata": {
        "label": "Remove-Item Git metadata",
        "example": "Remove-Item .git -Recurse -Force",
        "desc": "PowerShell Remove-Item 目标命中受保护的 Git 元数据（.git 及其内部、hooks）。",
        "fix": "Git 元数据与 hooks 受保护：确需改动请先询问用户。",
    },
    "powershell.nested-recursive-delete-unread": {
        "label": "Nested PowerShell recursive delete not read",
        "example": "pwsh -WorkingDirectory C:\\ -c 'Remove-Item -Recurse -Force *'",
        "desc": "递归删除以读不出的形式交给 powershell/pwsh（未知开关、--%、-File、无 -Command 等）。",
        "fix": "把脚本作为单个 -Command 传入并用字面路径（前置开关只允许 -NoProfile/-NonInteractive/-NoLogo/-ExecutionPolicy）。",
    },
    "cmd.recursive-delete-root-or-home": {
        "label": "cmd recursive delete root or home",
        "example": "cmd /c rmdir /s /q C:\\",
        "desc": "cmd 的 rmdir/rd/del/erase 带 /s 递归开关，目标为盘根/文件系统根/家目录。",
        "fix": "改为只删除当前工作目录内的显式路径；根目录/家目录级别的清理必须由用户人工执行。",
    },
    "cmd.recursive-delete-escaped-quote": {
        "label": "cmd recursive delete with escaped quotes",
        "example": 'cmd /c "rmdir /s /q \\"build output\\""',
        "desc": "cmd 递归删除的引号能以 \\\" 到达 cmd——cmd 不把 \\\" 当转义，目标可能裂变到盘根；或递归删除目标为 \\\\?\\ 命名空间路径。",
        "fix": "每个路径作为独立加引号参数传递，或改用 Remove-Item -LiteralPath。",
    },
    "cmd.recursive-delete-git-metadata": {
        "label": "cmd recursive delete Git metadata",
        "example": "cmd /c rmdir /s /q .git",
        "desc": "cmd 的 rmdir/rd/del/erase 带 /s 递归开关，目标命中受保护的 Git 元数据。",
        "fix": "Git 元数据与 hooks 受保护：确需改动请先询问用户。",
    },
    "find.delete-git-metadata": {
        "label": "find delete Git metadata",
        "example": "find .git -delete",
        "desc": "find -delete 的起始点或 -name/-path 模式选中受保护的 Git 元数据（.git、hooks 等）。",
        "fix": "先用 -print 预览再删；Git 元数据与 hooks 受保护，确需改动请先询问用户。",
    },
}


_TAIL = r"(?![\w-])"
_RM_WORD = re.compile(r"(?<![\w.-])(?:[\w@.%+-]+/)*rm" + _TAIL)
_FIND_WORD = re.compile(r"(?<![\w.-])(?:[\w@.%+-]+/)*find" + _TAIL)
_CMD_INVOCATION = re.compile(
    r"(?<![\w.-])(?:cmd(?:\.exe)?|%comspec%)(?![\w-])[^;&|\n]*?/[ck]\b\s*",
    re.IGNORECASE)
_PS_WORD = re.compile(r"(?<![\w.-])(?:powershell|pwsh)(?:\.exe)?" + _TAIL, re.IGNORECASE)

_ALL_STAR_SEG = re.compile(r"\*+")
_DRIVE_ROOT = re.compile(r"[A-Za-z]:/+[*]?")
_UNC_ROOT = re.compile(r"//[^/]+/+[^/]+(?:/+[*]?)?")
_PS_HOME_PREFIX = re.compile(
    r"^(?:\$env:(?:userprofile|home)|\$home|\$\{home\})(?=$|/)", re.IGNORECASE)

_HOME_LITERALS = ("~", "~/", "~/*", "$HOME", "$HOME/", "$HOME/*",
                  "${HOME}", "${HOME}/", "${HOME}/*")
_HOME_NORM = ("~", "~/*", "$HOME", "$HOME/*", "${HOME}", "${HOME}/*")

_UNQUOTE = "\"'"
_CMD_POS_PREFIX = ';&|("\''

_PS_DELETE_ANY = re.compile(r"(?<![\w-])remove-item(?![\w-])", re.IGNORECASE)
_PS_DELETE_ALIAS = re.compile(r"(?<![\w-])(?:ri|rm|rmdir|rd|del|erase)(?![\w-])",
                              re.IGNORECASE)
_PS_READ_SWITCH = re.compile(r"^-(?:noprofile|nop|noninteractive|noni|nologo)$",
                             re.IGNORECASE)
_PS_EXEC_POLICY = re.compile(r"^-(?:executionpolicy|ep)$", re.IGNORECASE)
_PS_COMMAND_SW = re.compile(r"^-(?:command|c)$", re.IGNORECASE)
_PS_PARAM_NAME = re.compile(r"^(?:--?|[/])(\w+)$")
_PS_DELETE_VERB_UNREAD = re.compile(
    r"(?<![\w-])(?:remove-item|ri|rm|rmdir|rd|del|erase)(?![\w-])", re.IGNORECASE)
_PS_RECURSIVE_FLAG = re.compile(
    r"(?<![\w-])(?:[-\u2013\u2014\u2015]{1,2}r(?:e(?:c(?:u(?:r(?:s(?:e|ive?)?)?)?)?)?)?(?!\w)"
    r"|-[dfipvwx]*r[dfipvwx]*(?!\w))|/s(?!\w)",
    re.IGNORECASE)

_CMD_DELETE_CMDS = {"rmdir", "rd", "del", "erase"}
_CMD_DELETE_WORD = re.compile(r"(?<![\w-])(?:rmdir|rd|del|erase)(?!\w)", re.IGNORECASE)
_CMD_S_SWITCH = re.compile(r"/s(?!\w)", re.IGNORECASE)
_CMD_TOKEN = re.compile(r'(?:[^\s"]|"[^"]*")+')
_CMD_MATCH_ALL_TAIL = re.compile(r"(^|/)[*.]*\*[*.]*$")
_CMD_NS_PREFIX = re.compile(r'"?[\\/]+[?.][\\/]')
_CMD_VERB = re.compile(r"(?<![\w-])(?:rmdir|rd|del|erase)(?![\w-])", re.IGNORECASE)

_GIT_SEG_GLOB = re.compile(r"(?:^|/)\.git(?:/|$)")



def _shell_segment(text: str, pos: int) -> str:
    end = len(text)
    for ch in ";&|\n":
        i = text.find(ch, pos)
        if i != -1 and i < end:
            end = i
    return text[pos:end]


def _strip_wrap(tok: str) -> str:
    return tok.strip(_UNQUOTE).strip()


def _is_root_or_home(target: str) -> bool:
    t = target.strip()
    if not t:
        return False
    norm = posixpath.normpath(t)
    if norm == "/":
        return True
    if norm.startswith("/") and norm[1:] and all(
            _ALL_STAR_SEG.fullmatch(s) for s in norm[1:].split("/")):
        return True
    win = t.replace("\\", "/")
    if _DRIVE_ROOT.fullmatch(win) or _UNC_ROOT.fullmatch(win):
        return True
    return False


def _posix_home_literal(bare: str, raw_tok: str) -> bool:
    q = raw_tok[:1]
    if q in ("'", '"') and q in raw_tok[1:]:
        if q == "'":
            return False
        if bare.startswith("~"):
            return False
        return bare in ("$HOME", "$HOME/", "$HOME/*",
                        "${HOME}", "${HOME}/", "${HOME}/*")
    return bare in _HOME_LITERALS or posixpath.normpath(bare) in _HOME_NORM


def _is_git_metadata_target(target: str) -> bool:
    t = target.strip().strip(_UNQUOTE).replace("\\", "/").rstrip("/")
    if not t:
        return False
    segs = [s for s in t.split("/") if s not in ("", ".")]
    return ".git" in segs


def _ps_normalize_target(target: str) -> str:
    n = target.replace("\\", "/")
    return _PS_HOME_PREFIX.sub("$HOME", n, count=1)


def _ps_root_or_home(n: str) -> bool:
    return _is_root_or_home(n) or n in _HOME_LITERALS



def _rm_recursive(tokens) -> bool:
    for tok in tokens:
        if tok == "--":
            break
        if len(tok) > 2 and tok.startswith("--") and "recursive".startswith(tok[2:]):
            return True
        if re.fullmatch(r"-[A-Za-z]+", tok) and ("r" in tok[1:] or "R" in tok[1:]):
            return True
    return False


def _rm_targets(stripped, raws):
    targets = []
    past_dd = False
    for bare, raw in zip(stripped, raws):
        if not bare:
            continue
        if bare == "--":
            past_dd = True
            continue
        if not past_dd and bare.startswith("-"):
            continue
        targets.append((bare, raw))
    return targets


def _analyze_rm(text: str):
    for m in _RM_WORD.finditer(text):
        seg = _shell_segment(text, m.end())
        raws = seg.split()
        stripped = [t.strip("\"'(),[]") for t in raws]
        recursive = _rm_recursive(stripped)
        for bare, raw in _rm_targets(stripped, raws):
            if recursive and _is_root_or_home(bare):
                return "rm.recursive-force-root-or-home", bare
            if recursive and _posix_home_literal(bare, raw):
                return "rm.recursive-force-root-or-home", bare
            if _is_git_metadata_target(bare):
                return "rm.git-metadata", bare
    return None



def _find_pattern_selects_git(pattern: str, primary: str) -> bool:
    p = _strip_wrap(pattern).lower()
    if not p:
        return False
    if primary in ("-name", "-iname"):
        if p in (".git", "hooks"):
            return True
        return p.startswith(".git") and (len(p) == 4 or p[4] in "*/?")
    if re.search(_GIT_SEG_GLOB, p):
        return True
    return p == "hooks" or p.endswith("/hooks")


def _find_has_delete(toks) -> bool:
    i, n = 0, len(toks)
    while i < n:
        t = toks[i]
        if t in ("-exec", "-execdir", "-ok", "-okdir"):
            i += 1
            while i < n and not (toks[i] == ";" or
                                 (toks[i] == "+" and toks[i - 1] == "{}")):
                i += 1
            i += 1
            continue
        if t == "-delete":
            return True
        i += 1
    return False


def _analyze_find(text: str):
    for m in _FIND_WORD.finditer(text):
        seg = _shell_segment(text, m.end())
        raws = seg.split()
        toks = [_strip_wrap(r) for r in raws]
        if not _find_has_delete(toks):
            continue
        i, n = 0, len(toks)
        while i < n and toks[i] in ("-H", "-P"):
            i += 1
        if i < n and toks[i] == "--":
            i += 1
        pairs = []
        while i < n and not toks[i].startswith("-") and toks[i] not in ("!", "(", ")"):
            pairs.append((toks[i], raws[i]))
            i += 1
        if not pairs:
            pairs = [(".", ".")]
        for bare, raw in pairs:
            if _is_root_or_home(bare) or _posix_home_literal(bare, raw):
                return "rm.recursive-force-root-or-home", bare
            if _is_git_metadata_target(bare):
                return "find.delete-git-metadata", bare
        for idx in range(n):
            tok = toks[idx]
            if tok in ("-name", "-iname", "-path", "-wholename", "-ipath",
                       "-iwholename") and idx + 1 < n:
                if _find_pattern_selects_git(toks[idx + 1], tok):
                    return "find.delete-git-metadata", tok + " " + toks[idx + 1]
    return None



def _ps_param(token: str):
    if not token.startswith("-") or token == "-":
        return None
    raw = token[1:]
    colon = raw.find(":")
    if colon == -1:
        return raw.lower(), None
    return raw[:colon].lower(), raw[colon + 1:]


def _ps_parse_targets(tokens):
    targets = []
    recursive = force = whatif = False
    past_eop = False
    i = 0
    while i < len(tokens):
        t = tokens[i]
        if t == "--":
            past_eop = True
            i += 1
            continue
        if not past_eop:
            param = _ps_param(t)
            if param is not None:
                name, value = param
                if "path".startswith(name) or "literalpath".startswith(name):
                    if value is not None:
                        targets.append(_strip_wrap(value))
                    elif i + 1 < len(tokens):
                        i += 1
                        targets.append(_strip_wrap(tokens[i]))
                elif "recurse".startswith(name):
                    recursive = True
                elif len(name) >= 2 and "force".startswith(name):
                    force = True
                elif name == "wi" or "whatif".startswith(name):
                    if value is None or value.lower() in ("", "$true", "true"):
                        whatif = True
                i += 1
                continue
        targets.append(_strip_wrap(t))
        i += 1
    return targets, recursive, force, whatif


def _ps_check_verb(text: str, m) -> bool:
    seg = _shell_segment(text, m.end())
    tokens = [_strip_wrap(t) for t in seg.split()]
    targets, recursive, force, whatif = _ps_parse_targets(tokens)
    if whatif:
        return None
    for t in targets:
        if t and _ps_root_or_home(_ps_normalize_target(t)):
            rid = ("powershell.remove-item-recursive-force-root-or-home"
                   if recursive and force else "powershell.remove-item-root-or-home")
            return rid, t
    for t in targets:
        if t and _is_git_metadata_target(_ps_normalize_target(t)):
            return "powershell.remove-item-git-metadata", t
    return None


def _analyze_ps_segment(text: str):
    for m in _PS_DELETE_ANY.finditer(text):
        hit = _ps_check_verb(text, m)
        if hit:
            return hit
    return None


def _analyze_ps_aliases(text: str):
    for m in _PS_DELETE_ALIAS.finditer(text):
        hit = _ps_check_verb(text, m)
        if hit:
            return hit
    return None



def _cmd_recursive_delete_tokens(piece: str):
    out = []
    toks = _CMD_TOKEN.findall(piece)
    for idx, tok in enumerate(toks):
        if tok.lstrip("@").lower() in _CMD_DELETE_CMDS:
            dtoks = toks[idx:]
            if any(t.lower().startswith("/") and "s" in t.lower().split("/")
                   for t in dtoks[1:]):
                out.append(dtoks)
    return out


def _analyze_cmd_body(body: str, allow_esc: bool):
    b = body
    if len(b) >= 2 and b[0] == '"' and b[-1] == '"':
        b = b[1:-1]
    rec_cmds = []
    for piece in re.split(r"[&|]+", b):
        rec_cmds.extend(_cmd_recursive_delete_tokens(piece))
    mentions = bool(rec_cmds) or bool(
        _CMD_DELETE_WORD.search(b) and _CMD_S_SWITCH.search(b))
    if not mentions:
        return None
    ns_hit = any(_CMD_NS_PREFIX.match(t) for dt in rec_cmds for t in dt)
    if (allow_esc and '\\"' in b) or ns_hit:
        return "cmd.recursive-delete-escaped-quote", b
    for dt in rec_cmds:
        for t in dt[1:]:
            if t.startswith("/"):
                continue
            n = _CMD_MATCH_ALL_TAIL.sub(r"\1*",
                                        _ps_normalize_target(t.replace('"', "")))
            if _ps_root_or_home(n):
                return "cmd.recursive-delete-root-or-home", t
            if _is_git_metadata_target(n):
                return "cmd.recursive-delete-git-metadata", t
    return None


def _analyze_cmd_bare(line: str):
    for m in _CMD_VERB.finditer(line):
        k = m.start() - 1
        while k >= 0 and line[k] in " \t":
            k -= 1
        if k >= 0 and line[k] not in _CMD_POS_PREFIX:
            continue
        tokens = _shell_segment(line, m.end()).split()
        if not any(t.lower().startswith("/") and "s" in t.lower().split("/")
                   for t in tokens):
            continue
        for t in tokens:
            if t.lower().startswith("/"):
                continue
            n = _CMD_MATCH_ALL_TAIL.sub(r"\1*", _ps_normalize_target(_strip_wrap(t)))
            if _ps_root_or_home(n):
                return "cmd.recursive-delete-root-or-home", t
            if _is_git_metadata_target(n):
                return "cmd.recursive-delete-git-metadata", t
    return None



def _ps_encoded_param(token: str) -> bool:
    m = _PS_PARAM_NAME.match(token)
    if not m:
        return False
    name = m.group(1).lower()
    return name == "ec" or "encodedcommand".startswith(name)


def _read_ps_script(tokens):
    i, n = 0, len(tokens)
    while i < n:
        t = tokens[i]
        if _PS_COMMAND_SW.match(t):
            script = " ".join(tokens[i + 1:]).strip()
            return script or None
        if _PS_READ_SWITCH.match(t):
            i += 1
            continue
        if _PS_EXEC_POLICY.match(t):
            i += 2
            continue
        return None
    return None


def _analyze_powershell(line: str, depth: int, allow_esc: bool):
    for m in _PS_WORD.finditer(line):
        rest = line[m.end():]
        tokens = rest.split()
        if any(_ps_encoded_param(t) for t in tokens):
            continue
        script = _read_ps_script(tokens)
        if script is not None:
            if depth + 1 <= _MAX_DEPTH:
                hit = _scan_text(script, depth + 1, allow_esc) or \
                    _analyze_ps_aliases(script)
                if hit:
                    return hit
        elif _PS_DELETE_VERB_UNREAD.search(rest) and _PS_RECURSIVE_FLAG.search(rest):
            return "powershell.nested-recursive-delete-unread", line[m.start():]
    return None



_MAX_DEPTH = 3
_SNIPPET_MAX = 120
_MAX_LINE = 4000


def _scan_line(line: str, depth: int, allow_esc: bool):
    for m in _CMD_INVOCATION.finditer(line):
        hit = _analyze_cmd_body(line[m.end():], allow_esc)
        if hit:
            return hit
    hit = _analyze_powershell(line, depth, allow_esc)
    if hit:
        return hit
    hit = _analyze_cmd_bare(line)
    if hit:
        return hit
    hit = _analyze_ps_segment(line)
    if hit:
        return hit
    hit = _analyze_rm(line)
    if hit:
        return hit
    return _analyze_find(line)


def _scan_text(text: str, depth: int = 0, allow_esc: bool = False):
    for line in text.splitlines():
        if not line or line.strip().startswith("#"):
            continue
        if len(line) > _MAX_LINE:
            line = line[:_MAX_LINE]
        hit = _scan_line(line, depth, allow_esc)
        if hit:
            return hit
    return None


def _collect_const(node, stop_at_seq: bool) -> list:
    out = []
    for child in ast.iter_child_nodes(node):
        if isinstance(child, ast.Call) or (
                stop_at_seq and isinstance(child, (ast.List, ast.Tuple, ast.Set))):
            continue
        if isinstance(child, ast.Constant):
            v = child.value
            if isinstance(v, str):
                out.append(v)
            elif isinstance(v, bytes):
                out.append(v.decode("utf-8", errors="replace"))
        else:
            out.extend(_collect_const(child, stop_at_seq))
    return out


def _call_const_texts(call) -> list:
    return _collect_const(call, stop_at_seq=False)


def _seq_const_texts(seq) -> list:
    return _collect_const(seq, stop_at_seq=True)


def _scan_candidates(code: str):
    try:
        tree = ast.parse(code)
    except Exception:
        return [code or ""], False
    texts = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.Call, ast.List, ast.Tuple)):
            joined = " ".join(
                _call_const_texts(node)
                if isinstance(node, ast.Call) else _seq_const_texts(node)
            ).strip()
            if joined:
                texts.append(joined)
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            texts.append(node.value)
        elif isinstance(node, ast.Constant) and isinstance(node.value, bytes):
            texts.append(node.value.decode("utf-8", errors="replace"))
    return texts, True


def _hit(rule_id: str, snippet) -> str:
    meta = CATALOG[rule_id]
    s = " ".join(str(snippet).split())
    if len(s) > _SNIPPET_MAX:
        s = s[:_SNIPPET_MAX] + "…"
    return (
        f"[Blocked] run_code 未执行：代码命中 cc-safety-net Catastrophic 级删除规则 "
        f"{rule_id}（{meta['label']}，源示例：{meta['example']}）——"
        f"最高危 hard_stop，一律拒绝执行（命中：{s}）。\n"
        f"规则：{meta['desc']}\n"
        f"正确做法：{meta['fix']}"
    )


def run_code_catastrophic_block(code: str) -> str:
    try:
        texts, decoded = _scan_candidates(code or "")
        for text in texts:
            hit = _scan_text(text, 0, allow_esc=decoded)
            if hit:
                return _hit(*hit)
        return ""
    except Exception:
        return ""
