from __future__ import annotations

import asyncio
import json
import socket
import sys
import time
import uuid
from typing import AsyncIterator, Dict, List, Optional

import httpx
import openai


def _keepalive_socket_options() -> list:
    opts = [(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)]
    try:
        if sys.platform == "win32":
            opts += [(socket.IPPROTO_TCP, 3, 30),
                     (socket.IPPROTO_TCP, 17, 10),
                     (socket.IPPROTO_TCP, 16, 3)]
        else:
            opts += [(socket.IPPROTO_TCP, socket.TCP_KEEPIDLE, 30),
                     (socket.IPPROTO_TCP, socket.TCP_KEEPINTVL, 10),
                     (socket.IPPROTO_TCP, socket.TCP_KEEPCNT, 3)]
    except AttributeError:
        return opts
    probe = socket.socket()
    try:
        for opt in opts:
            probe.setsockopt(*opt)
    except OSError:
        return [(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)]
    finally:
        probe.close()
    return opts


def _normalize_api_style(v) -> str:
    s = str(v or "").strip().lower()
    return s if s in ("openai", "anthropic", "gemini") else ""


def _is_anthropic_endpoint(base_url: str) -> bool:
    try:
        from urllib.parse import urlparse

        path = (urlparse(str(base_url or "")).path or "").strip("/")
        return "anthropic" in [seg.lower() for seg in path.split("/") if seg]
    except Exception:
        return False


class LlmError(Exception):

    def __init__(self, status: int, message: str) -> None:
        super().__init__(f"LLM error (status={status}): {message}")
        self.status = status
        self.message = message


class LlmAborted(Exception):
    pass


class _ThinkTagSplitter:

    _OPEN_TAGS = ("<think>", "<thinking>", "<analysis>", "<summary>", "<thought>")
    _CLOSE_TAGS = ("</think>", "</thinking>", "</analysis>", "</summary>", "</thought>")
    _TAG_MODES = ("reasoning", "reasoning", "discard", "reasoning", "reasoning")

    def __init__(self) -> None:
        self._in_tag = False
        self._buf = ""
        self._close_tag = self._CLOSE_TAGS[0]
        self._mode = self._TAG_MODES[0]

    def feed(self, chunk: str) -> list[tuple[str, str]]:
        self._buf += chunk or ""
        out: list[tuple[str, str]] = []
        while self._buf:
            if self._in_tag:
                idx = self._buf.find(self._close_tag)
                if idx >= 0:
                    if idx and self._mode != "discard":
                        out.append((self._mode, self._buf[:idx]))
                    self._buf = self._buf[idx + len(self._close_tag):]
                    self._in_tag = False
                    continue
                keep = self._partial_len(self._close_tag)
                if keep < len(self._buf):
                    emit = len(self._buf) - keep
                    if self._mode != "discard":
                        out.append((self._mode, self._buf[:emit]))
                    self._buf = self._buf[emit:]
                break
            open_hits = [(self._buf.find(t), t) for t in self._OPEN_TAGS]
            open_hits = [(i, t) for i, t in open_hits if i >= 0]
            close_hits = [(self._buf.find(t), t) for t in self._CLOSE_TAGS]
            close_hits = [(i, t) for i, t in close_hits if i >= 0]
            open_idx = min(open_hits)[0] if open_hits else -1
            close_idx = min(close_hits)[0] if close_hits else -1
            if open_idx >= 0 and (close_idx < 0 or open_idx <= close_idx):
                tag = next(t for i, t in open_hits if i == open_idx)
                if open_idx:
                    out.append(("text", self._buf[:open_idx]))
                self._buf = self._buf[open_idx + len(tag):]
                tag_i = self._OPEN_TAGS.index(tag)
                self._close_tag = self._CLOSE_TAGS[tag_i]
                self._mode = self._TAG_MODES[tag_i]
                self._in_tag = True
                continue
            if close_idx >= 0:
                tag = next(t for i, t in close_hits if i == close_idx)
                if close_idx:
                    out.append(("text", self._buf[:close_idx]))
                self._buf = self._buf[close_idx + len(tag):]
                continue
            keep = max(self._partial_len(t) for t in self._OPEN_TAGS + self._CLOSE_TAGS)
            if keep < len(self._buf):
                emit = len(self._buf) - keep
                out.append(("text", self._buf[:emit]))
                self._buf = self._buf[emit:]
            break
        return out

    def flush(self) -> list[tuple[str, str]]:
        if not self._buf:
            return []
        kind = self._mode if self._in_tag else "text"
        seg, self._buf = self._buf, ""
        if kind == "discard":
            return []
        return [(kind, seg)]

    def _partial_len(self, tag: str) -> int:
        for n in range(min(len(self._buf), len(tag) - 1), 0, -1):
            if self._buf.endswith(tag[:n]):
                return n
        return 0


def _tail_prefix_len(text: str, tag: str) -> int:
    for n in range(min(len(text), len(tag) - 1), 0, -1):
        if text.endswith(tag[:n]):
            return n
    return 0


def _xml_tool_specs(tools: Optional[list[dict]]) -> dict[str, dict]:
    specs: dict[str, dict] = {}
    for t in tools or []:
        fn = t.get("function") if isinstance(t, dict) else None
        if not isinstance(fn, dict):
            continue
        name = str(fn.get("name") or "").strip()
        if not name.startswith("dcflow_"):
            continue
        props = (fn.get("parameters") or {}).get("properties") or {}
        params = {str(k): str((v or {}).get("type") or "string")
                  for k, v in props.items()}
        specs[name] = {"params": params, "any": not params}
    return specs


def _route_xml_pairs(pairs: list[tuple[str, str]],
                     xml_calls: list[str]) -> list[dict]:
    evs: list[dict] = []
    for k2, s2 in pairs:
        if k2 == "text":
            evs.append({"type": "text", "text": s2})
        else:
            xml_calls.append(s2)
    return evs


class _XmlToolCallSplitter:

    def __init__(self, tool_specs: dict[str, dict]) -> None:
        self._specs = tool_specs or {}
        self._open_tags = tuple(f"<{n}>" for n in self._specs)
        self._buf = ""
        self._cur_tool = ""
        self._block = ""
        self._cur_param = ""
        self._val_parts: list[str] = []
        self._args: dict = {}
        self._seq = 0

    def feed(self, chunk: str) -> list[tuple[str, str]]:
        chunk = chunk or ""
        if not self._specs:
            return [("text", chunk)] if chunk else []
        if self._cur_tool:
            self._block += chunk
        else:
            self._buf += chunk
        out: list[tuple[str, str]] = []
        while True:
            if self._cur_tool:
                call, remainder, stalled = self._advance_block()
                if call:
                    out.append(("tool_call", call))
                if remainder is not None:
                    self._buf += remainder
                    continue
                if stalled:
                    break
                continue
            if not self._buf:
                break
            hits = [(self._buf.find(t), t) for t in self._open_tags]
            hits = [(i, t) for i, t in hits if i >= 0]
            if hits:
                idx, tag = min(hits)
                if idx:
                    out.append(("text", self._buf[:idx]))
                self._buf = self._buf[idx + len(tag):]
                self._cur_tool = tag[1:-1]
                self._block = self._buf
                self._buf = ""
                self._args = {}
                self._cur_param = ""
                self._val_parts = []
                continue
            keep = max(_tail_prefix_len(self._buf, t) for t in self._open_tags)
            if keep < len(self._buf):
                emit = len(self._buf) - keep
                out.append(("text", self._buf[:emit]))
                self._buf = self._buf[emit:]
            break
        return out

    def flush(self) -> list[tuple[str, str]]:
        if self._cur_tool:
            self._cur_tool = ""
            self._block = ""
            self._cur_param = ""
            self._val_parts = []
            self._args = {}
            return []
        if not self._buf:
            return []
        seg, self._buf = self._buf, ""
        return [("text", seg)]

    def _param_names(self) -> list[str]:
        spec = self._specs.get(self._cur_tool) or {}
        if spec.get("any"):
            return []
        return list((spec.get("params") or {}))

    def _any_param_hits(self) -> list[tuple[int, str]]:
        hits: list[tuple[int, str]] = []
        start = 0
        text = self._block
        while True:
            i = text.find("<", start)
            if i < 0:
                break
            j = text.find(">", i + 1)
            if j < 0:
                break
            name = text[i + 1:j]
            if name and "/" not in name and " " not in name and "\n" not in name:
                hits.append((i, name))
            start = j + 1
        return hits

    def _advance_block(self) -> tuple[Optional[str], Optional[str], bool]:
        close = f"</{self._cur_tool}>"
        if self._cur_param:
            pclose = f"</{self._cur_param}>"
            idx = self._block.find(pclose)
            if idx >= 0:
                self._val_parts.append(self._block[:idx])
                self._args[self._cur_param] = self._coerce(
                    self._cur_param, "".join(self._val_parts))
                self._block = self._block[idx + len(pclose):]
                self._cur_param = ""
                self._val_parts = []
                return None, None, False
            keep = _tail_prefix_len(self._block, pclose)
            emit = len(self._block) - keep
            if emit > 0:
                self._val_parts.append(self._block[:emit])
                self._block = self._block[emit:]
            return None, None, True
        spec = self._specs.get(self._cur_tool) or {}
        if spec.get("any"):
            hits = self._any_param_hits()
        else:
            hits = [(self._block.find(f"<{p}>"), p) for p in self._param_names()]
            hits = [(i, p) for i, p in hits if i >= 0]
        ci = self._block.find(close)
        oi, op = min(hits) if hits else (-1, "")
        if oi >= 0 and (ci < 0 or oi < ci):
            self._block = self._block[oi + len(op) + 2:]
            self._cur_param = op
            self._val_parts = []
            return None, None, False
        if ci >= 0:
            remainder = self._block[ci + len(close):]
            return self._finish_block(), remainder, False
        tags = [close] if spec.get("any") else [f"<{p}>" for p in self._param_names()] + [close]
        keep = max(_tail_prefix_len(self._block, t) for t in tags)
        if spec.get("any"):
            lt = self._block.rfind("<")
            if lt >= 0 and self._block.find(">", lt + 1) < 0:
                keep = max(keep, len(self._block) - lt)
        if keep < len(self._block):
            self._block = self._block[len(self._block) - keep:] if keep else ""
        return None, None, True

    def _finish_block(self) -> str:
        self._seq += 1
        name = self._cur_tool
        cid = f"call_xml_{uuid.uuid4().hex[:10]}_{self._seq}"
        args = self._args
        self._cur_tool = ""
        self._block = ""
        self._cur_param = ""
        self._val_parts = []
        self._args = {}
        return json.dumps({"id": cid, "name": name,
                           "arguments": json.dumps(args, ensure_ascii=False)},
                          ensure_ascii=False)

    def _coerce(self, param: str, value: str):
        v = value
        if v.startswith("\r\n"):
            v = v[2:]
        elif v.startswith("\n"):
            v = v[1:]
        if v.endswith("\r\n"):
            v = v[:-2]
        elif v.endswith("\n"):
            v = v[:-1]
        typ = str(((self._specs.get(self._cur_tool) or {}).get("params") or {})
                  .get(param) or "string")
        if typ in ("integer", "number"):
            s = v.strip()
            try:
                return int(s)
            except (ValueError, TypeError):
                try:
                    return float(s)
                except (ValueError, TypeError):
                    return v
        if typ == "boolean":
            s = v.strip().lower()
            return (s == "true") if s in ("true", "false") else v
        if typ in ("array", "object"):
            try:
                return json.loads(v)
            except (ValueError, TypeError):
                return v
        return v


class LlmClient:
    def __init__(self, cfg: dict, idle_timeout: float = 180.0,
                 total_timeout: float = 900.0) -> None:
        self._client = openai.AsyncOpenAI(
            base_url=cfg["base_url"], api_key=cfg["api_key"], max_retries=0,
            timeout=httpx.Timeout(timeout=900.0, connect=60.0),
            default_headers={"User-Agent": "python-httpx/0.27.2"},
            http_client=httpx.AsyncClient(
                transport=httpx.AsyncHTTPTransport(
                    socket_options=_keepalive_socket_options()),
                timeout=httpx.Timeout(timeout=900.0, connect=60.0)))
        self._model = cfg["model"]
        self._base_url = cfg["base_url"]
        self._api_style = (_normalize_api_style(cfg.get("api_style"))
                           or ("anthropic" if _is_anthropic_endpoint(self._base_url) else ""))
        self._api_key = cfg["api_key"]
        self._idle_timeout = idle_timeout
        self._total_timeout = total_timeout


    async def close(self) -> None:
        try:
            await self._client.close()
        except Exception:  # noqa: BLE001
            pass

    async def list_models(self) -> list[str]:
        resp = await self._client.models.list()
        return sorted({str(m.id) for m in resp.data})

    @staticmethod
    def _error_message(exc: openai.APIStatusError) -> str:
        raw = getattr(exc, "message", None) or str(exc)
        if exc.status_code in (401, 403):
            return f"请检查设置页 LLM 配置：{raw}"
        body = None
        try:
            body = getattr(exc, "body", None)
            if isinstance(body, dict):
                err = body.get("error") if isinstance(body.get("error"), dict) else body
                if str(err.get("type") or "") == "model_not_found":
                    detail = err.get("message") or raw
                    return (f"模型不被该通道可用（{detail}）。请在 New API 后台检查："
                            f"① 渠道/账号是否启用且有余额；② 模型重定向是否配置；"
                            f"③ 该 Key 所属分组是否绑定了该模型对应的渠道")
        except Exception:
            pass
        return raw

    async def stream_chat(self, messages: list[dict], tools: Optional[list[dict]],
                          signal: Optional[asyncio.Event]) -> AsyncIterator[dict]:
        style = self._api_style
        if style == "gemini" or (not style and self._is_gemini(self._model)):
            async for ev in self._stream_gemini(messages, tools, signal):
                yield ev
            return
        if style == "anthropic" or (not style and self._is_claude(self._model)):
            async for ev in self._stream_anthropic(messages, tools, signal):
                yield ev
            return
        if signal is not None and signal.is_set():
            raise LlmAborted()
        try:
            create_task = asyncio.ensure_future(self._client.chat.completions.create(
                model=self._model,
                messages=[{k: v for k, v in m.items() if k != "reasoning_signature"}
                          for m in messages],
                tools=tools,
                stream=True,
                stream_options={"include_usage": True},
            ))
            if signal is not None:
                sig_wait = asyncio.ensure_future(signal.wait())
                try:
                    _done, _pend = await asyncio.wait(
                        {create_task, sig_wait},
                        return_when=asyncio.FIRST_COMPLETED)
                    if sig_wait in _done and not create_task.done():
                        create_task.cancel()
                        raise LlmAborted()
                finally:
                    sig_wait.cancel()
            stream = await create_task
        except openai.APIStatusError as exc:
            raise LlmError(exc.status_code, self._error_message(exc)) from None
        except (LlmError, LlmAborted):
            raise
        except Exception as exc:
            raise LlmError(0, f"LLM 请求失败：{type(exc).__name__}: {exc}") from None

        iterator = stream.__aiter__()
        tool_slots: Dict[int, dict] = {}
        think_splitter = _ThinkTagSplitter()
        xml_splitter = _XmlToolCallSplitter(_xml_tool_specs(tools))
        xml_calls: list[str] = []
        t0 = time.monotonic()
        got_any_chunk = False
        finish_reason: Optional[str] = None
        got_text = False
        try:
            while True:
                if signal is not None and signal.is_set():
                    raise LlmAborted()
                elapsed = time.monotonic() - t0
                remaining = self._total_timeout - elapsed
                if remaining <= 0:
                    raise LlmError(0, f"LLM 流式响应总时长超时（>{self._total_timeout:g}s）")
                try:
                    if signal is not None:
                        anext_task = asyncio.create_task(iterator.__anext__())
                        sig_task = asyncio.create_task(signal.wait())
                        done, pending = await asyncio.wait(
                            [anext_task, sig_task],
                            timeout=remaining,
                            return_when=asyncio.FIRST_COMPLETED)
                        for t in pending:
                            t.cancel()
                        if pending:
                            await asyncio.gather(*pending, return_exceptions=True)
                        if anext_task in done:
                            chunk = anext_task.result()
                        elif sig_task in done:
                            raise LlmAborted()
                        else:
                            raise LlmError(0, f"LLM 流式响应总时长超时（>{self._total_timeout:g}s）") from None
                    else:
                        chunk = await asyncio.wait_for(
                            iterator.__anext__(), timeout=remaining)
                except StopAsyncIteration:
                    break
                except asyncio.TimeoutError:
                    raise LlmError(0, f"LLM 流式响应总时长超时（>{self._total_timeout:g}s）") from None
                except (LlmError, LlmAborted):
                    raise
                except Exception as exc:
                    raise LlmError(0, f"LLM 流式响应中断：{type(exc).__name__}: {exc}") from None
                got_any_chunk = True
                usage = getattr(chunk, "usage", None)
                if usage is not None and getattr(usage, "prompt_tokens", None) is not None:
                    details = getattr(usage, "prompt_tokens_details", None) or {}
                    cached = details.get("cached_tokens") if isinstance(details, dict) \
                        else getattr(details, "cached_tokens", 0)
                    yield {"type": "usage", "prompt": usage.prompt_tokens,
                           "cached": cached or 0,
                           "completion": getattr(usage, "completion_tokens", 0) or 0}
                    continue
                if not chunk.choices:
                    continue
                _fr = getattr(chunk.choices[0], "finish_reason", None)
                if _fr:
                    finish_reason = _fr
                delta = chunk.choices[0].delta
                if getattr(delta, "reasoning_content", None):
                    yield {"type": "reasoning", "text": delta.reasoning_content}
                if getattr(delta, "reasoning", None):
                    yield {"type": "reasoning", "text": delta.reasoning}
                if delta.content:
                    got_text = True
                    for kind, seg in think_splitter.feed(delta.content):
                        if kind != "text":
                            yield {"type": kind, "text": seg}
                            continue
                        for ev in _route_xml_pairs(xml_splitter.feed(seg), xml_calls):
                            yield ev
                if delta.tool_calls:
                    for tc in delta.tool_calls:
                        slot = tool_slots.setdefault(tc.index, {"id": None, "name": None, "arguments": []})
                        if tc.id:
                            slot["id"] = tc.id
                        if tc.function:
                            if tc.function.name:
                                slot["name"] = tc.function.name
                            if tc.function.arguments:
                                slot["arguments"].append(tc.function.arguments)
                                yield {"type": "tool_call_delta", "index": tc.index,
                                       "id": slot["id"], "name": slot["name"],
                                       "delta": tc.function.arguments}
        except openai.APIStatusError as exc:
            raise LlmError(exc.status_code, self._error_message(exc)) from None
        finally:
            await stream.close()

        if not got_any_chunk:
            raise LlmError(503, "LLM 流未返回任何内容（疑似网关 200 包裹的上游错误/空流）")

        if finish_reason in ("length", "max_tokens", "content_filter"):
            raise LlmError(400, f"LLM 输出被截断（finish_reason={finish_reason}）——"
                             "请缩减上下文或分步产出；同一请求重发仍会被截断，不自动重试")
        if (finish_reason is None and not got_text and not tool_slots
                and not xml_calls):
            raise LlmError(503, "LLM 流缺少结束标记（疑似网关中途断流），本轮内容已丢弃")

        for kind, seg in think_splitter.flush():
            if kind != "text":
                yield {"type": kind, "text": seg}
                continue
            for ev in _route_xml_pairs(xml_splitter.feed(seg), xml_calls):
                yield ev
        for ev in _route_xml_pairs(xml_splitter.flush(), xml_calls):
            yield ev

        for index in sorted(tool_slots):
            slot = tool_slots[index]
            yield {"type": "tool_call", "id": slot["id"], "name": slot["name"],
                   "arguments": "".join(slot["arguments"])}
        if not tool_slots:
            for seg in xml_calls:
                p = json.loads(seg)
                yield {"type": "tool_call", "id": p["id"], "name": p["name"],
                       "arguments": p["arguments"]}


    @staticmethod
    def _is_gemini(model: str) -> bool:
        return str(model or "").strip().lower().startswith("gemini-")

    @staticmethod
    def _gemini_base(base_url: str) -> str:
        url = (base_url or "").strip().rstrip("/")
        for tail in ("/v1", "/v1beta"):
            if url.endswith(tail):
                return url[: -len(tail)] + "/v1beta"
        return url + "/v1beta"

    @staticmethod
    def _to_gemini_payload(messages: list[dict], tools: Optional[list[dict]]) -> dict:
        system_parts: List[dict] = []
        contents: List[dict] = []
        pending_calls: List[tuple] = []
        paired_idx: set = set()
        call_seq: List[int] = []
        from collections import deque

        pending_seq = deque()
        for m in messages or []:
            if m.get("role") == "assistant":
                for _ in m.get("tool_calls") or []:
                    call_seq.append(len(call_seq))
                    pending_seq.append(call_seq[-1])
            elif m.get("role") == "tool" and pending_seq:
                paired_idx.add(pending_seq.popleft())

        fc_seq = iter(call_seq)

        def append_content(role: str, parts: list) -> None:
            if contents and contents[-1]["role"] == role:
                contents[-1]["parts"].extend(parts)
            else:
                contents.append({"role": role, "parts": list(parts)})

        for m in messages or []:
            role = m.get("role")
            if role == "system":
                text = str(m.get("content") or "").strip()
                if text:
                    system_parts.append({"text": text})
                continue
            if role == "tool":
                content = m.get("content")
                if content is None:
                    content = ""
                if not pending_calls:
                    continue
                call_id, name = pending_calls.pop(0)
                response = content
                if isinstance(content, str):
                    try:
                        response = json.loads(content)
                    except (ValueError, TypeError):
                        response = None
                if not isinstance(response, dict):
                    response = {"result": response if response is not None else content}
                append_content("user", [{"functionResponse": {"name": name, "response": response}}])
                continue
            text = m.get("content")
            parts: List[dict] = []
            if text:
                parts.append({"text": str(text)})
            if role == "assistant":
                for tc in m.get("tool_calls") or []:
                    seq = next(fc_seq)
                    if seq not in paired_idx:
                        continue
                    fn = tc.get("function") or {}
                    name = fn.get("name") or ""
                    args = fn.get("arguments") or "{}"
                    if isinstance(args, str):
                        try:
                            args_obj = json.loads(args)
                        except (ValueError, TypeError):
                            args_obj = {}
                    else:
                        args_obj = args or {}
                    parts.append({"functionCall": {"name": name, "args": args_obj}})
                    pending_calls.append((tc.get("id"), name))
            if not parts:
                continue
            append_content("model" if role == "assistant" else "user", parts)

        for i, c in enumerate(contents):
            if c["role"] != "model":
                continue
            if not any("functionCall" in p for p in c.get("parts", [])):
                continue
            prev = contents[i - 1] if i > 0 else None
            if prev is None or prev["role"] != "user":
                contents.insert(i, {"role": "user", "parts": [{"text": " "}]})

        payload: dict = {"contents": contents}
        if system_parts:
            payload["systemInstruction"] = {"parts": system_parts}
        decls: List[dict] = []
        for t in tools or []:
            fn = t.get("function") if isinstance(t, dict) else t
            if not isinstance(fn, dict):
                continue
            decl: dict = {"name": fn.get("name") or ""}
            if fn.get("description"):
                decl["description"] = fn["description"]
            if fn.get("parameters"):
                decl["parameters"] = fn["parameters"]
            if decl["name"]:
                decls.append(decl)
        if decls:
            payload["tools"] = [{"functionDeclarations": decls}]
        return payload

    def _gemini_error(self, status: int, text: str) -> LlmError:
        msg = text[:2000]
        try:
            body = json.loads(text)
            err = body.get("error") if isinstance(body, dict) else None
            if isinstance(err, dict) and err.get("message"):
                msg = err["message"]
        except (ValueError, TypeError):
            pass
        if status in (401, 403):
            return LlmError(status, f"请检查设置页 LLM 配置：{msg}")
        return LlmError(status, msg)

    async def _stream_gemini(self, messages: list[dict], tools: Optional[list[dict]],
                             signal: Optional[asyncio.Event]) -> AsyncIterator[dict]:
        import httpx

        url = (self._gemini_base(self._base_url)
               + f"/models/{self._model}:streamGenerateContent?alt=sse")
        payload = self._to_gemini_payload(messages, tools)
        headers = {"Authorization": f"Bearer {self._api_key}",
                   "Content-Type": "application/json",
                   "User-Agent": "python-httpx/0.27.2"}
        if signal is not None and signal.is_set():
            raise LlmAborted()
        tool_calls: List[dict] = []
        last_usage: Optional[dict] = None
        got_output = False
        tag_splitter = _ThinkTagSplitter()
        xml_splitter = _XmlToolCallSplitter(_xml_tool_specs(tools))
        xml_calls: list[str] = []
        got_any_chunk = False
        try:
            transport = httpx.AsyncHTTPTransport(
                socket_options=_keepalive_socket_options())
            async with httpx.AsyncClient(timeout=None, transport=transport) as client:
                async with client.stream("POST", url, json=payload, headers=headers) as resp:
                    if resp.status_code >= 400:
                        text = (await resp.aread()).decode(errors="replace")
                        raise self._gemini_error(resp.status_code, text)
                    lines = resp.aiter_lines()
                    t0 = time.monotonic()
                    while True:
                        if signal is not None and signal.is_set():
                            raise LlmAborted()
                        elapsed = time.monotonic() - t0
                        remaining = self._total_timeout - elapsed
                        if remaining <= 0:
                            raise LlmError(0, f"LLM 流式响应总时长超时（>{self._total_timeout:g}s）")
                        try:
                            line = await asyncio.wait_for(
                                lines.__anext__(), timeout=remaining)
                        except StopAsyncIteration:
                            break
                        except asyncio.TimeoutError:
                            raise LlmError(0, f"LLM 流式响应总时长超时（>{self._total_timeout:g}s）") from None
                        except httpx.HTTPError as exc:
                            raise LlmError(0, f"LLM 流式响应中断：{type(exc).__name__}: {exc}") from None
                        line = (line or "").strip()
                        if not line or not line.startswith("data:"):
                            continue
                        data_str = line[len("data:"):].strip()
                        if data_str == "[DONE]":
                            break
                        try:
                            data = json.loads(data_str)
                        except (ValueError, TypeError):
                            continue
                        got_any_chunk = True
                        if data.get("usageMetadata"):
                            last_usage = data["usageMetadata"]
                        for cand in data.get("candidates") or []:
                            for part in (cand.get("content") or {}).get("parts") or []:
                                if "functionCall" in part:
                                    fc = part["functionCall"] or {}
                                    name = fc.get("name") or ""
                                    args = fc.get("args")
                                    if isinstance(args, str):
                                        try:
                                            args = json.loads(args)
                                        except (ValueError, TypeError):
                                            args = {}
                                    tool_calls.append({
                                        "id": f"call_gemini_{len(tool_calls)}",
                                        "name": name,
                                        "arguments": json.dumps(args or {}, ensure_ascii=False)})
                                    got_output = True
                                text = part.get("text")
                                if text and (part.get("thought")
                                            or part.get("thoughtSignature")):
                                    got_output = True
                                    yield {"type": "reasoning", "text": text}
                                elif text:
                                    got_output = True
                                    for kind, seg in tag_splitter.feed(text):
                                        if kind != "text":
                                            yield {"type": kind, "text": seg}
                                            continue
                                        for ev in _route_xml_pairs(
                                                xml_splitter.feed(seg), xml_calls):
                                            yield ev
                            fr = cand.get("finishReason")
                            if fr in ("SAFETY", "RECITATION") and not got_output:
                                raise LlmError(0, f"Gemini 拒绝生成（finishReason={fr}）")
        except (LlmError, LlmAborted):
            raise
        except httpx.HTTPError as exc:
            raise LlmError(0, f"LLM 请求失败：{type(exc).__name__}: {exc}") from None
        except Exception as exc:
            raise LlmError(0, f"LLM 请求失败：{type(exc).__name__}: {exc}") from None

        if not got_any_chunk:
            raise LlmError(503, "LLM 流未返回任何内容（疑似网关 200 包裹的上游错误/空流）")

        for kind, seg in tag_splitter.flush():
            if kind != "text":
                yield {"type": kind, "text": seg}
                continue
            for ev in _route_xml_pairs(xml_splitter.feed(seg), xml_calls):
                yield ev
        for ev in _route_xml_pairs(xml_splitter.flush(), xml_calls):
            yield ev

        if last_usage:
            yield {"type": "usage",
                   "prompt": last_usage.get("promptTokenCount") or 0,
                   "cached": last_usage.get("cachedContentTokenCount") or 0,
                   "completion": (last_usage.get("candidatesTokenCount") or 0)
                                  + (last_usage.get("thoughtsTokenCount") or 0)}
        for tc in tool_calls:
            yield {"type": "tool_call", "id": tc["id"], "name": tc["name"],
                   "arguments": tc["arguments"]}
        if not tool_calls:
            for seg in xml_calls:
                p = json.loads(seg)
                yield {"type": "tool_call", "id": p["id"], "name": p["name"],
                       "arguments": p["arguments"]}


    _ANTHROPIC_MAX_TOKENS = 8192
    _ANTHROPIC_STYLE_MAX_TOKENS = 65536
    _ANTHROPIC_THINKING_BUDGET = 24576

    def _anthropic_max_tokens(self) -> int:
        if self._is_claude(self._model):
            return self._ANTHROPIC_MAX_TOKENS
        return self._ANTHROPIC_STYLE_MAX_TOKENS

    def _anthropic_thinking_config(self) -> Optional[dict]:
        if self._is_claude(self._model):
            return None
        return {"type": "enabled", "budget_tokens": self._ANTHROPIC_THINKING_BUDGET}

    @staticmethod
    def _is_claude(model: str) -> bool:
        return str(model or "").strip().lower().startswith("claude-")

    @staticmethod
    def _to_anthropic_payload(messages: list[dict],
                              tools: Optional[list[dict]],
                              max_tokens: int = _ANTHROPIC_MAX_TOKENS) -> dict:
        from collections import deque

        system_texts: List[str] = []
        contents: List[dict] = []
        pending: List[tuple] = []
        paired_idx: set = set()
        call_seq: List[int] = []
        pending_seq = deque()
        for m in messages or []:
            if m.get("role") == "assistant":
                for _ in m.get("tool_calls") or []:
                    call_seq.append(len(call_seq))
                    pending_seq.append(call_seq[-1])
            elif m.get("role") == "tool" and pending_seq:
                paired_idx.add(pending_seq.popleft())
        fc_seq = iter(call_seq)

        def append_content(role: str, blocks: list) -> None:
            if contents and contents[-1]["role"] == role:
                contents[-1]["content"].extend(blocks)
            else:
                contents.append({"role": role, "content": list(blocks)})

        for m in messages or []:
            role = m.get("role")
            if role == "system":
                text = str(m.get("content") or "").strip()
                if text:
                    system_texts.append(text)
                continue
            if role == "tool":
                if not pending:
                    continue
                tuid, _name = pending.pop(0)
                content = m.get("content")
                if content is None:
                    content = ""
                append_content("user", [{"type": "tool_result",
                                         "tool_use_id": tuid,
                                         "content": str(content)}])
                continue
            text = m.get("content")
            blocks: List[dict] = []
            if role == "assistant":
                rc = str(m.get("reasoning_content") or "")
                if rc:
                    tb: dict = {"type": "thinking", "thinking": rc}
                    sig = str(m.get("reasoning_signature") or "")
                    if sig:
                        tb["signature"] = sig
                    blocks.append(tb)
            if text:
                blocks.append({"type": "text", "text": str(text)})
            if role == "assistant":
                for tc in m.get("tool_calls") or []:
                    seq = next(fc_seq)
                    if seq not in paired_idx:
                        continue
                    fn = tc.get("function") or {}
                    name = fn.get("name") or ""
                    args = fn.get("arguments") or "{}"
                    if isinstance(args, str):
                        try:
                            args_obj = json.loads(args)
                        except (ValueError, TypeError):
                            args_obj = {}
                    else:
                        args_obj = args or {}
                    tuid = tc.get("id") or f"toolu_{len(pending)}"
                    blocks.append({"type": "tool_use", "id": tuid,
                                   "name": name, "input": args_obj})
                    pending.append((tuid, name))
            if not blocks:
                continue
            append_content("assistant" if role == "assistant" else "user", blocks)

        if not contents or contents[0]["role"] != "user":
            contents.insert(0, {"role": "user", "content": [{"type": "text", "text": " "}]})

        payload: dict = {"model": "", "max_tokens": max_tokens,
                         "messages": contents}
        if system_texts:
            payload["system"] = [{"type": "text", "text": "\n\n".join(system_texts),
                                  "cache_control": {"type": "ephemeral"}}]
        decls: List[dict] = []
        for t in tools or []:
            fn = t.get("function") if isinstance(t, dict) else t
            if not isinstance(fn, dict):
                continue
            decl: dict = {"name": fn.get("name") or ""}
            if fn.get("description"):
                decl["description"] = fn["description"]
            if fn.get("parameters"):
                decl["input_schema"] = fn["parameters"]
            if decl["name"]:
                decls.append(decl)
        if decls:
            payload["tools"] = decls
        return payload

    def _anthropic_error(self, status: int, text: str) -> LlmError:
        msg = text[:2000]
        try:
            body = json.loads(text)
            if isinstance(body, dict):
                err = body.get("error") if isinstance(body.get("error"), dict) else body
                if err.get("message"):
                    msg = err["message"]
        except (ValueError, TypeError):
            pass
        if status in (401, 403):
            return LlmError(status, f"请检查设置页 LLM 配置：{msg}")
        return LlmError(status, msg)

    async def _stream_anthropic(self, messages: list[dict],
                                tools: Optional[list[dict]],
                                signal: Optional[asyncio.Event]) -> AsyncIterator[dict]:
        import httpx

        url = self._base_url.rstrip("/") + "/messages"
        payload = self._to_anthropic_payload(messages, tools,
                                             max_tokens=self._anthropic_max_tokens())
        payload["model"] = self._model
        thinking_cfg = self._anthropic_thinking_config()
        if thinking_cfg:
            payload["thinking"] = thinking_cfg
        payload["stream"] = True
        headers = {"x-api-key": self._api_key,
                   "anthropic-version": "2023-06-01",
                   "content-type": "application/json",
                   "User-Agent": "python-httpx/0.27.2"}
        if signal is not None and signal.is_set():
            raise LlmAborted()
        tool_blocks: Dict[int, dict] = {}
        tool_order: List[int] = []
        usage_input = usage_cached = usage_output = 0
        stop_reason: Optional[str] = None
        got_text = False
        tag_splitter = _ThinkTagSplitter()
        xml_splitter = _XmlToolCallSplitter(_xml_tool_specs(tools))
        xml_calls: list[str] = []
        got_any_chunk = False
        try:
            transport = httpx.AsyncHTTPTransport(
                socket_options=_keepalive_socket_options())
            async with httpx.AsyncClient(timeout=None, transport=transport) as client:
                async with client.stream("POST", url, json=payload, headers=headers) as resp:
                    if resp.status_code >= 400:
                        text = (await resp.aread()).decode(errors="replace")
                        raise self._anthropic_error(resp.status_code, text)
                    lines = resp.aiter_lines()
                    cur_event = ""
                    t0 = time.monotonic()
                    while True:
                        if signal is not None and signal.is_set():
                            raise LlmAborted()
                        elapsed = time.monotonic() - t0
                        remaining = self._total_timeout - elapsed
                        if remaining <= 0:
                            raise LlmError(0, f"LLM 流式响应总时长超时（>{self._total_timeout:g}s）")
                        try:
                            line = await asyncio.wait_for(
                                lines.__anext__(), timeout=remaining)
                        except StopAsyncIteration:
                            break
                        except asyncio.TimeoutError:
                            raise LlmError(0, f"LLM 流式响应总时长超时（>{self._total_timeout:g}s）") from None
                        except httpx.HTTPError as exc:
                            raise LlmError(0, f"LLM 流式响应中断：{type(exc).__name__}: {exc}") from None
                        line = (line or "").strip()
                        if not line:
                            continue
                        if line.startswith("event:"):
                            cur_event = line[len("event:"):].strip()
                            continue
                        if not line.startswith("data:"):
                            continue
                        data_str = line[len("data:"):].strip()
                        if not data_str or data_str == "[DONE]":
                            continue
                        try:
                            data = json.loads(data_str)
                        except (ValueError, TypeError):
                            continue
                        got_any_chunk = True
                        ev_type = data.get("type") or cur_event
                        if ev_type == "error":
                            err = data.get("error") or {}
                            raise LlmError(0, str(err.get("message") or err))
                        if ev_type == "message_start":
                            msg = data.get("message") or {}
                            usage = msg.get("usage") or {}
                            usage_input = usage.get("input_tokens") or 0
                            usage_cached = usage.get("cache_read_input_tokens") or 0
                        elif ev_type == "content_block_start":
                            cb = data.get("content_block") or {}
                            if cb.get("type") == "tool_use":
                                idx = data.get("index", len(tool_blocks))
                                tool_blocks[idx] = {"id": cb.get("id"),
                                                    "name": cb.get("name"),
                                                    "args": []}
                                if cb.get("input"):
                                    tool_blocks[idx]["args"].append(
                                        json.dumps(cb["input"], ensure_ascii=False))
                        elif ev_type == "content_block_delta":
                            delta = data.get("delta") or {}
                            dtype = delta.get("type")
                            if dtype == "text_delta":
                                got_text = True
                                for kind, seg in tag_splitter.feed(delta.get("text") or ""):
                                    if kind != "text":
                                        yield {"type": kind, "text": seg}
                                        continue
                                    for ev in _route_xml_pairs(
                                            xml_splitter.feed(seg), xml_calls):
                                        yield ev
                            elif dtype == "thinking_delta":
                                yield {"type": "reasoning",
                                       "text": delta.get("thinking") or ""}
                            elif dtype == "signature_delta":
                                yield {"type": "reasoning_signature",
                                       "text": delta.get("signature") or ""}
                            elif dtype == "input_json_delta":
                                tb = tool_blocks.get(data.get("index"))
                                if tb:
                                    tb["args"].append(delta.get("partial_json") or "")
                        elif ev_type == "content_block_stop":
                            idx = data.get("index")
                            if idx is not None and idx in tool_blocks:
                                tool_order.append(idx)
                        elif ev_type == "message_delta":
                            _sr = (data.get("delta") or {}).get("stop_reason")
                            if _sr:
                                stop_reason = _sr
                            usage = data.get("usage") or {}
                            out = usage.get("output_tokens") or 0
                            if out > usage_output:
                                usage_output = out
        except (LlmError, LlmAborted):
            raise
        except httpx.HTTPError as exc:
            raise LlmError(0, f"LLM 请求失败：{type(exc).__name__}: {exc}") from None
        except Exception as exc:
            raise LlmError(0, f"LLM 请求失败：{type(exc).__name__}: {exc}") from None

        if not got_any_chunk:
            raise LlmError(503, "LLM 流未返回任何内容（疑似网关 200 包裹的上游错误/空流）")

        if stop_reason == "max_tokens":
            raise LlmError(400, "LLM 输出被截断（stop_reason=max_tokens）——"
                             "请缩减上下文或分步产出；同一请求重发仍会被截断，不自动重试")
        if (stop_reason is None and not got_text and not tool_blocks
                and not xml_calls):
            raise LlmError(503, "LLM 流缺少结束标记（疑似网关中途断流），本轮内容已丢弃")

        for kind, seg in tag_splitter.flush():
            if kind != "text":
                yield {"type": kind, "text": seg}
                continue
            for ev in _route_xml_pairs(xml_splitter.feed(seg), xml_calls):
                yield ev
        for ev in _route_xml_pairs(xml_splitter.flush(), xml_calls):
            yield ev

        if usage_input or usage_output:
            yield {"type": "usage", "prompt": usage_input,
                   "cached": usage_cached, "completion": usage_output}
        for idx in sorted(tool_order):
            tb = tool_blocks[idx]
            yield {"type": "tool_call", "id": tb["id"], "name": tb["name"],
                   "arguments": "".join(tb["args"])}
        if not tool_blocks:
            for seg in xml_calls:
                p = json.loads(seg)
                yield {"type": "tool_call", "id": p["id"], "name": p["name"],
                       "arguments": p["arguments"]}
