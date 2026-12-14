# Changelog

All notable changes to **AI Studio Veo Hub** will be documented in this file.

To update an existing installation on Windows:
1. Fully exit the app from the **System Tray** (`Thoát hoàn toàn`).
2. Double-click `update.bat` (or run `npm run update`).
3. Reopen the app via `start.bat` (or `npm run app`).

---

## [1.0.4] - 2026-12-14

### Fixed
- **Sửa thư mục làm việc của `--worker` trong `update.bat`**: Chuyển `cd /d "%~dp0"` vào chỉ chạy ở nhánh ngoài, giữ nguyên `%CD%` là thư mục cài đặt ứng dụng khi `--worker` chạy từ `%TEMP%`.

---

## [1.0.3] - 2026-12-14

### Fixed
- **Sửa lỗi `update.bat` tự ghi đè trong lúc chạy**: Cho `update.bat` tự sao chép sang `%TEMP%\ai-studio-veo-update.bat` ở chế độ `--worker` trước khi chạy `git pull` / giải nén ZIP, đảm bảo `cmd.exe` không bị lệch offset khi chính `update.bat` được cập nhật lên bản mới.

---

## [1.0.2] - 2026-12-14

### Fixed & Improved
- **Cập nhật 1-Click không cần cài Git (`Zero-Git Update`)**:
  - Nâng cấp `update.bat` tự tìm Git ở các đường dẫn phổ biến; nếu máy người dùng **chưa cài Git** (hoặc thiếu `.git`), script tự động tải gói cập nhật ZIP trực tiếp từ GitHub (`refs/heads/main.zip`), giải nén và ghi đè mã nguồn an toàn (giữ nguyên `.git`, `node_modules`, `bundled_data`, dữ liệu tại `%USERPROFILE%\.aistudio_veo`), sau đó chạy `npm install` và `npm run build`.
  - Nâng cấp `src/core/updater.ts` (`applyZipUpdate`) và nút **Cập nhật ngay (1-Click)** trong giao diện để tự động fallback sang tải ZIP khi máy không có Git.

---

## [1.0.1] - 2026-12-14

### Fixed
- **Nút `+ Thêm Tài Khoản Google` & Đổi tên Video trong Electron**: Thay thế toàn bộ `window.prompt()` (không được Electron Desktop hỗ trợ) bằng hộp thoại `#textInputModal` chuẩn dark-UI (hỗ trợ auto-focus, `Enter` xác nhận, `Escape` hủy).

### Added
- **Kiểm tra & Cập nhật 1-Click từ GitHub (`src/core/updater.ts`)**:
  - Tự động kiểm tra phiên bản mới từ GitHub Releases khi mở app và hiển thị badge thông báo ở sidebar + tab **MCP & Cài đặt**.
  - Thêm nút **Kiểm tra cập nhật**, **Cập nhật ngay (1-Click)** (`git pull --ff-only` + đồng bộ npm nếu cần + `npm run build`), và **Khởi động lại App ngay** trong Electron Desktop.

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
