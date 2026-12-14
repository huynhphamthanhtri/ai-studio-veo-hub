# Quy chuẩn Kịch bản Đồng bộ Hình ảnh cho Scriptwriting Agent (`phase4.md`)

> Gửi bản quy chuẩn này vào system prompt hoặc bước xuất `phase4.md` để **AI Studio Veo Hub** tự động khóa đồng bộ **Nhân vật • Đạo cụ • Bối cảnh** đạt độ nhất quán ~85–95% trên Google Flow.

---

## 1. Header tên tập & Block `visual_bible` ở đầu `phase4.md`

Ngay dưới dòng tiêu đề `# EP00X · <Tên Tập>`, thêm **1 block ```` ```json ```` đầu tiên** có `"type": "visual_bible"`:

```markdown
# EP004 · <Tên Tập Phim>

```json
{
  "type": "visual_bible",
  "assets": [
    {
      "id": "F1",
      "kind": "character",
      "name": "Fiona",
      "short_anchor": "29yo fig woman, dusky violet skin, dark plum curly bob, green fig leaf over left ear, sage blouse",
      "prompt": "3D animated feature-film character design sheet, neutral studio grey-teal background, 3/4 upper-body portrait facing camera, soft studio rim light, no text. <Full descriptor + anatomy>"
    },
    {
      "id": "P1",
      "kind": "character",
      "name": "Penny (Full Arils)",
      "short_anchor": "62yo pomegranate woman, garnet rind skin, silver bun with dried calyx, ivory midi dress, bright ruby arils on temples",
      "prompt": "3D animated feature-film character design sheet, neutral studio grey-teal background, 3/4 upper-body portrait facing camera, no text. <Full descriptor + anatomy>"
    },
    {
      "id": "P3",
      "kind": "character",
      "name": "Penny (Dark Temples)",
      "base_asset_id": "P1",
      "short_anchor": "62yo pomegranate woman, garnet rind skin, silver bun with calyx, ivory dress, dark temples with no visible arils",
      "prompt": "Keep the EXACT same face, silver bun, calyx, and ivory dress from the attached P1 image. Change ONLY the temples: dark garnet skin with NO glowing arils on neutral grey-teal studio background."
    },
    {
      "id": "PROP_JAR",
      "kind": "prop",
      "name": "Lọ hạt ruby",
      "short_anchor": "palm-sized clear glass jar, fluted brass lid, navy neck ribbon, luminous ruby arils",
      "prompt": "3D animated feature-film prop design sheet, isolated glass jar with fluted brass lid and navy ribbon filled with glowing ruby arils, dark slate neutral background, no hands, no text."
    },
    {
      "id": "LOC_OFFICE",
      "kind": "location",
      "name": "Văn phòng nhà kính",
      "short_anchor": "greenhouse office, oak desk, glass conservatory walls, hanging potted ferns",
      "prompt": "3D animated feature-film background art, empty greenhouse office with oak desk and glass conservatory walls, NO characters, NO people, teal shadows and warm highlights, no text."
    }
  ]
}
```
```

**Lưu ý khi thiết kế `base_asset_id`:**
- Mọi biến thể ngoại hình của cùng một nhân vật (`P2`, `P3`, `P4` hoặc thay trang phục) **bắt buộc** điền `"base_asset_id": "P1"` để Hub lấy ảnh `P1` làm gốc khi sinh ảnh mẫu bằng Nano Banana, giúp giữ **cùng 1 khuôn mặt 100%**.

---

## 2. Gán `reference_ids` & `continuity_from_scene` trong từng Scene JSON

Google Flow hỗ trợ gắn tối đa **3 ảnh `Thành phần` (Ingredients)** cho mỗi cảnh:
- **Cảnh 1–2 nhân vật**: gắn `[Nhân_vật(s), Đạo_cụ hoặc Bối_cảnh]` (vd: `["F1", "P3", "LOC_DOORWAY"]`, `["G1", "PROP_JAR", "LOC_OFFICE"]`).
- **Cảnh 3 nhân vật**: ưu tiên gắn đủ 3 nhân vật `["F1", "P3", "G1"]`.
- **Cảnh nối liền ngay sau cảnh trước** (cùng phòng, cùng ánh sáng, cùng tư thế — ví dụ `S19 → S20 → S21`): thêm `"continuity_from_scene": 19`. Khi đó Hub tự trích frame cuối của Scene 19 nạp vào **Khung hình đầu (`Start Frame`)** của Scene 20.

---

## 3. Quy chuẩn `prompt` Video sạch (Tránh cứng chuyển động & Loãng sự chú ý)

1. **Không dùng từ `"still"` trong `style` của prompt video:**
   - ❌ `"3D animated feature-film still, ..."` *(dễ làm nhân vật đứng đơ)*
   - ✅ `"3D animated feature-film cinematography, high-end stylized CGI, shallow depth of field"`
2. **Đưa tỉ lệ chiều cao (`scale`) vào các cảnh ≥ 2 nhân vật:**
   - VD: `Relative heights: Penny 0.96x Fiona; Gavin 1.08x Fiona including stem.`
3. **Không lặp lại câu giống nhau giữa `Blocking`, `End state`, `Action` và `timeline`:**
   - Diễn biến hành động chỉ viết 1 lần rõ ràng trong các nhịp `[00:00-...]`.
4. **Khi cảnh đã có `reference_ids`:** ưu tiên dùng `short_anchor` (~12–18 từ) thay vì lặp lại 800–1.000 ký tự mô tả từ đầu đến giày ở mỗi cảnh để model tập trung toàn lực vào diễn xuất, biểu cảm và chuyển động.
5. **Tránh cảnh báo chính sách nhầm khi gắn ảnh 3D Stylized (`Thành phần` / `Khung hình`):**
   - Luôn giữ rõ cụm xác nhận người lớn (`"Adult stylized woman/man"` hoặc `"All depicted characters are adults."`) vì nhân vật 3D mắt to dễ bị bộ lọc an toàn gắn nhầm.
   - Tránh các từ va chạm/ôm sát dễ hiểu nhầm khi đính kèm 2 chân dung cận cảnh (`"rigid in embrace"`, `"hugs"`, `"presses body"`); thay bằng cử chỉ tự nhiên (`"holds her hands gently"`, `"stands beside"`).

---

## 4. Prompt Patch Copy-Paste cho Agent viết kịch bản (`Phase 2 / Phase 4`)

Copy nguyên khối dưới đây dán vào System Prompt hoặc chỉ thị cuối của **Scriptwriting Agent** khi xuất `phase4.md`:

````markdown
### OUTPUT PATCH FOR AI STUDIO VEO HUB (VISUAL LOCKING)

When generating `phase4.md`:
1. Top of file MUST include `# EP00X · <Episode Title>` followed immediately by ONE ````json ```` block with `"type": "visual_bible"` containing all recurring `character` states (e.g. `F1`, `G1`, `P1..P4`), hero `prop` (`PROP_*`), and `location` (`LOC_*`).
   - For character variants (costume/state changes like `P2`, `P3`, `P4`), set `"base_asset_id": "<PARENT_ID>"` (e.g. `"P1"`) so the hub passes the base portrait when generating variations.
   - Each character/prop `prompt` MUST specify a neutral grey-teal studio background, 3/4 portrait, no text, and explicit `"Adult stylized woman/man"` when applicable.
   - Each `location` `prompt` MUST say `"Empty architectural location reference... STRICTLY NO characters, NO people, no text."`
   - Include a concise 10–18 word `"short_anchor"` on every asset.
2. Inside every Scene JSON object (`### Scene XX — <Title> (Xs)`):
   - Set `"mode": "ingredients"` and populate `"reference_ids"` with up to 3 Asset IDs (never `[]`).
   - For seamless continuous cuts in the exact same lighting/pose/room as the previous shot, set `"continuity_from_scene": <prev_scene_number>` (e.g., `5` for Scene `06`).
   - Keep `"style"` strictly cinematic motion (`"3D animated feature-film cinematography, ..."`). NEVER include `"feature-film still"` or `"animated still"`.
   - Always include `"characters"` array with `id`, `name`, `scale`, `expression`, and `anatomy` (`"Adult stylized ..."`).
   - In multi-character shots, include `Relative heights: ...` once in `prompt`.
   - When `reference_ids` is non-empty, use concise character anchors inside `prompt` and avoid duplicating identical sentences across `Blocking`, `End state`, `Action`, and `timeline`.
   - Avoid ambiguous close-contact phrasing (`"rigid in embrace"`, `"hugs"`) alongside close-up stylized 3D portraits; prefer `"clasps hands"`, `"steps beside"`, `"leans close over the desk"`.
````

### Ví dụ 1 Scene JSON chuẩn đầy đủ

````json
{
  "scene": "06",
  "title": "Both Keys",
  "duration": "4s",
  "aspect_ratio": "9:16",
  "model": "omni-1.2-flash",
  "mode": "ingredients",
  "reference_ids": ["P1", "F1", "LOC_GREENHOUSE_OFFICE"],
  "continuity_from_scene": 5,
  "environment": "Miami, greenhouse office at sunset",
  "style": "3D animated feature-film cinematography, high-end stylized CGI with photoreal materials, cinematic lighting, shallow depth of field",
  "characters": [
    {
      "id": "P1",
      "name": "Penny",
      "descriptor": "62-year-old stylized pomegranate woman, garnet rind skin, silver low bun with dried calyx, ivory linen midi dress, ruby arils on temples",
      "anatomy": "Adult stylized woman. Preserve botanical details.",
      "scale": "0.96 relative to Fiona",
      "expression": "gentle resolve"
    },
    {
      "id": "F1",
      "name": "Fiona",
      "descriptor": "29-year-old stylized fig woman, dusky violet skin, dark plum curly bob, green fig leaf over left ear, sage blouse",
      "anatomy": "Adult stylized woman. Preserve botanical details.",
      "scale": "1.00 baseline",
      "expression": "steady"
    }
  ],
  "timeline": [
    { "time": "0s-2.0s", "beat": "Penny places a second brass greenhouse key beside the first on the oak desk." },
    { "time": "2.0s-4s", "beat": "Fiona picks up the warm key while their eyes meet across the desk." }
  ],
  "dialogue": [
    { "speaker": "Penny", "line": "You keep this one too.", "time": "0.6s-2.4s" }
  ],
  "prompt": "Vertical 9:16, medium two-shot, 50mm, eye level, shallow focus, slow push in.\nCharacters: Penny (62yo pomegranate woman, garnet rind skin, silver bun with calyx, ivory dress, ruby arils on temples, gentle resolve); Fiona (29yo fig woman, dusky violet skin, dark plum bob, green fig leaf over left ear, sage blouse, steady). All depicted characters are adults. Relative heights: Fiona (1.00 baseline); Penny (0.96 relative to Fiona).\nMiami, greenhouse office at sunset. 3D animated feature-film cinematography, high-end stylized CGI, warm amber desk glow.\n[00:00-00:02.0] Penny places a second brass greenhouse key beside the first on the oak desk.\n[00:02.0-00:04] Fiona picks up the warm key while their eyes meet across the desk.\n[00:00.6-00:02.4] Penny saying gently: You keep this one too.\nNo subtitles. No on-screen text. No watermarks."
}
````

**Checklist tự kiểm trước khi xuất `phase4.md`:**
- [ ] Có block `visual_bible` hợp lệ ngay đầu file?
- [ ] Mọi biến thể cùng nhân vật đã điền `base_asset_id`?
- [ ] 100% scene có `reference_ids` (≤ 3 ID tồn tại trong `visual_bible`)?
- [ ] Các scene nối tiếp cùng bối cảnh/ánh sáng đã điền `continuity_from_scene`?
- [ ] Không còn `"feature-film still"` trong `style` hoặc `prompt`?

---

## 5. Quy trình vận hành tự động qua Antigravity MCP (`10 tools`)

Khi AI Agent nhận file `phase4.md` từ người dùng và muốn **tự chạy trọn gói trên AI Studio Veo Hub**, gọi theo đúng thứ tự 6 bước sau:

1. **Kiểm tra tài khoản & credit sẵn sàng:**
   - Gọi `veo_list_accounts` để xác nhận có ít nhất 1 tài khoản `ACTIVE` còn credit Flow.
2. **Import kịch bản thành Project đánh số cảnh:**
   - Gọi `veo_import_project({ file_path: "<đường dẫn phase4.md>", auto_run: false })` → nhận `project_id` và danh sách `assets` vừa trích xuất.
   - *(Nếu file là bản cũ chưa có `assets`, gọi thêm `veo_manage_project_assets({ project_id, action: "auto_extract", script_file_path })`.)*
3. **Sinh ảnh mẫu Visual Bible bằng Nano Banana (đúng thứ tự cha → con):**
   - Gọi `veo_manage_project_assets({ project_id, action: "list" })`.
   - **Đợt 1 (Asset gốc không có `baseAssetId`)**: chạy tuần tự `veo_manage_project_assets({ project_id, action: "generate_image", asset_id })` cho từng `character` gốc (`F1`, `P3`/`P1`, `G1`), `prop` (`PROP_JAR`) và `location` (`LOC_*`).
   - **Đợt 2 (Biến thể có `baseAssetId`)**: sau khi ảnh cha đã có trên ổ đĩa, mới gọi `generate_image` cho các asset con (`P2`, `P4`...) để Hub tự đính kèm ảnh cha giữ nguyên 100% khuôn mặt.
4. **Kiểm tra / tinh chỉnh ràng buộc hình ảnh từng cảnh (nếu cần):**
   - Gọi `veo_update_scene_visuals({ project_id, project_visual_mode: "visual_locked" })` hoặc chỉnh riêng cảnh (`scene_number`, `reference_ids`, `continuity_from_scene`).
5. **Render thử nhanh 360p hoặc chạy toàn bộ dự án (DAG):**
   - Nên test 1–2 cảnh đại diện ở `360p` trước bằng `veo_run_project({ project_id, scene_numbers: [1, 6], override_resolution: "360p", visual_mode_override: "visual_locked", wait: false })`, hoặc chạy toàn bộ cảnh chưa xong với `only_incomplete: true` (Hub tự đợi cảnh cha xong để trích frame cuối làm `Start Frame` cho cảnh có `continuity_from_scene`).
6. **Theo dõi tiến độ & nhận file MP4 hoàn chỉnh:**
   - Định kỳ gọi `veo_project_status({ project_id })` hoặc `veo_job_status({ batch_id })` cho tới khi tất cả cảnh đạt `COMPLETED` và lấy đường dẫn `.mp4` từ kết quả trả về.
