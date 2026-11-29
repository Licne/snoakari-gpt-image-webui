---
name: gpt-image-webui-caller
description: Call the user's local SnoAkari gpt-image WebUI service to probe relay stations, generate images (text-to-image), or edit/fuse local images with optional PNG masks.
---

# SnoAkari gpt-image WebUI Caller

Use `scripts/webui_cli.py` to call the user's local SnoAkari gpt-image WebUI (`http://127.0.0.1:8787`, or `GPT_IMAGE_WEBUI_URL`).
If `webui_cli.py` returns `needs_webui_start: true`, ask the user either to start WebUI manually (`python app.py` / `启动WebUI.bat`) or to provide their local `snoakari-gpt-image-webui` folder path and pass it via `--webui-dir <path>`.

## Rules (MANDATORY)

1. **NEVER read or access `data/` inside the WebUI directory.** Read only `images[].file_path` returned by `webui_cli.py`.
2. **NEVER retry on your own after failure (`do_not_auto_retry: true`).** The server already runs probing and bounded retries. When `"ok": false` is returned, stop immediately, report `attempts` (group, model, raw error) to the user, and wait for instruction.
3. **NEVER regenerate if `rescue_url` is non-empty.** Give `rescue_url` directly to the user to retrieve the already-generated image.

## Parameters & Compatibility

- Supported parameters vary by model and relay; run `info` or check model docs if unsure.
- Obviously incompatible standard flags are ignored locally instead of failing; inspect `sent_params` and `ignored_params` in the response.
- Pass extra model- or relay-specific fields via `--extra-param key=value` or `--extra-json '{...}'`.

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

**CLI Options (`generate` / `edit`)**:
- `--prompt TEXT` / `--prompt-file PATH` (prefer `--prompt-file` on Windows for long/multi-line prompts)
- `--model NAME` (omit for WebUI default)
- `--size VALUE` (`auto`, preset `WxH` from `info`, or custom `WxH` with width & height multiples of 16 and ratio within 1:3~3:1)
- `--n 1..10`
- `--quality auto|low|medium|high|xhigh|max`
- `--background auto|transparent|opaque` (text-to-image only; `transparent` is ignored for `jpeg`)
- `--format png|jpeg|webp` and `--compression 0..100` (`jpeg`/`webp` only)
- `--moderation auto|low`
- `--extra-param key=value` (repeatable) / `--extra-json '{...}'`
- `--image PATH` (repeatable, up to 16, `edit` only) and `--mask PATH` (PNG, transparent = redraw region, `edit` only)
- `--group NAME`, `--fallback-groups A,B`, `--no-fallback`, `--max-retries 0..2`, `--no-probe`, `--fresh-probe`
- `--collection NAME_OR_ID` (auto-creates if missing)
- `--output-dir ABS_PATH` (defaults to `exports/agent/`; cannot be inside `data/`)

### 3. Inspect Output

- Check `ignored_params` in the JSON output to see if any flag was skipped locally.
- Call `read_file` on `images[i].file_path` to inspect the generated image.
- For follow-up edits, pass that `file_path` into `edit --image <file_path>`.
