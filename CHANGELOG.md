# Changelog

All notable changes to **AI Studio Veo Hub** will be documented in this file.

To update an existing installation on Windows:
1. Fully exit the app from the **System Tray** (`Thoát hoàn toàn`).
2. Double-click `update.bat` (or run `npm run update`).
3. Reopen the app via `start.bat` (or `npm run app`).

---

## [1.0.0] - 2026-12-13

### Added
- **Electron Desktop Studio + System Tray**: 5 workspaces (Tài khoản & Quota, Dự án & Cảnh, Tạo Video, Thư viện Output, Ghép Video FFmpeg, MCP & Cài đặt) keeping Hub `:48210` live in the background.
- **Hybrid Chrome Extension MV3**: Zero-CDP Chromium launcher (`spawn` + `--load-extension`), bidirectional WebSocket RPC (`/ws/extension`), automatic Flow settings selection, single-take quota guard, clean tab shutdown, and `chrome.debugger` trusted submit support for Image mode (`Nano Banana`).
- **Project & Numbered Scene Pipeline**: Import `phase4.md` (JSON scene blocks) or `EP00X-Flow.txt`, deterministic `S01_<Title>_t1.mp4` naming, multi-take tracking (`★ Chốt Take`), responsive `9:16` / `16:9` storyboard grid (`Gọn / Vừa / Lớn`), and video lightbox navigation.
- **Visual Consistency Suite**:
  - Auto-extraction of Visual Bible (`character`, `prop`, `location`, and `baseAssetId` face inheritance).
  - Nano Banana reference sheet generator directly on Google Flow.
  - Automatic 3-image `Thành phần` (Ingredients) attachment and FFmpeg last-frame `Start Frame` (`Khung hình`) continuity with DAG dependency scheduling.
  - Prompt Optimizer (`visual_locked`, `clean_t2v`, `raw`) replacing `feature-film still`, injecting `Relative heights:`, preserving adult markers, and deduplicating repetitive descriptions.
- **Antigravity MCP Server (`10 tools`)**: Full automation from script import and asset generation to scene visual locking and batch rendering.
- **User Distribution Package**: Portable `install.bat`, `start.bat`, `update.bat`, MIT `LICENSE`, and comprehensive [docs/AGENT_VISUAL_SPEC.md](docs/AGENT_VISUAL_SPEC.md).
