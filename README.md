# AI Studio Veo Hub

Ứng dụng Desktop **Electron Studio** quản lý đa tài khoản Google AI, tự động hóa tạo ảnh mẫu **Nano Banana** và **Text/Image-to-Video Google Veo (Google Flow)** qua kiến trúc **Hybrid Chrome Extension (Manifest V3)**, kèm **Storyboard theo dự án & số cảnh**, **Visual Bible đồng bộ nhân vật/đạo cụ/bối cảnh**, **Thư viện Output MP4** và **Antigravity MCP Server (`ai-studio-veo`)**.

---

## Tính năng nổi bật

- **Quản lý Đa Tài Khoản & Xoay Vòng Quota**:
  - Tách biệt Chrome profile sạch cho từng tài khoản tại `~/.aistudio_veo/profiles`, hiển thị gói (AI Pro / AI Ultra / Free) và số credits Flow theo thời gian thực.
  - Chống đốt quota khi gặp lỗi chính sách nội dung, tự động nghỉ cooldown khi chạm rate limit (`429`) và hỗ trợ đóng trình duyệt nhàn rỗi tránh nặng máy.
- **Dự án & Storyboard Đánh Số Cảnh (`S01`, `S02`...)**:
  - Import trực tiếp từ `phase4.md` (JSON scene blocks) hoặc `EP00X-Flow.txt` (`### Scene XX`).
  - Lưới storyboard trực quan hỗ trợ cả `9:16` lẫn `16:9`, chọn độ dày lưới (`Gọn / Vừa / Lớn`), quản lý nhiều Take (`T1`, `T2`, `★ Chốt`) và Lightbox xem nhanh (`←` / `→` / `Esc`).
  - Tự động xuất MP4 theo cấu trúc thư mục dự án (`~/.aistudio_veo/outputs/<Code>_<Name>/S01_<Title>_t1.mp4`).
- **Đồng bộ Hình ảnh (Visual Bible • Thành phần • Nối Khung hình)**:
  - **Visual Bible (`Dàn nhân vật / Đạo cụ / Bối cảnh`)**: tự trích từ kịch bản hoặc tạo ảnh tham chiếu trực tiếp trên Google Flow (`Nano Banana`), hỗ trợ **`baseAssetId`** để các biến thể trạng thái giữ chung 1 khuôn mặt.
  - **Chế độ `Thành phần` (Ingredients)**: tự động đính kèm tối đa 3 ảnh tham chiếu vào từng cảnh khi render.
  - **Nối `Khung hình đầu` (`Start Frame` + DAG Scheduler)**: tự dùng FFmpeg trích frame cuối từ MP4 cảnh trước làm khung hình mở đầu cho cảnh sau và xếp lịch chạy tuần tự theo phụ thuộc.
  - **Prompt Optimizer (`visual_locked` / `clean_t2v` / `raw`)**: sửa lỗi `"feature-film still"`, tiêm `Relative heights:`, giữ marker nhân vật người lớn và rút gọn mô tả thừa khi đã gắn ảnh.
- **Antigravity MCP Server (`ai-studio-veo` — 10 tools)**:
  - Điều khiển toàn bộ quy trình từ AI Agent (kể cả khi cửa sổ Electron đang mở hoặc chạy ngầm).

---

## Yêu cầu hệ thống

- **Windows 10 / 11** (64-bit)
- **Node.js ≥ 20** ([nodejs.org](https://nodejs.org/))
- **Git** ([git-scm.com](https://git-scm.com/))
- **FFmpeg** (khuyến nghị — bắt buộc cho tính năng nối `Start Frame` và ghép video Phase 2; nếu dùng Winget: `winget install Gyan.FFmpeg` hoặc Chocolatey: `choco install ffmpeg`)

---

## Cài đặt lần đầu

### Cách 1: 1-Click trên Windows (Khuyên dùng)
```bash
git clone https://github.com/huynhphamthanhtri/ai-studio-veo-hub.git
cd ai-studio-veo-hub
```
Sau đó bấm đúp vào **`install.bat`** (tự động cài gói npm, tải Chromium cho Playwright và build `dist/`).

### Cách 2: Chạy bằng dòng lệnh
```bash
git clone https://github.com/huynhphamthanhtri/ai-studio-veo-hub.git
cd ai-studio-veo-hub
npm run setup
```

---

## Mở ứng dụng

- Bấm đúp **`start.bat`** hoặc chạy:
  ```bash
  npm run app
  ```
- Đóng cửa sổ sẽ thu gọn app xuống **System Tray** để giữ Hub `:48210` hoạt động phục vụ MCP.

---

## Cập nhật phiên bản mới

Toàn bộ tài khoản đã đăng nhập, profile Chrome, dự án, ảnh Visual Bible và video MP4 của bạn đều lưu riêng trong `~/.aistudio_veo` nên **không bị ảnh hưởng khi cập nhật code**.

1. Nếu app đang chạy, bấm chuột phải biểu tượng dưới **System Tray → Thoát hoàn toàn**.
2. Bấm đúp **`update.bat`** (hoặc chạy `npm run update`).
3. Bấm đúp **`start.bat`** để mở lại phiên bản mới.

---

## Kết nối AI Agent qua MCP (`ai-studio-veo`)

Thêm cấu hình sau vào `mcp_config.json` của Antigravity / MCP client (thay `<PATH_TO_AI_STUDIO_VEO_HUB>` bằng đường dẫn thư mục repo trên máy bạn):

```json
{
  "mcpServers": {
    "ai-studio-veo": {
      "command": "node",
      "args": ["<PATH_TO_AI_STUDIO_VEO_HUB>\\dist\\mcp\\index.js"]
    }
  }
}
```

### Danh sách 10 MCP Tools
- `veo_list_accounts` — Kiểm tra danh sách tài khoản, trạng thái Extension và số credits Google Flow.
- `veo_list_models` — Xem model Veo hiện hành, tỉ lệ khung hình, độ phân giải và độ dài hỗ trợ.
- `veo_generate` — Tạo nhanh 1 video MP4 từ prompt độc lập hoặc theo cảnh dự án.
- `veo_submit_batch` — Đẩy hàng loạt prompt chạy song song trên các tài khoản ACTIVE.
- `veo_job_status` — Theo dõi tiến độ (`progressPercent`, `phaseMessage`) và đường dẫn file `.mp4`.
- `veo_import_project` — Import kịch bản `phase4.md` hoặc `EP00X-Flow.txt` thành dự án đánh số cảnh kèm Visual Bible.
- `veo_project_status` — Xem tiến độ từng cảnh, bản Take đã chốt (`★`) và danh sách Assets.
- `veo_run_project` — Chạy render theo dự án (tự giải quyết thứ tự DAG cho các cảnh nối `Start Frame`).
- `veo_manage_project_assets` — Quản lý Visual Bible (`list`, `auto_extract`, `upsert`, `attach_local_image`, `generate_image` qua Nano Banana, `delete`).
- `veo_update_scene_visuals` — Gán tối đa 3 `reference_ids` (`Thành phần`), `continuity_from_scene` (`Start Frame`), hoặc chế độ tối ưu prompt (`visual_locked` / `clean_t2v` / `raw`).

---

## Tài liệu nâng cao

- Quy chuẩn viết kịch bản & Prompt Patch cho AI Script Agent + hướng dẫn gọi 10 MCP tools: [docs/AGENT_VISUAL_SPEC.md](docs/AGENT_VISUAL_SPEC.md)
- Chiến lược tối ưu & mở rộng hạn mức tài khoản: [docs/QUOTA_STRATEGY.md](docs/QUOTA_STRATEGY.md)

## Giấy phép

Phát hành theo giấy phép [MIT](LICENSE).
