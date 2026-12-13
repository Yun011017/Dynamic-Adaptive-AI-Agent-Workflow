
# Handoff：表單報名成功確認信助手（人工複製發送版）

- **分支名稱**：`feature/form-confirmation-email`
- **資料庫異動**：無（不需執行 Alembic Migration，直接復用現有 `Goal`、`FormResponse`、`ExternalEvent` 與 `registrations.py` 的可用名單判定邏輯）

## 1. 功能摘要

於「活動報名名單」介面新增確認信助手，協助幹部快速整理去重後的有效報名者 Email（供貼入 Gmail 密件副本 Bcc 群發），並透過現有 LLM Agent 依據活動資訊生成繁體中文確認信主旨與內文，由人工微調後一鍵複製發送。

## 2. 變更檔案

- **新增 `backend/app/confirmation_email.py`**
  - `list_confirmation_recipients`：依 `activity_rows` 篩選 `ready=True`（可用名單），自動過濾無效 Email 並去重，回傳名單與逗號分隔的 `bcc_string`。
  - `generate_confirmation_email_draft`：以活動標題、描述與幹部補充的時間／地點／注意事項呼叫 LLM（不傳送任何報名者個資給模型），產出結構化 JSON `{subject, body}`。
- **修改 `backend/app/main.py`**
  - 新增 `GET /goals/{goal_id}/confirmation-recipients`
  - 新增 `POST /goals/{goal_id}/confirmation-email-draft`
- **修改 `frontend/app/registration-management.tsx`**
  - 於「資料檢查」區塊新增「準備報名確認信」按鈕與可收合面板。
  - 提供收件者 Bcc 清單顯示、活動行前資訊輸入框、Agent 一鍵生成草稿、可編輯主旨／內文欄位，以及三個一鍵複製按鈕。

## 3. 目前驗證狀態

- [X] Agent 撰寫確認信（One-shot 生成）可正常產出主旨與內文
- [X] 主旨與內文可手動編輯微調
- [X] 「複製主旨」與「複製內文」功能正常
- [ ] **「一鍵複製所有 Email（Bcc）」尚未實測**（目前測試環境尚無含有效 Email 的可用報名資料）

## 4. 待辦與後續優化

1. **Prompt 微調**：目前 `backend/app/confirmation_email.py` 中的 System Prompt 僅為初版，需依社團實際口吻、信件結構（如報到流程、聯絡方式格式）持續調整。
2. **補測收件者清單與 Bcc 複製**：同步一份含真實／測試 Email 的 Google 表單回覆後，驗證去重、略過空 Email 提示與 Bcc 一鍵複製。
3. **未來擴充方向（選配）**：
   - 支援多輪修改指示（例如「語氣再活潑一點」）。
   - 若未來需要避免重複寄信，可在 `FormResponse` 新增 `confirmation_sent_at` 欄位標記已寄出狀態，或直接串接 Gmail API。
