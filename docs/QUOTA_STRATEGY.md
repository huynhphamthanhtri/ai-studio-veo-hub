# Chiến Lược Tận Dụng Tối Đa Hạn Mức Tài Khoản Veo (Take-Notes Mở Rộng)

Tài liệu này ghi chú các nguồn hạn mức (quota) có thể khai thác trên cùng bộ profile Google đã đăng nhập, phục vụ mở rộng dần từ Phase 1 sang Phase 2+.

---

## 1. Nguồn 1 — Google Flow (`labs.google/fx/tools/flow`) *(Đã triển khai Phase 1)*

- **Đặc điểm hạn mức**: Dùng quỹ AI Credits hàng tháng (tùy gói Free / Google AI Pro ~1.000 credits / AI Ultra ~12.500+ credits).
- **Tối ưu đã cài sẵn trong Phase 1**:
  1. **Ép `Outputs per prompt = 1`**: Extension luôn tự chọn `1` video/lần chạy thay vì mặc định `2`, giảm ngay 50% lượng credit tiêu thụ cho mỗi prompt.
  2. **Ưu tiên `Veo 3 Fast` / `auto`**: Tốn ít credit hơn nhiều so với `Quality`; chỉ dùng `Quality` cho cảnh hero/chủ chốt.
  3. **Chặn đốt quota khi gặp `POLICY_VIOLATION`**: Nếu Flow từ chối prompt do chính sách nội dung, `VeoWorkerPool` dừng job ngay lập tức chứ **không xoay tua** sang tài khoản khác.
  4. **Theo dõi `creditsRemaining` tự động**: Hook `MAIN` world đọc số credit từ response API và ưu tiên chọn tài khoản còn nhiều credit trước.

---

## 2. Nguồn 2 — Gemini Web (`gemini.google.com`) *(Take-note ưu tiên cao nhất cho Phase 2)*

- **Điểm mấu chốt để nhân hạn mức**: Tài khoản Google AI Pro / Ultra có **hạn mức tạo video Veo theo ngày trực tiếp trong Gemini Web** (~3–5 clip/ngày), **tách biệt hoàn toàn** với quỹ AI Credits hàng tháng trên Google Flow!
- **Kiến trúc đã chuẩn bị sẵn**:
  - `AccountStore.quotas` đã có khóa riêng cho `'gemini-web'`.
  - `VeoProvider` adapter interface chỉ cần thêm `src/core/providers/geminiWebProvider.ts` và thêm nhánh DOM handler trong `extension/content.js`.
- **Chiến lược Waterfall Routing (Phase 2)**:
  1. Khi nhận lệnh tạo clip (đặc biệt clip nháp hoặc không cần kiểm soát nâng cao của Flow), ưu tiên chạy trên `gemini-web` để dùng hết lượt miễn phí theo ngày trước.
  2. Khi `gemini-web` báo hết lượt ngày (`QUOTA_EXHAUSTED` với `exhaustedUntil` = cuối ngày), tự động rơi xuống `google-flow` trên cùng tài khoản hoặc xoay sang tài khoản khác còn lượt `gemini-web`!
  3. Công thức tổng sản lượng với `N` tài khoản: `N × (Lượt Gemini Web mỗi ngày × 30) + N × (Flow Credits hàng tháng)`.

---

## 3. Nguồn 3 — Whisk Animate (`labs.google/fx/tools/whisk`) *(Phase 2/3 — Image-to-Video)*

- Khi triển khai Image-to-Video (tạo ảnh nhất quán nhân vật rồi chuyển động hóa thành clip Veo), cắm thêm `WhiskProvider` (`provider: 'whisk'`) vào `VeoWorkerPool` để chia tải và dùng chế độ Animate trên Whisk.

---

## 4. Nguồn 4 — Google AI Studio / Cloud Trial Credits *(Phase 3)*

- Các tài khoản có gói Google Cloud Free Trial hoặc AI Studio billing tier có thể cắm thêm `AiStudioProvider` (`provider: 'ai-studio'`) như một tầng dự phòng cuối cùng khi cả Gemini Web lẫn Flow credits đều cạn.

---

## 5. Lưu ý kỹ thuật khi xoay vòng nhiều Profile trên Windows

- **App-Bound Encryption của Windows**: Profile copy từ `~/.aistudio_tts` hoặc `~/.donglao_cutcap` sang Chromium (`chromium-1228`) có thể cần bấm **🔑 Đăng Nhập** lại 1 lần để Chromium mã hóa lại cookie theo binary mới. Sau lần đăng nhập đầu tiên đó, phiên được giữ ổn định lâu dài.
- **Không gắn Playwright CDP khi tạo video**: Hệ thống dùng `child_process.spawn` nạp `--load-extension` trực tiếp để reCAPTCHA Enterprise của Google Flow giữ điểm tin cậy tự nhiên cao nhất.
