<p align="center"><img src="assets/docs_banner.webp" alt="SnoAkari gpt-image WebUI banner" width="800"></p>

# SnoAkari gpt-image WebUI

[![Version](https://img.shields.io/badge/version-2.3.1-green)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Python 3.8+](https://img.shields.io/badge/python-3.8%2B-blue)](https://www.python.org/)

专为本地便捷生图而设计：浏览器里调用 OpenAI 兼容协议（`/v1/images/*`）的图像服务——中转站、各类聚合网关均可接入，文生图、改图、多图融合；中转站快速切换分组，素材统一收藏管理。零依赖纯 Python 标准库，双击即用；密钥只存本机，不经第三方服务器。

~~其实就是开发者本人没米，中转站API又不稳定，为了手里的API能哪个好使切哪个，而搞出来的本地调接口小工具。~~

## 快速开始

```bash
git clone https://github.com/Licne/snoakari-gpt-image-webui.git
cd snoakari-gpt-image-webui
python app.py
```

Windows 双击 `启动WebUI.bat` 即可，浏览器自动打开 http://127.0.0.1:8787。

配置：复制 `config.example.json` 为 `data/config.json`，填入密钥（`groups` 支持多个中转站，页面上方一键切换）：

```json
{
  "active_group": "我的中转站",
  "groups": [
    { "name": "我的中转站", "base_url": "https://你的中转站地址", "api_key": "sk-你的密钥", "models": [], "proxy": "" }
  ]
}
```

`models` 留空则使用内置模型列表；也可在页面右上角 ⚙ 里改配置，自动获取模型列表。

`data/` 目录为用户数据，含全部本地数据（密钥/收藏/生成图），操作文件时注意不要泄露密钥。

## 功能

- 文生图 / 改图·多图融合（支持拖拽、`Ctrl+V` 直接粘贴剪贴板图片、`Ctrl+Enter` 快捷生成）
- 蒙版绘制：支持在原图上直接涂抹重绘区域，内置画笔、橡皮擦与 `Ctrl+Z` 多步撤销
- 后台任务：生成中转入后台继续填参，页顶常驻任务入口，随时查看进度、中止或原参数重试
- 分组管理：多组地址/密钥/模型列表，页顶一键切换；每组自动记住上次使用的模型，拉取模型列表顺带展示接口延迟（零 Token 消耗）
- 模型系列参数适配：gpt-image 系全参数，其他系列自动隐藏不兼容参数
- 本地参数记录与复用：提示词与生成参数仅存于本地 `data/meta.json`，绝不写入图片文件（导出无隐私残留）；灯箱预览支持查看提示词、键盘左右切图与一键复用参数
- 作品管理与回收站：多收藏夹管理、本地图片导入、zip 导出包跨机迁移（内容哈希去重）；支持先移入回收站、随时还原（含原收藏夹关联）或永久删除
- 大图流畅浏览：浏览器端 IndexedDB 缩略图缓存 + 自动无限滚动，配合 HTTP ETag 缓存，2K/4K 图库滑动顺滑
- 隐私遮罩：上班摸鱼模糊全部预览图，单击单张切换，双击放大查看
- 快捷引用改图：历史记录、灯箱与作品管理页均可一键把图加入改图输入列表
- 二次元一键降噪 & 精确降噪（可选插件）：在 ⚙ 设置填写本地 [gpt-anime-denoise](https://github.com/CXP-2024/gpt-anime-denoise) 目录后，卡片与灯箱自动出现「降噪」与「精确降噪」按钮——「降噪」直接一键去噪另存新图；「精确降噪」自动复制原图到剪贴板并打开 `denoise-webui`（按 `Ctrl+V` 即可导入局部精修），导出后自动回传到本库；所有降噪结果均带专属「✨ 降噪 / ✨ 精修降噪」角标并保留原图与提示词记录
- AI Agent 接口与配套 Skill：内置本机回环专用的 `/api/agent/*` 接口与 [skill/gpt-image-webui-caller/](skill/gpt-image-webui-caller/SKILL.md)（零依赖 CLI），支持生图前零 Token 并发探活择优、有边界换组重试（硬封顶 ≤ 2 次）、不兼容参数自动过滤并提示，以及与 `data/` 彻底隔离的 `exports/agent/` 交付目录，让 AI 安全调用本地中转站生图/改图且不接触密钥与私有图库

## 常见问题

- **双击 bat 闪退**：地址栏输入 `cmd` 回车，执行 `python app.py` 看报错
- **端口占用**：改用 `python app.py --port 9000`
- **走代理**：⚙ 设置填 `http://127.0.0.1:端口`

## AI Agent 调用（Skill）

项目内置本机回环专用接口（`/api/agent/info`、`/api/agent/probe`、`/api/agent/generate`、`/api/agent/jobs/<id>`）与配套零依赖 Skill：[skill/gpt-image-webui-caller/](skill/gpt-image-webui-caller/SKILL.md)。

- **安装 Skill**：将 `skill/gpt-image-webui-caller/` 复制到你的 AI 工具全局 Skill 目录（如 Antigravity 的 `~/.gemini/config/skills/`）；如需 AI 在服务未运行时自动拉起，可在该 Skill 目录下新建 `webui_path.txt` 写入本项目路径（或通过 `--webui-dir` 传入），拉起时会打开**可见的独立控制台窗口**，不隐藏后台进程。
- **安全与防烧钱机制**：
  - 仅允许 `127.0.0.1` / `::1` 本机回环调用，密钥零暴露；
  - 严禁调用方读写 `data/` 私有目录，成图自动复制干净副本至 `exports/agent/`（或 `--output-dir`）交付；
  - 生图前零 Token 并发探活择优，失败按上限（硬封顶 ≤ 2 次）换组补救，触达上限立刻熔断并带出 `do_not_auto_retry: true`（已计费直链下载失败提供 `rescue_url` 且禁止重跑）；
  - 不兼容参数自动过滤并在返回的 `sent_params` / `ignored_params` 中如实提示，支持 `--extra-param` / `--extra-json` 透传扩展字段。

## 更新日志

见 [CHANGELOG.md](CHANGELOG.md)。

## License

[MIT](LICENSE)
