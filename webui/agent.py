#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Agent 本地调用层：并发探活择优、有边界换组重试、交付目录隔离（绝不暴露 data/ 路径）"""
import base64
import concurrent.futures
import json
import os
import shutil
import threading
import time
import urllib.error
import urllib.request
import uuid

from . import collections as CL
from .generate import DownloadFailedError, do_generate, sniff_ext
from .jobs import _ACTIVE_JOBS, _JOBS_LOCK
from .network import _make_opener
from .storage import (BACKGROUNDS, BASE_DIR, DATA_DIR, FORMATS, IMG_MIMES, MODELS,
                      MODERATIONS, OUTPUT_DIR, QUALITIES, SIZE_GROUPS, SIZE_PRESETS,
                      log, mask_key)
from .version import APP_VER

AGENT_EXPORT_DIR = os.path.join(BASE_DIR, "exports", "agent")
PROBE_TTL = 60.0
PROBE_TIMEOUT = 6.0
MAX_RETRIES_CEILING = 2  # 硬性重试天花板（含首次最多 3 次尝试，绝不死循环）

_PROBE_LOCK = threading.Lock()
_PROBE_CACHE = {}  # cache_key -> (ts, result_dict)

_AGENT_LOCK = threading.Lock()
_AGENT_JOBS = {}   # job_id -> status dict


def is_loopback(ip):
    """仅允许本机回环调用 Agent 接口，防止局域网越权读写本地路径"""
    return str(ip or "").strip() in ("127.0.0.1", "::1", "::ffff:127.0.0.1")


def _is_inside(path, parent):
    try:
        rp = os.path.realpath(path)
        rparent = os.path.realpath(parent)
        return os.path.commonpath([rp, rparent]) == rparent
    except ValueError:
        return False


def _probe_one(g, fresh=False, timeout=PROBE_TIMEOUT):
    name = g.get("name") or ""
    url = (g.get("base_url") or "").strip().rstrip("/")
    key = (g.get("api_key") or "").strip()
    proxy = (g.get("proxy") or "").strip()
    if not key:
        return {"name": name, "ok": False, "latency_ms": None, "status_code": None,
                "error": "未配置 API 密钥", "models_count": 0, "has_key": False}
    if not url.startswith("http"):
        return {"name": name, "ok": False, "latency_ms": None, "status_code": None,
                "error": "中转站地址非法", "models_count": 0, "has_key": True}

    ckey = (name, url, proxy, mask_key(key))
    now = time.time()
    if not fresh:
        with _PROBE_LOCK:
            hit = _PROBE_CACHE.get(ckey)
            if hit and (now - hit[0]) < PROBE_TTL:
                out = dict(hit[1])
                out["cached"] = True
                return out

    opener = _make_opener(proxy)
    req = urllib.request.Request(
        url + "/v1/models",
        headers={"Authorization": f"Bearer {key}", "User-Agent": f"gpt-image-webui/{APP_VER}"},
        method="GET",
    )
    t0 = time.perf_counter()
    try:
        with opener.open(req, timeout=timeout) as r:
            raw = r.read().decode("utf-8", "replace")
            status = getattr(r, "status", 200)
        ms = int((time.perf_counter() - t0) * 1000)
        models_count = 0
        try:
            data = json.loads(raw)
            if isinstance(data, dict) and isinstance(data.get("data"), list):
                models_count = len(data["data"])
        except Exception:
            pass
        res = {"name": name, "ok": True, "latency_ms": ms, "status_code": status,
               "error": "", "models_count": models_count, "has_key": True, "cached": False}
    except urllib.error.HTTPError as e:
        ms = int((time.perf_counter() - t0) * 1000)
        try:
            detail = e.read().decode("utf-8", "replace").strip()[:200]
        except Exception:
            detail = ""
        res = {"name": name, "ok": False, "latency_ms": ms, "status_code": e.code,
               "error": f"HTTP {e.code}" + (f": {detail}" if detail else ""),
               "models_count": 0, "has_key": True, "cached": False}
    except Exception as e:
        ms = int((time.perf_counter() - t0) * 1000)
        res = {"name": name, "ok": False, "latency_ms": ms, "status_code": None,
               "error": f"{type(e).__name__}: {e}", "models_count": 0,
               "has_key": True, "cached": False}

    with _PROBE_LOCK:
        _PROBE_CACHE[ckey] = (time.time(), dict(res))
    return res


def probe_groups(app_config, group_names=None, fresh=False, timeout=PROBE_TIMEOUT):
    """并发探活各中转站分组（零 Token 消耗），按在线优先 + 延迟升序排列"""
    groups = list(app_config.get("groups") or [])
    if group_names:
        allow = set(group_names)
        groups = [g for g in groups if g.get("name") in allow]
    if not groups:
        return []
    workers = min(8, max(1, len(groups)))
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(lambda g: _probe_one(g, fresh=fresh, timeout=timeout), groups))
    results.sort(key=lambda x: (0 if x["ok"] else 1, x["latency_ms"] if x["latency_ms"] is not None else 999999))
    return results


def get_agent_info(app_config):
    """返回 Agent 发现信息（脱敏、绝不暴露 API 密钥与 data/ 内部路径）"""
    groups = []
    for g in (app_config.get("groups") or []):
        groups.append({
            "name": g["name"],
            "has_key": bool(g.get("api_key")),
            "models": g.get("models") or list(MODELS),
            "last_model": g.get("last_model") or "",
        })
    cols = CL.list_collections().get("collections") or []
    return {
        "ok": True,
        "version": APP_VER,
        "active_group": app_config.get("group") or "",
        "default_model": app_config.get("model") or "",
        "groups": groups,
        "sizes": SIZE_PRESETS,
        "size_groups": SIZE_GROUPS,
        "qualities": QUALITIES,
        "backgrounds": BACKGROUNDS,
        "formats": FORMATS,
        "moderations": MODERATIONS,
        "collections": [{"id": c["id"], "name": c["name"], "count": c["count"]} for c in cols],
        "delivery_dir": os.path.abspath(AGENT_EXPORT_DIR),
        "max_retries_ceiling": MAX_RETRIES_CEILING,
    }


def _read_local_image(path, label="图片", require_png=False):
    p = str(path or "").strip()
    if not p:
        raise ValueError(f"{label}路径不能为空")
    if not os.path.isabs(p):
        raise ValueError(f"{label}必须使用绝对路径：{p}")
    if _is_inside(p, DATA_DIR):
        raise ValueError(f"安全限制：不允许直接读取 data/ 内部目录文件（{p}）")
    if not os.path.isfile(p):
        raise ValueError(f"{label}文件不存在：{p}")
    size = os.path.getsize(p)
    if size <= 0:
        raise ValueError(f"{label}文件内容为空：{p}")
    if size > 20 * 1024 * 1024:
        raise ValueError(f"{label}超过 20MB 上限：{p}")
    with open(p, "rb") as f:
        blob = f.read()
    ext = sniff_ext(blob, fallback="")
    if ext not in IMG_MIMES:
        raise ValueError(f"{label}不是有效的 PNG/JPG/WEBP 图片：{p}")
    if require_png and ext != ".png":
        raise ValueError(f"蒙版必须是 PNG 格式：{p}")
    return {
        "name": os.path.basename(p),
        "mime": IMG_MIMES[ext],
        "data": base64.b64encode(blob).decode("ascii"),
    }


def _validate_output_dir(output_dir):
    if not output_dir:
        return os.path.abspath(AGENT_EXPORT_DIR)
    p = str(output_dir).strip()
    if not os.path.isabs(p):
        raise ValueError(f"output_dir 必须为绝对路径：{p}")
    if _is_inside(p, DATA_DIR):
        raise ValueError("安全限制：output_dir 不能指向 WebUI 私有 data/ 目录")
    return os.path.abspath(p)


def _deliver_images(image_items, delivery_dir):
    """把内部 outputs/ 成图复制到隔离交付目录，仅返回交付路径，不暴露 data/"""
    os.makedirs(delivery_dir, exist_ok=True)
    delivered = []
    for im in image_items:
        name = im["name"]
        src = os.path.join(OUTPUT_DIR, name)
        dst = os.path.join(delivery_dir, name)
        shutil.copy2(src, dst)
        delivered.append({
            "name": name,
            "file_path": os.path.abspath(dst),
            "size": im.get("size", os.path.getsize(dst)),
        })
    return delivered


def _assign_collection(image_names, col_spec, create_if_missing=False):
    if not col_spec or not image_names:
        return None
    spec = str(col_spec).strip()
    if not spec:
        return None
    cols = CL.list_collections().get("collections") or []
    hit = next((c for c in cols if c["id"] == spec or c["name"] == spec), None)
    if hit is None:
        if create_if_missing:
            hit = CL.create_collection(spec)
        else:
            return None
    for name in image_names:
        try:
            CL.set_item(hit["id"], name, True)
        except Exception:
            pass
    return hit["name"]


def _is_non_retryable_http(code, detail):
    """明显属于提示词/参数/内容审核拒绝的 400 错误不盲目重试"""
    if code != 400:
        return False
    low = (detail or "").lower()
    keywords = ("moderation", "safety", "content_policy", "invalid_request", "rejected", "blocked", "敏感", "审核", "违规")
    return any(k in low for k in keywords)


def _select_candidates(app_config, model, group_name, fallback_groups, auto_fallback):
    all_groups = list(app_config.get("groups") or [])
    by_name = {g["name"]: g for g in all_groups}

    def eligible(g):
        if not g or not g.get("api_key"):
            return False
        ms = g.get("models") or list(MODELS)
        return (not model) or (model in ms)

    ordered = []
    seen = set()

    def add_group(g):
        if g and g["name"] not in seen and eligible(g):
            ordered.append(g)
            seen.add(g["name"])

    if group_name:
        if group_name not in by_name:
            raise ValueError(f"指定的分组不存在：{group_name}")
        g0 = by_name[group_name]
        if not g0.get("api_key"):
            raise ValueError(f"指定的分组「{group_name}」未配置密钥")
        # 显式指定分组时放宽模型白名单校验（允许尝试中转站自定义模型名）
        ordered.append(g0)
        seen.add(g0["name"])
    else:
        cur = by_name.get(app_config.get("group") or "")
        add_group(cur)

    if fallback_groups:
        for fn in fallback_groups:
            add_group(by_name.get(str(fn).strip()))
    elif auto_fallback:
        for g in all_groups:
            add_group(g)

    if not ordered:
        raise ValueError(f"没有可用分组（均未配置密钥或不包含模型 {model}）")
    return ordered


def _update_agent_job(job_id, **fields):
    with _AGENT_LOCK:
        j = _AGENT_JOBS.get(job_id)
        if j is not None:
            j.update(fields)


def get_agent_job(job_id):
    with _AGENT_LOCK:
        j = _AGENT_JOBS.get(job_id)
        if j is None:
            return None
        out = dict(j)
    if out.get("status") == "running":
        out["elapsed"] = round(time.time() - out["t0"], 1)
    return out


def submit_agent_job(app_config, payload):
    """校验参数并异步提交 Agent 生图任务，返回 {ok, job_id}"""
    mode = (payload.get("mode") or "gen").strip()
    if mode not in ("gen", "edit"):
        raise ValueError("mode 必须为 gen 或 edit")
    prompt = (payload.get("prompt") or "").strip()
    if not prompt:
        raise ValueError("提示词不能为空")
    delivery_dir = _validate_output_dir(payload.get("output_dir"))

    prepared_images = []
    prepared_mask = None
    if mode == "edit":
        img_paths = payload.get("image_paths") or []
        if not isinstance(img_paths, list) or not img_paths:
            raise ValueError("改图模式需要传入至少一张 image_paths（本机绝对路径）")
        for p in img_paths[:16]:
            prepared_images.append(_read_local_image(p, label="输入图片"))
        if payload.get("mask_path"):
            prepared_mask = _read_local_image(payload["mask_path"], label="蒙版", require_png=True)

    model = (payload.get("model") or app_config.get("model") or "").strip()
    group_name = (payload.get("group") or "").strip()
    fallback_groups = payload.get("fallback_groups")
    auto_fallback = bool(payload.get("auto_fallback", True))
    candidates = _select_candidates(app_config, model, group_name, fallback_groups, auto_fallback)

    try:
        max_retries = int(payload.get("max_retries", MAX_RETRIES_CEILING))
    except (TypeError, ValueError):
        max_retries = MAX_RETRIES_CEILING
    max_retries = max(0, min(MAX_RETRIES_CEILING, max_retries))

    job_id = f"agent-{int(time.time() * 1000)}-{uuid.uuid4().hex[:6]}"
    entry = {
        "job_id": job_id,
        "status": "running",
        "phase": "queued",
        "mode": mode,
        "model": model,
        "current_group": "",
        "t0": time.time(),
        "elapsed": 0,
        "probe": [],
        "attempts": [],
        "images": [],
        "collection": None,
        "usage": None,
        "sent_params": {},
        "ignored_params": {},
        "error": "",
        "rescue_url": "",
        "do_not_auto_retry": False,
    }
    with _AGENT_LOCK:
        _AGENT_JOBS[job_id] = entry
        done_ids = [k for k, v in _AGENT_JOBS.items() if v["status"] != "running"]
        while len(_AGENT_JOBS) > 60 and done_ids:
            _AGENT_JOBS.pop(done_ids.pop(0), None)

    cfg_snap = {
        "group": app_config.get("group") or "",
        "model": app_config.get("model") or "",
        "groups": [dict(g) for g in (app_config.get("groups") or [])],
    }
    t = threading.Thread(
        target=_run_agent_job,
        args=(job_id, cfg_snap, dict(payload), candidates, prepared_images, prepared_mask, delivery_dir, max_retries),
        daemon=True,
    )
    t.start()
    return {"ok": True, "job_id": job_id, "max_retries": max_retries,
            "candidates": [g["name"] for g in candidates]}


def _run_agent_job(job_id, cfg_snap, payload, candidates, prepared_images, prepared_mask, delivery_dir, max_retries):
    do_probe = bool(payload.get("probe", True))
    fresh_probe = bool(payload.get("fresh_probe", False))
    explicit_group = (payload.get("group") or "").strip()
    auto_fallback = bool(payload.get("auto_fallback", True))
    model = (payload.get("model") or cfg_snap.get("model") or "").strip()
    attempts = []

    try:
        # 1. 并发探活择优（零 Token 消耗）
        ordered = list(candidates)
        if do_probe and ordered:
            _update_agent_job(job_id, phase="probing")
            probe_res = probe_groups({"groups": ordered}, fresh=fresh_probe)
            _update_agent_job(job_id, probe=probe_res)
            probe_map = {r["name"]: r for r in probe_res}
            alive = [g for g in ordered if probe_map.get(g["name"], {}).get("ok")]
            dead = [g for g in ordered if not probe_map.get(g["name"], {}).get("ok")]
            for dg in dead:
                pr = probe_map.get(dg["name"], {})
                attempts.append({
                    "group": dg["name"], "model": model, "stage": "probe",
                    "error": pr.get("error") or "探活不可达",
                })
            if not alive:
                _update_agent_job(
                    job_id, status="failed", phase="",
                    elapsed=round(time.time() - _AGENT_JOBS[job_id]["t0"], 1),
                    attempts=attempts,
                    error="所有候选分组探活均失败，已中止（未发起任何计费生图请求）",
                    do_not_auto_retry=True,
                )
                return
            # 排序：若显式指定了在线分组则保持首选，其余在线分组按延迟升序
            alive.sort(key=lambda g: (
                0 if (explicit_group and g["name"] == explicit_group) else 1,
                probe_map[g["name"]]["latency_ms"] if probe_map[g["name"]]["latency_ms"] is not None else 999999,
            ))
            ordered = alive
            if explicit_group and ordered[0]["name"] != explicit_group and not auto_fallback:
                _update_agent_job(
                    job_id, status="failed", phase="",
                    elapsed=round(time.time() - _AGENT_JOBS[job_id]["t0"], 1),
                    attempts=attempts,
                    error=f"指定分组「{explicit_group}」探活失败且未开启自动降级",
                    do_not_auto_retry=True,
                )
                return

        # 2. 构造有限度尝试序列（优先换不同分组；最多 1 + max_retries 次）
        max_attempts = 1 + max_retries
        plan = list(ordered[:max_attempts])
        if len(plan) == 1 and max_retries >= 1:
            # 仅有一个可用分组时，最多原地补救 1 次
            plan.append(plan[0])

        gen_payload_base = {
            "mode": payload.get("mode", "gen"),
            "prompt": payload.get("prompt", ""),
            "model": model,
            "size": payload.get("size", "auto"),
            "n": payload.get("n", 1),
            "quality": payload.get("quality", "auto"),
            "background": payload.get("background", "auto"),
            "output_format": payload.get("output_format", "png"),
            "output_compression": payload.get("output_compression"),
            "moderation": payload.get("moderation", "auto"),
            "extra_params": payload.get("extra_params") if isinstance(payload.get("extra_params"), dict) else None,
            "images": prepared_images,
            "mask": prepared_mask,
        }

        last_error = ""
        rescue_url = ""
        for idx, g in enumerate(plan):
            if idx > 0 and g["name"] == plan[idx - 1]["name"]:
                time.sleep(3)
            sub_jid = f"{job_id}-try{idx + 1}"
            _update_agent_job(job_id, phase=f"generating (try {idx + 1}/{len(plan)})",
                              current_group=g["name"], attempts=list(attempts))
            req_cfg = {
                "api_key": g["api_key"],
                "base_url": g["base_url"],
                "model": model or (g.get("models") or MODELS)[0],
                "proxy": g.get("proxy") or "",
                "group": g["name"],
            }
            req_payload = dict(gen_payload_base, job_id=sub_jid)
            opener = _make_opener(req_cfg["proxy"])
            try:
                res = do_generate(req_cfg, req_payload, opener=opener)
                delivered = _deliver_images(res["images"], delivery_dir)
                col_name = _assign_collection(
                    [im["name"] for im in res["images"]],
                    payload.get("collection"),
                    create_if_missing=bool(payload.get("create_collection", True)),
                )
                attempts.append({"group": g["name"], "model": res["model"], "stage": "generate", "ok": True})
                _update_agent_job(
                    job_id,
                    status="done",
                    phase="",
                    current_group=g["name"],
                    model=res["model"],
                    elapsed=round(time.time() - _AGENT_JOBS[job_id]["t0"], 1),
                    attempts=attempts,
                    images=delivered,
                    collection=col_name,
                    usage=res.get("usage"),
                    sent_params=res.get("sent_params") or {},
                    ignored_params=res.get("ignored_params") or {},
                    error="",
                    do_not_auto_retry=False,
                )
                return
            except DownloadFailedError as e:
                last_error = str(e)
                rescue_url = e.rescue_url
                attempts.append({"group": g["name"], "model": model, "stage": "download",
                                 "error": last_error, "rescue_url": rescue_url})
                log(f"Agent 任务 {job_id} 下载失败（已计费，禁止重跑生成）：{last_error}")
                break
            except ValueError as e:
                last_error = str(e)
                attempts.append({"group": g["name"], "model": model, "stage": "validate", "error": last_error})
                break
            except urllib.error.HTTPError as e:
                try:
                    detail = e.read().decode("utf-8", "replace").strip()[:800]
                except Exception:
                    detail = str(e)
                last_error = f"HTTP {e.code}" + (f"：{detail}" if detail else "")
                attempts.append({"group": g["name"], "model": model, "stage": "generate",
                                 "http_status": e.code, "error": last_error})
                log(f"Agent 任务 {job_id} 分组={g['name']} 失败：{last_error[:200]}")
                if _is_non_retryable_http(e.code, detail):
                    break
            except Exception as e:
                last_error = f"{type(e).__name__}: {e}"
                attempts.append({"group": g["name"], "model": model, "stage": "generate", "error": last_error})
                log(f"Agent 任务 {job_id} 分组={g['name']} 异常：{last_error[:200]}")
            finally:
                with _JOBS_LOCK:
                    _ACTIVE_JOBS.pop(sub_jid, None)

        _update_agent_job(
            job_id,
            status="failed",
            phase="",
            elapsed=round(time.time() - _AGENT_JOBS[job_id]["t0"], 1),
            attempts=attempts,
            error=last_error or "生成失败",
            rescue_url=rescue_url,
            do_not_auto_retry=True,
        )
    except Exception as e:
        _update_agent_job(
            job_id,
            status="failed",
            phase="",
            elapsed=round(time.time() - _AGENT_JOBS[job_id]["t0"], 1),
            attempts=attempts,
            error=f"{type(e).__name__}: {e}",
            do_not_auto_retry=True,
        )
