
# Instagram Insights 自動觀測與 KPI 評估串接交接

- **日期**：2026-11-29
- **負責範圍**：Meta Graph API Insights 指標驗證、資料庫欄位擴充（Migration `0015`）、`InstagramInsightsService` 實作與評估流程串接

---

## 一、 第一週驗證成果（真實 API 權限與指標確認）

1. **獨立驗證腳本（`backend/scripts/test_ig_insights.py`）**：
   - 使用 NTUMaker 專業帳號與更新後之 `META_ACCESS_TOKEN`，實測 `GET /{ig-media-id}` 與 `GET /{ig-media-id}/insights` 均回傳 `HTTP 200`。
   - 確認支援之核心指標：
     - 貼文本身欄位：`like_count`、`comments_count`、`media_type`、`timestamp`。
     - `IMAGE` / `CAROUSEL_ALBUM` Insights 指標：`reach`、`saved`、`shares`、`total_interactions`。
     - `VIDEO`（Reels）Insights 指標：`reach`、`views`、`saved`、`shares`、`total_interactions`（新版 Graph API 已以 `views` 取代舊版 `plays`）。

---

## 二、 第二週已實作架構與變更清單

### 1. 資料庫 Migration `0015`（`backend/migrations/versions/0015_action_published_at_and_insights_status.py`）

- 於 `execution_actions` 資料表新增：
  - `published_at`（`DateTime(timezone=True)`）：貼文正式發布成功並回寫 `external_id` 時記錄 UTC 時間，作為後續計算 24 小時與 48 小時觀測窗口之基準點。
  - `insights_last_error`（`Text`）：記錄最近一次抓取 Insights 失敗的錯誤原因。

### 2. 發布服務與模型更新（`backend/app/models.py`、`backend/app/services/publisher_service.py`）

- `ExecutionAction` 模型補齊 `published_at` 與 `insights_last_error` 欄位映射。
- `InstagramPublisherService.publish_action` 在 `media_publish` 成功回傳 `external_id` 時，同步寫入 `action.published_at = datetime.now(timezone.utc)`。

### 3. Insights 抓取與觀測寫入服務（`backend/app/services/insights_service.py`）

- **`fetch_media_insights(media_id)`**：依貼文 `media_type` 動態組合查詢指標，取回 `reach`、`views`、`likes`、`comments`、`saved`、`shares`、`total_interactions` 與 `fetched_at`。
- **`collect_and_record_for_action(db, action, window, trigger_evaluation)`**：
  - 僅允許 `status == "SUCCEEDED"` 且具備 `external_id` 的貼文進行觀測。
  - **嚴格區分「抓取失敗／尚無資料」與「真實數值為 0」**：若 API 回傳錯誤或 Meta 尚未產出 `reach`，直接寫入 `action.insights_last_error` 並拋出例外，絕不寫入 `0` 污染觀測紀錄。
  - 抓取成功後建立 `Observation`（`source="instagram_insights"`，`metrics` 內含 `window` 標記如 `24h` / `48h` / `manual` 與實際抓取時間 `fetched_at`），並清除 `insights_last_error`。
  - 寫入完成後預設自動呼叫 `evaluate_execution(db, execution)` 重新計算 KPI 達成率與下一輪策略建議。

---

## 三、 下一步接續項目（Worker 排程與前後端串接）

1. **背景 Worker 定時觀測（`backend/app/agent_worker.py`）**：
   - 於 Worker 輪詢迴圈中掃描 `status == "SUCCEEDED"` 且 `published_at IS NOT NULL` 的 `ExecutionAction`：
     - 當 `now >= published_at + 24h` 且 `observations` 尚無 `window == "24h"` 紀錄時，呼叫 `collect_and_record_for_action(..., window="24h")`。
     - 當 `now >= published_at + 48h` 且 `observations` 尚無 `window == "48h"` 紀錄時，呼叫 `collect_and_record_for_action(..., window="48h")`。
2. **後端 API 與前端 Dashboard（`backend/app/main.py`、`frontend/app/dashboard.tsx`）**：
   - 新增手動觸發／重試端點 `POST /execution-actions/{action_id}/fetch-insights`（以 `window="manual"` 執行補抓）。
   - 前端 Execution 成效區塊顯示 `24h` 與 `48h` 觀測快照、實際抓取時間；若尚未抓取或失敗則顯示「尚無資料」與 `insights_last_error`，並提供「立即抓取數據」重試按鈕。
