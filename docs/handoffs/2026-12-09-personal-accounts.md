# 個人帳號與服務設定（開發中）

## 狀態

已實作個人帳號與加密設定，後端功能預設關閉。原本的 Development API key 連線方式仍保留；個人帳號使用獨立的 workspace、帳號密碼與可撤銷的登入工作階段。前端會顯示登入／註冊入口。

2026-12-10 已在本機 8000 通過實際 API 與資料庫驗收：8 字元密碼註冊、登入、登出、key 密文儲存、API 不回傳原值、重新登入後保留設定及移除設定。帳號隔離、過期工作階段與密碼錯誤鎖定測試已通過。瀏覽器控制工具逾時，完整畫面操作驗收仍待完成；前端正式建置已成功。

## 設定方式

- 先在隔離的測試資料庫驗證 migration `0018` 與整合測試，不要直接對正式資料庫進行實驗。
- 後端和 worker 應使用相同、獨立產生的 Fernet 金鑰 `ACCOUNT_SETTINGS_ENCRYPTION_KEY`；不可放在前端或提交版本控制。可在可信任環境執行 `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"` 產生。
- 金鑰必須妥善備份；任意更換會使既有密文無法解開。需要輪替時，須先實作並驗證重新加密程序。
- 後端 `PERSONAL_ACCOUNTS_ENABLED=true`、worker 的同名 GitHub Repository Variable 設為 `true`；worker 的 `ACCOUNT_SETTINGS_ENCRYPTION_KEY` 設於 GitHub Secrets，必須與後端相同。前端入口不需要額外開關。
- 使用者可設定自己的模型供應商、模型名稱、AI key、Meta 帳號與憑證，以及 Google 表單建立服務。key 由後端加密保存，介面不顯示已存值。工作程序缺少個人設定時應失敗，不能使用共用憑證。
- 實際發送給 Instagram 的素材網址仍須可供 Meta 公開讀取；獨立工作區不代表公開素材網址具有私密存取控制。

## 本機驗收步驟

1. 準備獨立的測試資料庫，設定後端的 `DATABASE_URL` 與 `MIGRATION_DATABASE_URL`，在確認兩者都指向測試資料庫後，從 `backend` 執行 `python -m scripts.manage migrate`。
2. 在後端 `.env` 設定 `PERSONAL_ACCOUNTS_ENABLED=true` 和自行產生的 `ACCOUNT_SETTINGS_ENCRYPTION_KEY`，重新啟動後端。不要將實際金鑰貼到對話或提交到 Git。
3. 啟動前端，連線設定指向本機 `http://127.0.0.1:8000`；從「登入／註冊」建立測試帳號，進入「個人 API 設定」。
4. 使用測試用 key 儲存後重新登入，確認畫面只顯示「已設定」，不回傳原值。建立第二個測試帳號，確認工作與設定彼此分開。原有共用連線仍可由連線設定使用。
5. 若要驗證背景工作，測試 worker 也必須啟用個人帳號並使用與後端相同的加密金鑰；不要用測試憑證對正式 Instagram 發文。

## 驗收重點

1. 註冊兩個帳號並確認獨立 workspace；登入、登出、失效憑證、錯誤密碼與鎖定均有預期結果。
2. 設定個人 key，確認資料庫只存密文、API 不回傳明文，且不同帳號不能讀取、修改或使用其他帳號設定。
3. 各帳號建立工作與提案，確認無法讀取、編輯、審核或發布另一個帳號的資料。
4. 以假服務確認策略、貼文、圖片、表單和發布使用對應帳號的設定；缺少個人 key 或 worker 開關不一致時不可回退共用憑證。
5. 確認原本 Development API key 的共用工作區及既有發布與表單流程仍正常。
6. 前端檢查註冊、登入、儲存設定、登出及重登入；確認切換帳號不殘留上一個工作區畫面。

## 發文失敗排查（2026-12-13）

- 前端不會直接發文：核准並排程後，由 worker（`python -m app.agent_worker`）的排程發布處理；AI 產生貼文草稿也由 worker 執行。只啟動後端而沒有 worker 時，提案會停在排程或「等待 worker」。
- GitHub Actions 的排程 worker 只會執行預設分支（main）的程式碼。本分支合併前，Actions worker 不認得個人帳號；要在合併前測試，請在本機用與後端相同的 `.env`（含 `PERSONAL_ACCOUNTS_ENABLED=true` 與同一把 `ACCOUNT_SETTINGS_ENCRYPTION_KEY`）啟動 worker。
- 個人帳號發文需要在「個人 API 設定」存入 `Instagram 專業帳號 ID` 與 `Meta access token`；AI 草稿需要所選供應商的 API key（個人帳號沒有 `local` 模型可選）。
- worker 的開關或加密金鑰與後端不一致時，發布紀錄與工作詳情會顯示對應原因（`PERSONAL_WORKER_DISABLED`、`PERSONAL_SETTINGS_KEY_MISSING`、`PERSONAL_SETTINGS_UNREADABLE`）。
- `tests/test_platform.py` 的 `PersonalAccountPublishFlowTests` 以 PostgreSQL 驗證兩種模式從註冊、登入、存 key、建提案、審核到發文（API 與 worker）的完整流程，Meta API 以假回應取代。
