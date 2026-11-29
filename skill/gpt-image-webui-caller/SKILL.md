---
name: gpt-image-webui-caller
description: Caller client for the user's local SnoAkari gpt-image WebUI service. Use whenever the user wants to probe relay stations, generate images (text-to-image), or edit/fuse local images (with optional PNG masks) through their locally running gpt-image WebUI, while keeping API keys and private data/ directories strictly isolated.
---

# SnoAkari gpt-image WebUI Caller

Use `scripts/webui_cli.py` to call the user's local SnoAkari gpt-image WebUI (`http://127.0.0.1:8787`, or `GPT_IMAGE_WEBUI_URL`).
If the local WebUI is not running yet, `webui_cli.py` tries to launch `app.py --no-browser` in a **visible new console window** (never as an invisible hidden background process, so the user can always view logs and close it anytime), resolving the project folder via `--webui-dir`, `GPT_IMAGE_WEBUI_DIR`, `webui_path.txt`, or the parent repo. If the path cannot be found (`needs_webui_start: true`), ask the user either to start WebUI manually (`python app.py` / `启动WebUI.bat`) or to provide their local `snoakari-gpt-image-webui` folder path so you can pass `--webui-dir <path>` to launch it in a visible console window.

## Core Safety & Budget Guardrails (MANDATORY)

1. **NEVER read or access `data/` inside the WebUI directory.**
   - `data/` holds private API keys (`data/config.json`) and private galleries.
   - The Agent API automatically copies clean generated images (zero embedded prompt metadata) to `exports/agent/` (or `--output-dir`) and returns only `images[].file_path`. Always read ONLY `file_path`.
2. **NEVER loop-retry after failure (`do_not_auto_retry: true`).**
   - The server already performs pre-flight connectivity probing and bounded fallback/retry (hard ceiling: max 2 retries across candidate groups).
   - If `webui_cli.py` returns `"ok": false` / `"do_not_auto_retry": true`, **STOP IMMEDIATELY**. Do NOT re-invoke on your own. Report `attempts` (group, model, raw error message) clearly to the user and wait for explicit instruction.
3. **NEVER regenerate if `rescue_url` is returned.**
   - A non-empty `rescue_url` means the image was already generated and billed, and only URL download failed after 3 attempts. Give `rescue_url` directly to the user to retrieve manually.

## Model & Parameter Compatibility Philosophy

Third-party relay stations vary widely: even the same model name (e.g., `gpt-image-2.5`) may support different parameters depending on the relay.
- Before using unfamiliar model-specific parameters, look up the model's documentation or run `info` first.
- The server applies a lightweight compatibility layer: obviously unsupported parameters (e.g., `background` in `edit` mode, `output_compression` with `png`, or `gpt-image`-only options on non-`gpt-image` models) are **automatically ignored instead of failing the request**, and the response explicitly reports both:
  - `sent_params`: parameters actually sent upstream;
  - `ignored_params`: any parameters skipped locally and why.
- For model- or relay-specific parameters beyond the standard CLI flags (e.g., `input_fidelity`, `aspect_ratio`), pass them via `--extra-param key=value` or `--extra-json '{...}'`.

## Workflow

### 1. Discover groups, models, and latency (zero-token)

```bash
python scripts/webui_cli.py info
python scripts/webui_cli.py probe --fresh
```

### 2. Generate or Edit Images

**Text-to-image (`generate`)**:

```bash
python scripts/webui_cli.py generate \
  --prompt "A cozy studio desk at sunset, editorial illustration" \
  --model gpt-image-2.5-flare \
  --size 1536x1024 \
  --quality high \
  --format png \
  --collection "工作素材"
```

**Image editing / multi-image fusion (`edit`)**:

```bash
python scripts/webui_cli.py edit \
  --prompt "Replace the background with a rainy neon street at night, keep subject unchanged" \
  --image "C:/path/to/subject.png" \
  --image "C:/path/to/style_ref.png" \
  --mask "C:/path/to/mask.png" \
  --model gpt-image-2.5-sunburst \
  --size 1024x1536
```

**Full CLI Options (`generate` / `edit`)**:
- `--prompt TEXT` / `--prompt-file PATH` (recommended on Windows for long/multi-line prompts)
- `--model NAME` (omit to use WebUI default)
- `--size VALUE` (`auto`, preset `WxH` from `info`, or custom `WxH` where width & height are multiples of 16 and aspect ratio is within 1:3~3:1)
- `--n 1..10`
- `--quality auto|low|medium|high|xhigh|max`
- `--background auto|transparent|opaque` (text-to-image only; `transparent` is ignored for `jpeg`)
- `--format png|jpeg|webp` and `--compression 0..100` (`jpeg`/`webp` only)
- `--moderation auto|low`
- `--extra-param key=value` (repeatable) / `--extra-json '{...}'` (pass-through for relay/model-specific fields)
- `--image PATH` (repeatable, up to 16, `edit` only) and `--mask PATH` (PNG, transparent = redraw region, `edit` only)
- `--group NAME`, `--fallback-groups A,B`, `--no-fallback`, `--max-retries 0..2`, `--no-probe`, `--fresh-probe`
- `--collection NAME_OR_ID` (auto-creates if missing)
- `--output-dir ABS_PATH` (defaults to `exports/agent/`; cannot be inside `data/`)

### 3. Inspect Delivered Output

On success, stdout prints JSON including `images[].file_path`, `sent_params`, and `ignored_params`:
- Check `ignored_params` so you know if any requested option was skipped locally.
- Call `read_file` on `images[i].file_path` to visually verify the result.
- If refinement is needed (within user-approved budget), pass that `file_path` into a follow-up `edit` call.
