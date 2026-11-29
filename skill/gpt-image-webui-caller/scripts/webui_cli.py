#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SnoAkari gpt-image WebUI Caller CLI（零依赖纯标准库）

通过本机回环 HTTP API 调用运行中的 gpt-image WebUI：
  - info      查看可用分组、模型、尺寸、收藏夹与交付目录（密钥全脱敏）
  - probe     并发测速与连通性探活（零 Token 消耗）
  - generate  文生图（自动探活择优 + 有边界换组重试 + 隔离目录交付）
  - edit      改图 / 多图融合（支持本机图片路径与可选 PNG 蒙版）
"""
import argparse
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_SERVER = os.environ.get("GPT_IMAGE_WEBUI_URL", "http://127.0.0.1:8787").rstrip("/")
# 本机回环请求显式绕过系统代理（避免 Clash/v2ray 拦截 127.0.0.1）
_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _emit(obj, code=0):
    print(json.dumps(obj, ensure_ascii=False, indent=2))
    raise SystemExit(code)


def _find_webui_dir(explicit_dir=""):
    candidates = []
    if explicit_dir:
        candidates.append(explicit_dir)
    env_dir = os.environ.get("GPT_IMAGE_WEBUI_DIR", "").strip()
    if env_dir:
        candidates.append(env_dir)
    skill_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    path_file = os.path.join(skill_root, "webui_path.txt")
    if os.path.isfile(path_file):
        try:
            with open(path_file, encoding="utf-8-sig") as f:
                p = f.read().strip()
            if p:
                candidates.append(p)
        except Exception:
            pass
    # 仓库内直接运行时的相对路径：skill/gpt-image-webui-caller/scripts/webui_cli.py -> repo root
    candidates.append(os.path.dirname(os.path.dirname(skill_root)))
    for d in candidates:
        if d and os.path.isfile(os.path.join(d, "app.py")):
            return os.path.abspath(d)
    return ""


def _is_server_alive(server, timeout=1.5):
    try:
        req = urllib.request.Request(server.rstrip("/") + "/api/agent/info", method="GET")
        with _LOCAL_OPENER.open(req, timeout=timeout) as r:
            return r.status == 200
    except Exception:
        return False


def _ensure_server(server, webui_dir="", auto_start=True):
    if _is_server_alive(server):
        return True
    if not auto_start:
        return False
    parsed = urllib.parse.urlsplit(server)
    host = (parsed.hostname or "").lower()
    if host not in ("127.0.0.1", "localhost", "::1"):
        return False
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    bind_host = "127.0.0.1" if host == "localhost" else host
    wdir = _find_webui_dir(webui_dir)
    if not wdir:
        return False
    app_py = os.path.join(wdir, "app.py")
    cmd = [sys.executable, app_py, "--host", bind_host, "--port", str(port), "--no-browser"]
    print(f"[webui_cli] 检测到本地 WebUI 未运行，正在后台静默启动（{server}）…", file=sys.stderr, flush=True)
    kwargs = {
        "cwd": wdir,
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "close_fds": True,
    }
    if os.name == "nt":
        kwargs["creationflags"] = (
            subprocess.DETACHED_PROCESS
            | subprocess.CREATE_NEW_PROCESS_GROUP
            | getattr(subprocess, "CREATE_NO_WINDOW", 0)
        )
    else:
        kwargs["start_new_session"] = True
    try:
        subprocess.Popen(cmd, **kwargs)
    except Exception as e:
        print(f"[webui_cli] 自动启动失败：{e}", file=sys.stderr, flush=True)
        return False
    deadline = time.time() + 6.0
    while time.time() < deadline:
        time.sleep(0.25)
        if _is_server_alive(server, timeout=1.0):
            print("[webui_cli] 本地 WebUI 已就绪", file=sys.stderr, flush=True)
            return True
    return False


def _req(server, path, method="GET", body=None, timeout=30):
    url = server.rstrip("/") + path
    headers = {"Accept": "application/json"}
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with _LOCAL_OPENER.open(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        raw = ""
        try:
            raw = e.read().decode("utf-8", "replace")[:500]
        except Exception:
            pass
        try:
            j = json.loads(raw)
            if isinstance(j, dict):
                j.setdefault("ok", False)
                j.setdefault("http_status", e.code)
                return j
        except Exception:
            pass
        return {"ok": False, "http_status": e.code, "error": f"HTTP {e.code}: {raw or e.reason}",
                "do_not_auto_retry": True}
    except urllib.error.URLError as e:
        return {
            "ok": False,
            "error": (
                f"无法连接到本地 gpt-image WebUI（{server}）：{e.reason}。"
                "请手动启动项目（运行 python app.py 或双击 启动WebUI.bat），"
                "或告知项目本地路径（传入 --webui-dir <路径>）由 AI 帮忙后台静默启动。"
            ),
            "needs_webui_start": True,
            "do_not_auto_retry": True,
        }
    except Exception as e:
        return {"ok": False, "error": f"{type(e).__name__}: {e}", "do_not_auto_retry": True}


def _load_prompt(args):
    if args.prompt_file:
        with open(args.prompt_file, encoding="utf-8") as f:
            return f.read().strip()
    return (args.prompt or "").strip()


def _parse_extra_params(args):
    out = {}
    if args.extra_json:
        try:
            obj = json.loads(args.extra_json)
        except json.JSONDecodeError as e:
            _emit({"ok": False, "error": f"--extra-json 解析失败：{e}", "do_not_auto_retry": True}, code=1)
        if not isinstance(obj, dict):
            _emit({"ok": False, "error": "--extra-json 必须是 JSON 对象", "do_not_auto_retry": True}, code=1)
        out.update(obj)
    for item in (args.extra_param or []):
        if "=" not in item:
            _emit({"ok": False, "error": f"--extra-param 格式应为 key=value：{item}", "do_not_auto_retry": True}, code=1)
        k, v = item.split("=", 1)
        k = k.strip()
        if not k:
            continue
        try:
            out[k] = json.loads(v)
        except Exception:
            out[k] = v
    return out


def _submit_and_poll(server, payload, poll_interval=2.0):
    sub = _req(server, "/api/agent/generate", method="POST", body=payload, timeout=60)
    if not sub.get("ok"):
        _emit(sub, code=1)
    jid = sub["job_id"]
    print(f"[webui_cli] 已提交任务 {jid}（候选分组：{', '.join(sub.get('candidates') or [])}，重试上限：{sub.get('max_retries')}）",
          file=sys.stderr, flush=True)
    last_line = ""
    while True:
        time.sleep(poll_interval)
        st = _req(server, f"/api/agent/jobs/{jid}", method="GET", timeout=30)
        if st.get("ok") is False and "status" not in st:
            _emit(st, code=1)
        status = st.get("status")
        line = f"[webui_cli] [{st.get('elapsed', 0)}s] {st.get('phase') or status}" + (
            f" | 分组={st.get('current_group')}" if st.get("current_group") else ""
        )
        if line != last_line:
            print(line, file=sys.stderr, flush=True)
            last_line = line
        if status == "done":
            res = {
                "ok": True,
                "job_id": jid,
                "group": st.get("current_group"),
                "model": st.get("model"),
                "elapsed": st.get("elapsed"),
                "collection": st.get("collection"),
                "usage": st.get("usage"),
                "sent_params": st.get("sent_params") or {},
                "ignored_params": st.get("ignored_params") or {},
                "images": st.get("images") or [],
                "attempts": st.get("attempts") or [],
                "probe": st.get("probe") or [],
            }
            _emit(res, code=0)
        if status != "running":
            _emit({
                "ok": False,
                "job_id": jid,
                "status": status,
                "error": st.get("error") or "生成失败",
                "rescue_url": st.get("rescue_url") or "",
                "do_not_auto_retry": True,
                "attempts": st.get("attempts") or [],
                "probe": st.get("probe") or [],
            }, code=1)


def _add_common_gen_args(p):
    p.add_argument("--prompt", default="", help="生图/改图提示词")
    p.add_argument("--prompt-file", default="", help="从 UTF-8 文本文件读取长提示词（避免命令行引号转义）")
    p.add_argument("--model", default="", help="模型名（留空使用 WebUI 默认模型）")
    p.add_argument("--group", default="", help="首选分组名（留空自动按探活择优）")
    p.add_argument("--fallback-groups", default="", help="逗号分隔的备用分组名")
    p.add_argument("--size", default="auto", help="尺寸，如 auto / 1024x1024 / 1024x1536 / 2048x2048 或自定义 WxH")
    p.add_argument("--n", type=int, default=1, help="生成张数 (1~10)")
    p.add_argument("--quality", default="auto", help="画质：auto/low/medium/high/xhigh/max")
    p.add_argument("--background", default="auto", help="背景：auto/transparent/opaque（仅文生图）")
    p.add_argument("--format", dest="output_format", default="png", help="输出格式：png/jpeg/webp")
    p.add_argument("--compression", type=int, default=None, help="压缩率 0~100（仅 jpeg/webp）")
    p.add_argument("--moderation", default="auto", help="内容审核：auto/low")
    p.add_argument("--extra-param", action="append", default=[], help="透传扩展参数 key=value（可重复传，支持 JSON 值）")
    p.add_argument("--extra-json", default="", help="透传扩展参数 JSON 对象字符串，如 '{\"input_fidelity\":\"high\"}'")
    p.add_argument("--collection", default="", help="生成后自动加入的收藏夹名称或 ID（不存在时自动创建）")
    p.add_argument("--output-dir", default="", help="交付目录绝对路径（默认 exports/agent/，禁止指向 data/）")
    p.add_argument("--max-retries", type=int, default=2, help="最大补救重试次数（服务端硬封顶 0~2）")
    p.add_argument("--no-probe", action="store_true", help="跳过生图前探活测速")
    p.add_argument("--fresh-probe", action="store_true", help="忽略 60s 探活缓存强制重新测速")
    p.add_argument("--no-fallback", action="store_true", help="禁用自动切换备用分组")
    p.add_argument("--poll-interval", type=float, default=2.0, help="轮询间隔秒数（默认 2.0）")


def _build_gen_payload(args, mode):
    prompt = _load_prompt(args)
    if not prompt:
        _emit({"ok": False, "error": "请通过 --prompt 或 --prompt-file 提供提示词", "do_not_auto_retry": True}, code=1)
    extra_params = _parse_extra_params(args)
    payload = {
        "mode": mode,
        "prompt": prompt,
        "model": args.model,
        "group": args.group,
        "size": args.size,
        "n": args.n,
        "quality": args.quality,
        "background": args.background,
        "output_format": args.output_format,
        "moderation": args.moderation,
        "collection": args.collection,
        "output_dir": os.path.abspath(args.output_dir) if args.output_dir else "",
        "max_retries": max(0, min(2, args.max_retries)),
        "probe": not args.no_probe,
        "fresh_probe": bool(args.fresh_probe),
        "auto_fallback": not args.no_fallback,
    }
    if extra_params:
        payload["extra_params"] = extra_params
    if args.compression is not None:
        payload["output_compression"] = args.compression
    if args.fallback_groups:
        payload["fallback_groups"] = [x.strip() for x in args.fallback_groups.split(",") if x.strip()]
    if mode == "edit":
        imgs = [os.path.abspath(p) for p in (args.image or []) if p]
        if not imgs:
            _emit({"ok": False, "error": "edit 模式至少需要一个 --image 路径", "do_not_auto_retry": True}, code=1)
        payload["image_paths"] = imgs
        if args.mask:
            payload["mask_path"] = os.path.abspath(args.mask)
    return payload


def main():
    parser = argparse.ArgumentParser(description="SnoAkari gpt-image WebUI Caller CLI")
    parser.add_argument("--server", default=DEFAULT_SERVER, help=f"WebUI 地址（默认 {DEFAULT_SERVER}）")
    parser.add_argument("--webui-dir", default="", help="WebUI 项目根目录（未启动时自动拉起 app.py 用）")
    parser.add_argument("--no-auto-start", action="store_true", help="服务未运行时不自动后台启动")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("info", help="查询可用分组、模型、尺寸与收藏夹")

    p_probe = sub.add_parser("probe", help="并发测速与连通性探活（零 Token 消耗）")
    p_probe.add_argument("--fresh", action="store_true", help="忽略 60s 缓存强制重新测速")

    p_gen = sub.add_parser("generate", help="文生图")
    _add_common_gen_args(p_gen)

    p_edit = sub.add_parser("edit", help="改图 / 多图融合")
    _add_common_gen_args(p_edit)
    p_edit.add_argument("--image", action="append", required=True, help="输入图片路径（可重复传入最多 16 张）")
    p_edit.add_argument("--mask", default="", help="可选 PNG 蒙版路径")

    args = parser.parse_args()
    _ensure_server(args.server, webui_dir=args.webui_dir, auto_start=not args.no_auto_start)
    if args.cmd == "info":
        res = _req(args.server, "/api/agent/info")
        _emit(res, code=0 if res.get("ok") else 1)
    elif args.cmd == "probe":
        qs = "?fresh=1" if args.fresh else ""
        res = _req(args.server, "/api/agent/probe" + qs, timeout=20)
        _emit(res, code=0 if res.get("ok") else 1)
    elif args.cmd == "generate":
        _submit_and_poll(args.server, _build_gen_payload(args, "gen"), poll_interval=args.poll_interval)
    elif args.cmd == "edit":
        _submit_and_poll(args.server, _build_gen_payload(args, "edit"), poll_interval=args.poll_interval)


if __name__ == "__main__":
    main()
