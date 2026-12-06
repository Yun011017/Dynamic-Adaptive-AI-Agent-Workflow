# 自動建立 Google 報名表單

## LLM 表單說明與問題

建立時由後端 LLM 依活動 Goal 和目前 Strategy 產生繁體中文說明與 1 至 6 道額外報名問題，保留「姓名」「是否為社員」兩道必填題。至少產生一題與活動相關的學習期待或經驗問題；模型重複產生的姓名／社員題會由系統預設題取代。若額外題目為空，會補充提示再呼叫模型一次；兩次皆無額外題則明確回報失敗，不會以只有兩道固定題當成成功。支援簡答、段落、單選與複選。題目、選項、長度、重複欄名及必要題目會先經過驗證，再送往 Google；失敗不會改用假生成內容。

後端預設使用 `FORM_LLM_PROVIDER=gemini`、`FORM_LLM_MODEL=gemini-3.5-flash-lite`，需已有 `GOOGLE_API_KEY`。也可將 provider 設為 `openai` 或 `claude` 並搭配該 provider 的模型與後端金鑰。金鑰不放在 Apps Script 或前端。

更新 `Code.gs` 並部署新版本，再重啟／部署後端與前端。介面點「用 LLM 產生並建立表單」即可，建立後可展開「查看表單說明與題目」。LLM 只接收活動與策略設定，不讀取已保存的個人報名回覆。

首次建立的題目會保存於 Apps Script 來源紀錄；相同請求重試沿用原題目，不會因另一次 LLM 生成結果而更改半完成的表單。新增問題的答案會隨既有欄位同步保存到 `external_events.raw_payload.answers`；未對應到結構化欄位的題目不會自動新增資料表欄位。既有表單不會自動被改題。

此腳本由 FastAPI 呼叫，建立含兩道必填題的 Google Form：「姓名」（簡答）與「是否為社員」（單選：是／否），並以 `setDestination` 將回覆連到管理員固定設定的 Google 試算表。每張表單使用獨立回覆分頁，既有試算表資料不會被覆寫。表單不需設定人工／AI 分類；新表單直接依來源綁定執行紀錄，回覆不會被標為人工或 AI。

## 一次性 Google 設定

1. 使用能編輯目標試算表的 Google 帳號，在 [Apps Script](https://script.google.com/) 建立專案，貼上同目錄 `Code.gs`。
2. 在「專案設定 → 指令碼屬性」新增：
   - `FACTORY_SECRET`：至少 32 字元的隨機金鑰。公開部署仍須保留此驗證，避免任何人利用部署者身分建立表單。
   - `SPREADSHEET_ID`：固定接收回覆的試算表 ID。從 `https://docs.google.com/spreadsheets/d/這段是ID/edit` 取出 ID，不要填 Apps Script 的 `/exec` 網址。試算表不必公開，部署帳號有編輯權限即可。

   試算表由 Apps Script 固定指定；Webapp 不提供試算表設定，API 也拒絕傳入 `spreadsheet_id`。
3. 「部署 → 新增部署作業 → 網頁應用程式」：執行身分選「我」，存取權選「所有人」。完成 Google Forms／Sheets 授權，複製 `/exec` 部署網址。若組織政策禁止此部署方式，須請管理者調整或另建 OAuth 整合。
4. 設定 `backend/.env`（不要放在前端或提交 Git）：

   ```dotenv
   GOOGLE_FORMS_FACTORY_URL=https://script.google.com/macros/s/你的部署ID/exec
   GOOGLE_FORMS_FACTORY_SECRET=與FACTORY_SECRET相同的金鑰
   ```

5. 在 backend 目錄執行 `..\.venv\Scripts\python.exe -m scripts.manage migrate`，套用 `0016`，再重啟後端。
6. 在「報名表單建立與綁定 → 自動建立表單」輸入表單名稱。固定試算表必須讓部署腳本的帳號具有編輯權限。建立完成可開啟填寫連結、編輯表單或試算表，並選擇 Execution 儲存綁定。

腳本變更後須將網頁應用程式部署更新至新版本。新表單會發布以接受回覆；Google Workspace 的組織政策仍可能限制外部填寫者，請用預期填表者帳號驗證填寫連結。

## 同步、安全與重試

## 建立失敗時檢查

在 Apps Script 編輯器上方函式選單選 `checkSetup`，點「執行」並完成授權。此函式不建立表單，也不印出金鑰或試算表內容；執行記錄會顯示 `secretConfigured`、`spreadsheetIdValid`、`spreadsheetAccessible`，三項應全為 true。此檢查無法比對後端金鑰，也無法驗證試算表寫入權限；試算表仍需授予部署帳號編輯權限。

更新並部署新版腳本、重新啟動／部署後端後，Webapp 會顯示建立卡住的步驟，例如金鑰不符、缺少試算表 ID、開啟試算表失敗、建立表單失敗、連結試算表失敗或發布失敗。不要在函式選單直接執行 `doPost`，它需要 HTTP 請求參數。

若舊版回報 `FORM_CONFIGURE_FAILED`，不能直接判定為授權問題：此步驟原本也包含電子郵件、回覆限制與摘要設定。新版移除三項與 Google 新表單預設相同的設定呼叫，並區分讀取題目、姓名題、社員題、讀取試算表設定各步驟。重試時會補齊未設定完成的題目，不會因題目已建立就跳過設定。

若舊版回報 `FORM_DESTINATION_READ_FAILED`，新表單尚未連結回覆試算表時，`getDestinationId()` 可能拋出例外。新版將此狀態視為首次連結，接續執行 `setDestination`；已連結成功的相同試算表則不會重新設定。更新 `Code.gs` 並部署新版本後，使用同一請求重試即可。

新表單只需輸入名稱，不傳送或設定 `copy_source`。回覆以不含「文案來源」的二維陣列匯入，`form_responses.copy_source` 保留 NULL；綁定時直接選擇表單與執行紀錄。Migration `0016` 新增內部 `general` 綁定類型，不將報名預設為人工或 AI。既有已分類表單仍沿用原設定及資料，避免改變歷史歸因。

更新此版時請重新部署 `Code.gs`，並執行 `..\.venv\Scripts\python.exe -m scripts.manage migrate` 後重啟後端。

建立請求在後端驗證活動所屬工作區。建立用共用金鑰只在後端與 Apps Script；每個來源另有讀取 token，存於資料庫的同步網址，API 不回傳此網址。請勿分享含 token 的網址。回覆的姓名會和既有同步流程一樣保存於資料庫，不會出現在來源清單。

Apps Script 用 Script Lock 和 source ID 保存建立結果。同一請求重試會沿用表單，若 Google 已建立但資料庫保存失敗，請在同一畫面使用相同內容重試。完成或更改輸入後才會產生新的請求 ID；重新整理頁面會開始新請求。Google 表單與資料庫無法跨系統原子提交，極少數在建立後、保存 Script Property 前中斷的情況仍可能留下孤立表單，可由 Google Drive 清理。

同步讀取該表單在指定試算表中的回覆分頁，時間轉 ISO UTC，將「是否為社員」映射到既有 importer 預設欄位「是否是社員」。若有自訂 `GOOGLE_FORMS_*_COLUMN`，請一併修改腳本輸出欄名。不要刪除或改名必填題與試算表欄名。介面已移除「連結既有表單」入口；既有來源與歷史資料仍保留。

Google 官方參考：[Forms Service](https://developers.google.com/apps-script/reference/forms)、[Form.setDestination](https://developers.google.com/apps-script/reference/forms/form#setDestination(DestinationType,String))、[Web Apps 部署](https://developers.google.com/apps-script/guides/web)。

修改 SPREADSHEET_ID 只影響新建立的表單；既有來源及相同請求的重試仍使用原試算表，以免歷史報名移位。
