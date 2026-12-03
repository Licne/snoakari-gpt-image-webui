#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""可选外部二次元降噪桥接层：调用本地 CXP-2024/gpt-anime-denoise（完全隔离 .venv，零依赖）"""
import ast
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.request

from .storage import (DATA_DIR, IMG_MIMES, OUTPUT_DIR, _read_disk_config, _write_disk_config,
                      load_meta, log, save_meta_entries)

DENOISE_APP_PORT = 7865
DENOISE_INBOX_DIR = os.path.join(DATA_DIR, "denoise_inbox")
_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_WATCH_LOCK = threading.Lock()
_WATCH_THREAD = None
_WATCH_STATE = {
    "active": False,
    "watch_dir": "",
    "is_inbox": False,
    "source_name": "",
    "seen": {},
    "imported": [],
    "started": 0.0,
}

_METHOD_LABELS = {
    "esrgan60_l0": "ESRGAN @60% + L0（默认推荐）",
    "esrgan60": "ESRGAN @60%（不叠加 L0）",
    "cugan60_l0": "CUGAN @60% + L0",
    "cugan60": "CUGAN @60%",
    "apisr": "APISR",
    "l0_0.001": "仅 L0 平滑 0.001",
    "l0_0.0005": "仅 L0 平滑 0.0005",
}
_FALLBACK_METHODS = list(_METHOD_LABELS.keys())


def discover_methods(denoise_dir):
    """静态 AST 解析 denoise.py 中的 METHODS/LABELS（不执行对方代码，解析失败回落默认列表）"""
    ids = None
    ext_labels = {}
    script = os.path.join(denoise_dir, "denoise.py") if denoise_dir else ""
    if script and os.path.isfile(script):
        try:
            with open(script, encoding="utf-8", errors="replace") as f:
                tree = ast.parse(f.read(), filename=script)
            for node in tree.body:
                if not isinstance(node, ast.Assign):
                    continue
                for target in node.targets:
                    if isinstance(target, ast.Name) and target.id == "METHODS":
                        val = ast.literal_eval(node.value)
                        if isinstance(val, (list, tuple)) and all(isinstance(x, str) for x in val) and val:
                            ids = list(val)
                    elif isinstance(target, ast.Name) and target.id == "LABELS":
                        val = ast.literal_eval(node.value)
                        if isinstance(val, dict):
                            ext_labels = {str(k): str(v) for k, v in val.items()}
        except Exception:
            pass
    use_ids = ids or list(_FALLBACK_METHODS)
    out = []
    for k in use_ids:
        lbl = _METHOD_LABELS.get(k) or ext_labels.get(k, k).replace("{lam:g}", "L0")
        out.append({"id": k, "label": lbl})
    return out


def _find_venv_python(denoise_dir):
    if not denoise_dir:
        return ""
    cands = (
        [os.path.join(denoise_dir, ".venv", "Scripts", "python.exe")]
        if os.name == "nt"
        else [os.path.join(denoise_dir, ".venv", "bin", "python"),
              os.path.join(denoise_dir, ".venv", "bin", "python3")]
    )
    for p in cands:
        if os.path.isfile(p):
            return p
    return ""


def get_denoise_config():
    disk = _read_disk_config()
    dn = disk.get("denoise") if isinstance(disk.get("denoise"), dict) else {}
    d = str(dn.get("dir") or "").strip()
    methods = discover_methods(d)
    valid = {x["id"] for x in methods}
    m = str(dn.get("method") or methods[0]["id"]).strip()
    if m not in valid:
        m = methods[0]["id"]
    try:
        l0 = float(dn.get("l0", 0.001))
        if not (0.0 <= l0 <= 0.1):
            l0 = 0.001
    except (TypeError, ValueError):
        l0 = 0.001
    return {"dir": d, "method": m, "l0": l0}


def save_denoise_config(denoise_dir, method="esrgan60_l0", l0=0.001):
    d = str(denoise_dir or "").strip()
    methods = discover_methods(d)
    valid = {x["id"] for x in methods}
    m = str(method or methods[0]["id"]).strip()
    if m not in valid:
        raise ValueError(f"不支持的降噪方案：{m}")
    try:
        l0_val = float(l0)
    except (TypeError, ValueError):
        raise ValueError("L0 强度必须是数字（如 0.001，填 0 可跳过 L0）")
    if not (0.0 <= l0_val <= 0.1):
        raise ValueError("L0 强度范围应在 0 ~ 0.1 之间（推荐 0.0005 ~ 0.002）")
    disk = _read_disk_config()
    disk["denoise"] = {"dir": d, "method": m, "l0": l0_val}
    _write_disk_config(disk)
    log(f"降噪配置已保存：dir={d or '(空)'} method={m} l0={l0_val}")
    return check_status()


def check_status():
    cfg = get_denoise_config()
    d = cfg["dir"]
    methods = discover_methods(d)
    base = {
        "configured": bool(d),
        "ready": False,
        "dir": d,
        "method": cfg["method"],
        "l0": cfg["l0"],
        "methods": methods,
        "python": "",
        "message": "",
    }
    if not d:
        base["message"] = "未配置工具路径（选填）"
        return base
    if not os.path.isdir(d):
        base["message"] = f"目录不存在：{d}"
        return base
    script = os.path.join(d, "denoise.py")
    if not os.path.isfile(script):
        base["message"] = "目录下未找到 denoise.py"
        return base
    py = _find_venv_python(d)
    if not py:
        base["message"] = "未找到 .venv 虚拟环境，请先在该目录运行 python setup_env.py"
        return base
    base["ready"] = True
    base["python"] = py
    base["message"] = "已就绪"
    return base


def _next_output_name(orig_name, suffix="_denoise"):
    stem, _ = os.path.splitext(orig_name)
    cand = f"{stem}{suffix}.png"
    if not os.path.exists(os.path.join(OUTPUT_DIR, cand)):
        return cand
    i = 2
    while True:
        cand = f"{stem}{suffix}-{i}.png"
        if not os.path.exists(os.path.join(OUTPUT_DIR, cand)):
            return cand
        i += 1


def run_denoise(name, method=None, l0=None, proxy=""):
    raw = str(name or "").strip()
    fname = os.path.basename(raw)
    if raw != fname or not re.fullmatch(r"[\w.-]+", fname) or os.path.splitext(fname)[1].lower() not in IMG_MIMES:
        raise ValueError("非法文件名")
    src = os.path.join(OUTPUT_DIR, fname)
    if not os.path.isfile(src):
        raise ValueError("原图不存在")

    st = check_status()
    if not st["ready"]:
        raise ValueError(f"降噪工具未就绪：{st['message']}")

    use_method = str(method or st["method"]).strip()
    valid_methods = {x["id"] for x in st["methods"]}
    if use_method not in valid_methods:
        raise ValueError(f"不支持的降噪方案：{use_method}")
    use_l0 = st["l0"] if l0 is None else float(l0)
    if not (0.0 <= use_l0 <= 0.1):
        raise ValueError("L0 强度范围应在 0 ~ 0.1 之间")

    script = os.path.join(st["dir"], "denoise.py")
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    if proxy:
        env.setdefault("HTTP_PROXY", proxy)
        env.setdefault("HTTPS_PROXY", proxy)

    t0 = time.time()
    log(f"开始降噪 | {fname} | 方案={use_method} L0={use_l0}")
    with tempfile.TemporaryDirectory(prefix="snoakari_denoise_") as tmpdir:
        cmd = [st["python"], script, src, "--out", tmpdir, "--method", use_method, "--l0", str(use_l0)]
        kwargs = {
            "cwd": st["dir"],
            "env": env,
            "capture_output": True,
            "text": True,
            "encoding": "utf-8",
            "errors": "replace",
            "timeout": 600,
        }
        if os.name == "nt":
            kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.run(cmd, **kwargs)
        if proc.returncode != 0:
            err_txt = (proc.stderr or proc.stdout or "").strip()
            snippet = err_txt[-600:] if len(err_txt) > 600 else err_txt
            raise RuntimeError(f"降噪进程退出码 {proc.returncode}：{snippet or '无详细输出'}")

        stem = os.path.splitext(fname)[0]
        expected = os.path.join(tmpdir, f"{stem}_{use_method}.png")
        if not os.path.isfile(expected):
            pngs = [os.path.join(tmpdir, f) for f in os.listdir(tmpdir) if f.lower().endswith(".png")]
            if not pngs:
                raise RuntimeError("降噪执行完成但未找到输出图片")
            expected = pngs[0]

        out_name = _next_output_name(fname)
        dst = os.path.join(OUTPUT_DIR, out_name)
        shutil.copy2(expected, dst)

    elapsed = round(time.time() - t0, 1)
    size = os.path.getsize(dst)
    # 继承原图提示词元数据（若存在），不改动原图
    old_meta = load_meta().get(fname)
    new_meta = dict(old_meta) if isinstance(old_meta, dict) else {}
    new_meta["denoised_from"] = fname
    new_meta["denoise_method"] = use_method
    new_meta["denoise_l0"] = use_l0
    new_meta["ts"] = int(time.time())
    save_meta_entries({out_name: new_meta})

    log(f"降噪完成 | {fname} -> {out_name}（{size // 1024} KB，耗时 {elapsed}s）")
    return {
        "ok": True,
        "name": out_name,
        "url": f"/outputs/{out_name}",
        "size": size,
        "elapsed": elapsed,
        "denoised_from": fname,
        "meta": new_meta,
    }


def _probe_denoise_app(timeout=1.5):
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{DENOISE_APP_PORT}/api/info", method="GET")
        with _LOCAL_OPENER.open(req, timeout=timeout) as r:
            d = json.loads(r.read().decode("utf-8", "replace"))
            if isinstance(d, dict) and d.get("app") == "anime-denoise":
                return d
    except Exception:
        pass
    return None


def _snapshot_pngs(folder):
    snap = {}
    if not folder or not os.path.isdir(folder):
        return snap
    for fn in os.listdir(folder):
        if not fn.lower().endswith(".png"):
            continue
        p = os.path.join(folder, fn)
        try:
            if os.path.isfile(p):
                st = os.stat(p)
                snap[fn] = (st.st_mtime_ns, st.st_size)
        except OSError:
            pass
    return snap


def _import_precise_file(src_path, source_name, remove_src=False):
    base_for_name = source_name or os.path.basename(src_path)
    out_name = _next_output_name(base_for_name, suffix="_denoise_pro")
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    dst = os.path.join(OUTPUT_DIR, out_name)
    shutil.copy2(src_path, dst)
    if remove_src:
        try:
            os.remove(src_path)
        except OSError:
            pass
    size = os.path.getsize(dst)
    old_meta = load_meta().get(source_name) if source_name else None
    new_meta = dict(old_meta) if isinstance(old_meta, dict) else {}
    new_meta["denoised_from"] = source_name or os.path.basename(src_path)
    new_meta["denoise_mode"] = "precise"
    new_meta["ts"] = int(time.time())
    save_meta_entries({out_name: new_meta})
    log(f"精确降噪回传 | {source_name or os.path.basename(src_path)} -> {out_name}（{size // 1024} KB）")
    return {
        "name": out_name,
        "url": f"/outputs/{out_name}",
        "size": size,
        "denoised_from": new_meta["denoised_from"],
        "meta": new_meta,
    }


def _watch_loop():
    global _WATCH_THREAD
    while True:
        time.sleep(1.0)
        with _WATCH_LOCK:
            if not _WATCH_STATE["active"]:
                _WATCH_THREAD = None
                return
            if time.time() - _WATCH_STATE["started"] > 1800:
                _WATCH_STATE["active"] = False
                _WATCH_THREAD = None
                return
            wdir = _WATCH_STATE["watch_dir"]
            is_inbox = _WATCH_STATE["is_inbox"]
            src_name = _WATCH_STATE["source_name"]
            seen = dict(_WATCH_STATE["seen"])

        cur = _snapshot_pngs(wdir)
        new_files = [fn for fn, sig in cur.items() if seen.get(fn) != sig and sig[1] > 0]
        if not new_files:
            continue
        for fn in sorted(new_files):
            fp = os.path.join(wdir, fn)
            if not os.path.isfile(fp):
                continue
            try:
                item = _import_precise_file(fp, src_name, remove_src=is_inbox)
                with _WATCH_LOCK:
                    if not is_inbox:
                        _WATCH_STATE["seen"][fn] = cur[fn]
                    else:
                        _WATCH_STATE["seen"].pop(fn, None)
                    _WATCH_STATE["imported"].append(item)
                    if len(_WATCH_STATE["imported"]) > 50:
                        _WATCH_STATE["imported"] = _WATCH_STATE["imported"][-50:]
            except Exception as e:
                log(f"精确降噪回传失败（{fn}）：{e}")


def open_precise_denoise(name, proxy=""):
    """拉起/复用 denoise_app.py（可见控制台窗口），并启动输出目录监听实现导出自动回传"""
    global _WATCH_THREAD
    raw = str(name or "").strip()
    fname = os.path.basename(raw)
    if raw != fname or not re.fullmatch(r"[\w.-]+", fname) or os.path.splitext(fname)[1].lower() not in IMG_MIMES:
        raise ValueError("非法文件名")
    if not os.path.isfile(os.path.join(OUTPUT_DIR, fname)):
        raise ValueError("原图不存在")

    st = check_status()
    if not st["ready"]:
        raise ValueError(f"降噪工具未就绪：{st['message']}")
    app_script = os.path.join(st["dir"], "denoise_app.py")
    if not os.path.isfile(app_script):
        raise ValueError("目录下未找到 denoise_app.py")

    info = _probe_denoise_app()
    if info is None:
        os.makedirs(DENOISE_INBOX_DIR, exist_ok=True)
        env = os.environ.copy()
        env["ANIME_DENOISE_OUTPUT"] = os.path.abspath(DENOISE_INBOX_DIR)
        env["PYTHONIOENCODING"] = "utf-8"
        if proxy:
            env.setdefault("HTTP_PROXY", proxy)
            env.setdefault("HTTPS_PROXY", proxy)
        cmd = [st["python"], app_script, "--no-browser"]
        kwargs = {"cwd": st["dir"], "env": env}
        if os.name == "nt":
            kwargs["creationflags"] = (
                subprocess.CREATE_NEW_CONSOLE | subprocess.CREATE_NEW_PROCESS_GROUP
            )
        else:
            kwargs["start_new_session"] = True
        log(f"启动精确降噪服务：denoise_app.py（输出回传目录 {DENOISE_INBOX_DIR}）")
        subprocess.Popen(cmd, **kwargs)
        deadline = time.time() + 15.0
        while time.time() < deadline:
            time.sleep(0.35)
            info = _probe_denoise_app(timeout=1.2)
            if info is not None:
                break
        if info is None:
            raise RuntimeError("denoise-webui 启动超时，请查看弹出的控制台窗口是否有报错")

    watch_dir = os.path.abspath(info.get("output") or DENOISE_INBOX_DIR)
    os.makedirs(watch_dir, exist_ok=True)
    is_inbox = os.path.normcase(os.path.realpath(watch_dir)) == os.path.normcase(os.path.realpath(DENOISE_INBOX_DIR))
    snap = _snapshot_pngs(watch_dir)

    with _WATCH_LOCK:
        _WATCH_STATE["active"] = True
        _WATCH_STATE["watch_dir"] = watch_dir
        _WATCH_STATE["is_inbox"] = is_inbox
        _WATCH_STATE["source_name"] = fname
        _WATCH_STATE["seen"] = snap
        _WATCH_STATE["started"] = time.time()
        cursor = len(_WATCH_STATE["imported"])
        if _WATCH_THREAD is None or not _WATCH_THREAD.is_alive():
            _WATCH_THREAD = threading.Thread(target=_watch_loop, daemon=True)
            _WATCH_THREAD.start()

    return {
        "ok": True,
        "url": f"http://127.0.0.1:{DENOISE_APP_PORT}/",
        "source_name": fname,
        "watch_dir": watch_dir,
        "cursor": cursor,
    }


def poll_precise_imports(since=0):
    try:
        idx = max(0, int(since))
    except (TypeError, ValueError):
        idx = 0
    with _WATCH_LOCK:
        items = list(_WATCH_STATE["imported"][idx:])
        return {
            "ok": True,
            "active": _WATCH_STATE["active"],
            "source_name": _WATCH_STATE["source_name"],
            "cursor": len(_WATCH_STATE["imported"]),
            "items": items,
        }
