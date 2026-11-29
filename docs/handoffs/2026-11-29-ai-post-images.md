# AI 貼文圖片生成：開發交接

內容提案的「圖片素材需求」下方輸入圖片方向並產生候選圖。後端建立 `IMAGE_GENERATION` AgentRun；Worker 使用 Gemini 圖片模型產生圖片並存入 R2 的暫存素材。前端預覽後按「使用這張」才加入目前草稿；儲存提案後才標記素材已引用。單圖替換前需確認，輪播追加圖片。Reel 不顯示生圖功能。

API：`POST /strategies/{strategy_id}/image-generation-runs`，輸入 `prompt`、`caption`、`image_requirements`，透過現有 `GET /agent/runs/{run_id}` 查狀態。未保存的候選圖沿用素材清理期限，預設 24 小時；關閉或切換提案後目前不提供候選圖恢復介面。

## 設定

Worker 需有 `GOOGLE_API_KEY`、`R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`（GitHub Actions Secrets）及 `R2_BUCKET_NAME`、`R2_PUBLIC_BASE_URL`（GitHub Actions Variables）。`IMAGE_GENERATION_MODEL` 可透過 GitHub Actions Variable 指定，預設 `gemini-3.1-flash-image`，需確認帳號有該模型的權限和額度。前端和 API 提交生圖工作不需要額外的圖片模型憑證；實際生圖與 R2 上傳由 Worker 執行。

既有排程每次僅處理一個工作，候選圖可能需要等待；Vercel 的設定不會自動同步至 Actions。圖片生成會產生模型費用或消耗配額。

## 驗證與待辦

- 前端 production build 通過；圖片處理、Worker、素材及內容生成測試使用模擬外部服務。
- 已在隔離 PostgreSQL schema 驗證 API 建立工作、Worker 執行及寫入 READY 素材紀錄；模型與 R2 使用模擬服務。
- 以虛構資料嘗試真實 Gemini 呼叫時，服務回應 HTTP 429 RESOURCE_EXHAUSTED，錯誤包含免費層請求及輸入額度限制；尚未取得真實圖片，因此 R2 真實上傳、瀏覽器操作、人工審核及 Instagram 發布均尚未完成端到端驗證。
- 啟用前確認模型額度和付費設定，再使用測試資料跑完整流程，確認 R2 公開網址可讀取、送審後可供 Meta 使用。
- 延用現有 Worker 租約機制；若工作因租約逾期被重新執行，可能重複生成圖片並產生費用，需評估後續的去重與可恢復機制。
