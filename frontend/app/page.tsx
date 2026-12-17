export default function Home() {
  return (
    <main className="min-h-screen bg-[#f6f5ef] text-stone-900">
      <nav className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-6 py-6">
        <a
          href="/"
          className="shrink-0 whitespace-nowrap font-mono text-xs font-bold leading-snug tracking-wider text-blue-800 sm:text-sm sm:tracking-widest"
        >
          <span className="block sm:inline">Dynamic Adaptive</span>{" "}
          <span className="block sm:inline">AI Agent Workflow</span>
        </a>
        <div className="flex shrink-0 items-center gap-5">
          <a href="#features" className="hidden text-sm font-semibold text-stone-600 hover:text-blue-800 sm:block">功能介紹</a>
          <a href="#how-it-works" className="hidden text-sm font-semibold text-stone-600 hover:text-blue-800 sm:block">使用流程</a>
          <a href="/guide" target="_blank" rel="noopener noreferrer" className="hidden text-sm font-semibold text-stone-600 hover:text-blue-800 sm:block">使用手冊 ↗</a>
          <a href="/workspace" className="whitespace-nowrap rounded-full bg-blue-800 px-5 py-3 text-sm font-semibold text-white hover:bg-blue-900">進入工作區 →</a>
        </div>
      </nav>
      <div className="mx-auto grid max-w-6xl items-center gap-12 px-6 pb-24 pt-20 lg:grid-cols-2">
        <div>
          <p className="font-mono text-sm font-semibold tracking-[.2em] text-blue-700">
            FROM IDEA TO IMPACT
          </p>
          <h1 className="mt-5 text-5xl font-semibold leading-tight tracking-tight md:text-6xl">
            讓好的活動，
            <br />
            被更多人看見。
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-8 text-stone-600">
            從行銷策略、貼文提案到人工審核與發布，在同一個工作區和 Agent
            一起完成每一步。
          </p>
          <div className="mt-9 flex flex-wrap gap-3">
            <a
              href="/workspace"
              className="rounded-xl bg-blue-800 px-6 py-4 font-semibold text-white"
            >
              開始建立工作 →
            </a>
            <a
              href="#how-it-works"
              className="rounded-xl border border-stone-300 px-6 py-4 font-semibold"
            >
              了解工作流程
            </a>
          </div>
        </div>
        <div
          className="rounded-3xl border border-stone-200 bg-white p-8 shadow-xl shadow-stone-200/50"
        >
          <p className="font-mono text-xs font-semibold tracking-widest text-blue-700">
            YOUR WORKFLOW
          </p>
          <h2 className="mt-3 text-2xl font-semibold">
            一步一步，從想法到成果
          </h2>
          <ol className="mt-7 space-y-5">
            {[
              ["01", "設定活動", "告訴 Agent 活動目標與背景"],
              ["02", "製作內容", "建立並編修 Instagram 貼文"],
              ["03", "審核與排程", "由人確認後安排發布"],
              ["04", "查看成果", "追蹤發布與後續成效"],
            ].map(([n, title, desc]) => (
              <li key={n} className="flex gap-4 border-t border-stone-100 pt-5">
                <span className="font-mono text-sm text-blue-700">{n}</span>
                <div>
                  <strong>{title}</strong>
                  <p className="mt-1 text-sm text-stone-500">{desc}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
      <section id="features" className="scroll-mt-8 bg-white px-6 py-20 md:py-24">
        <div className="mx-auto max-w-6xl">
          <p className="font-mono text-xs font-semibold tracking-[.2em] text-blue-700">WHAT YOU CAN DO</p>
          <div className="mt-4 grid gap-4 md:grid-cols-2 md:items-end">
            <h2 className="text-3xl font-semibold leading-tight md:text-4xl">活動宣傳的每一步，<br />都能更有方向。</h2>
            <p className="max-w-xl leading-7 text-stone-600">不必從空白頁開始。整理活動資訊，讓 Agent 協助思考與撰寫，再由你決定要使用哪些內容。</p>
          </div>
          <div className="mt-10 grid gap-4 md:grid-cols-3">
            {[
              ["01 / STRATEGY", "從活動目標出發", "輸入活動背景、目標和指標，產生策略建議，整理適合溝通的對象與內容方向。"],
              ["02 / CONTENT", "一起完成貼文", "依策略建立 Instagram 內容提案，與 Agent 對話調整文案，確認後再保存新版本。"],
              ["03 / PUBLISH", "由你審核後發布", "檢查文案與素材，送交人工審核並安排時間，也能回到發布紀錄查看狀態。"],
            ].map(([eyebrow, title, description]) => (
              <article key={eyebrow} className="rounded-2xl border border-stone-200 bg-[#f9f8f4] p-7">
                <p className="font-mono text-xs font-semibold tracking-widest text-blue-700">{eyebrow}</p>
                <h3 className="mt-8 text-xl font-semibold">{title}</h3>
                <p className="mt-3 text-sm leading-7 text-stone-600">{description}</p>
              </article>
            ))}
          </div>
        </div>
      </section>
      <section id="how-it-works" className="scroll-mt-8 px-6 py-20 md:py-24">
        <div className="mx-auto grid max-w-6xl gap-10 md:grid-cols-2 md:gap-20">
          <div><p className="font-mono text-xs font-semibold tracking-[.2em] text-blue-700">BUILT FOR YOUR TEAM</p><h2 className="mt-4 text-3xl font-semibold leading-tight md:text-4xl">把時間留給活動，<br />讓想法一起前進。</h2><p className="mt-5 leading-8 text-stone-600">適合需要籌辦活動、規劃社群內容的社團與團隊。從一場工作坊到一系列宣傳，都可以先建立工作，再逐步完成內容。</p></div>
          <div className="space-y-5 border-t border-stone-300 pt-6">
            <div><h3 className="text-lg font-semibold">先描述你的活動</h3><p className="mt-2 text-sm leading-7 text-stone-600">填入目標與背景，有報名網址或 KPI 時也可以一起提供。</p></div>
            <div><h3 className="text-lg font-semibold">再選擇與修改建議</h3><p className="mt-2 text-sm leading-7 text-stone-600">查看 Agent 的策略與貼文提案，按團隊需求調整內容與素材。</p></div>
            <div><h3 className="text-lg font-semibold">最後確認並持續追蹤</h3><p className="mt-2 text-sm leading-7 text-stone-600">送交審核後安排發布，並在工作區查看排程與發布紀錄。</p></div>
          </div>
        </div>
      </section>
      <section className="px-6 pb-20"><div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 rounded-3xl bg-blue-900 p-8 text-white md:flex-row md:items-center md:p-12"><div><p className="font-mono text-xs font-semibold tracking-[.2em] text-blue-200">READY WHEN YOU ARE</p><h2 className="mt-3 text-3xl font-semibold">準備好開始下一場活動了嗎？</h2><p className="mt-3 text-blue-100">從一個活動目標開始，和 Agent 一起把想法整理成行動。</p></div><a href="/workspace" className="shrink-0 rounded-xl bg-white px-6 py-4 font-semibold text-blue-900 hover:bg-blue-50">前往工作區 →</a></div></section>
      <footer className="border-t border-stone-200 px-6 py-8"><div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 text-sm text-stone-500"><span>Dynamic Adaptive AI Agent Workflow</span><a href="/guide" target="_blank" rel="noopener noreferrer" className="font-semibold text-blue-800">開啟使用手冊 ↗</a><span>以人的決定，搭配 Agent 的協助。</span></div></footer>
    </main>
  );
}
