const sections = [
  { id: "connection", title: "開始之前：連線設定", items: ["進入工作區後，開啟「API 連線設定」，填入管理員提供的後端網址與 Development API key，再儲存設定。", "畫面顯示「後端已連線」後，即可開始操作。若無法連線，先確認網址、API key 和後端服務狀態；請勿將 key 分享在公開場合。"] },
  { id: "strategy", title: "1. 建立活動與策略", items: ["在「新增工作」填寫活動目標，並視需要補充活動背景、報名入口與 KPI 目標。描述越具體，Agent 越容易理解活動。", "送出工作後，從「策略工作紀錄」查看處理狀態。完成後可查看目標受眾、內容方向、建議依據及預期指標。", "若需要調整策略，可以重新產生 Strategy；結果會依當時可用資料產生。"] },
  { id: "content", title: "2. 建立 Instagram 內容提案", items: ["選擇已完成的 Strategy，進入「Instagram 內容提案」。選擇貼文形式，使用 Agent 產生提案，或手動編輯提案內容。", "檢查標題、文案、hashtags 與預覽。依貼文形式加入公開的 HTTPS 圖片或影片素材，並設定未來的發布時間。", "表單或素材是否已具備送審條件，請以畫面提示為準；內容不會因建立提案就自動發布。"] },
  { id: "copilot", title: "3. 與 Agent 編修貼文", items: ["選擇一筆內容提案，在「與 Agent 編修貼文」描述想修改的地方，例如讓開頭更吸引新手，或調整語氣。", "閱讀 Agent 的回覆與修改差異，接受建議後，內容會帶回上方編輯區與預覽；不接受時可以繼續提出其他想法。", "確認內容後按「建立新版本」才會保存，之後仍須依審核流程處理。"] },
  { id: "approval", title: "4. 審核、排程與發布", items: ["確認素材與未來發布時間後，按「送交人工審核」。審核者可在待審核佇列核准、退回修改或拒絕。", "核准的內容會加入排程，由後端工作程序在到期後處理。若內容或素材變更，請依畫面提示建立新版本並重新送審。", "在「已加入排程」查看預計時間，在「發布紀錄」查看成功、發布中或失敗的狀態。失敗時先閱讀原因，確認設定或素材後建立新版本重試。"] },
  { id: "questions", title: "常見問題", items: ["看不到表單回覆：確認表單來源已連接並同步，且屬於目前活動；畫面上的摘要只代表已同步並符合範圍的資料。", "Agent 暫時無法回覆：確認後端和所用模型服務可連線，再稍後重試；若持續失敗，請管理員查看後端記錄。", "發布失敗：檢查 Meta 帳號權限、有效憑證及公開素材網址。舊紀錄可能沒有保存詳細失敗原因。"] },
  { id: "technology", title: "使用的技術", items: ["前端：使用 Next.js、React、TypeScript 與 Tailwind CSS，提供工作區、內容編輯、審核與發布紀錄介面。", "後端：使用 Python 與 FastAPI 提供 API，並透過 SQLAlchemy 管理資料、Alembic 管理資料庫結構版本。", "AI 與工作流程：使用 LangGraph 組織 Agent 流程，可依後端設定使用 Gemini、OpenAI 或 Anthropic 模型；實際可用功能取決於設定的供應商與金鑰。", "資料與素材：使用 Neon PostgreSQL 保存工作、策略及執行紀錄，Cloudflare R2 儲存上傳的圖片與影片素材。", "發布與執行：透過 Meta 的 Instagram API 處理貼文發布；後端工作程序可由 GitHub Actions 執行，前後端部署於 Vercel。", "報名表單：目前的自動建表流程透過 Google Apps Script 整合 Google 表單與試算表；需先由管理員完成一次性設定。"] },
];

export default function GuidePage() {
  return (
    <main className="min-h-screen bg-[#f6f5ef] px-6 py-8 text-stone-900">
      <div className="mx-auto max-w-6xl">
        <header className="flex flex-wrap items-center justify-between gap-4"><a href="/" className="font-mono text-sm font-bold tracking-widest text-blue-800">← 返回首頁</a><a href="/workspace" className="rounded-full bg-blue-800 px-5 py-3 text-sm font-semibold text-white hover:bg-blue-900">前往工作區 →</a></header>
        <div className="py-14"><p className="font-mono text-xs font-semibold tracking-[.2em] text-blue-700">USER GUIDE</p><h1 className="mt-4 text-4xl font-semibold md:text-5xl">使用手冊</h1><p className="mt-4 max-w-2xl leading-8 text-stone-600">從建立活動到發布 Instagram 貼文，按照步驟認識工作區。Agent 提供建議，內容仍由你確認後才會進入審核。</p></div>
        <div className="grid items-start gap-8 md:grid-cols-[220px_minmax(0,1fr)]"><nav aria-label="手冊目錄" className="rounded-2xl border border-stone-200 bg-white p-5 md:sticky md:top-6"><p className="text-sm font-semibold">手冊目錄</p><ul className="mt-4 space-y-3">{sections.map((section) => <li key={section.id}><a className="text-sm text-stone-600 hover:text-blue-800" href={`#${section.id}`}>{section.title}</a></li>)}</ul></nav><div className="space-y-5">{sections.map((section) => <section id={section.id} key={section.id} className="scroll-mt-6 rounded-2xl border border-stone-200 bg-white p-7 md:p-9"><h2 className="text-2xl font-semibold">{section.title}</h2><ol className="mt-5 list-decimal space-y-4 pl-5 text-stone-600">{section.items.map((item) => <li key={item} className="pl-1 leading-7">{item}</li>)}</ol></section>)}<p className="pb-12 text-sm leading-7 text-stone-500">介面與可用功能可能隨版本更新；請以畫面上的提示及實際設定為準。</p></div></div>
      </div>
    </main>
  );
}
