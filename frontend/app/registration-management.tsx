"use client";

import { useEffect, useRef, useState } from "react";
import RefreshLabel from "./refresh-label";

type Source = { source_id: string; name: string; config_id: number | null; enabled: boolean };
type Registration = {
  id: number; source_id: string; source_name: string; respondent_name: string | null; email: string | null;
  is_member: boolean | null; will_attend: boolean | null; school: string | null; department_grade: string | null;
  submitted_at: string | null; execution_id: number | null; suspected_duplicate: boolean; has_errors: boolean;
  ready: boolean; missing_fields: string[]; duplicate_reasons: string[]; review_status: "ready" | "review" | "not_attending";
};
type Summary = { total: number; ready: number; review: number; not_attending: number; duplicate: number; missing: number;
  invalid: number; members: number; non_members: number; membership_unknown: number; attending: number; attendance_unknown: number };
type Result = { items: Registration[]; total: number; page: number; page_size: number; summary: Summary; sources: Source[] };
type Detail = Registration & { answers: Record<string, string | number | boolean | null> };

type RecipientData = {
  count: number;
  skipped_missing_email: number;
  bcc_string: string;
  recipients: { id: number; respondent_name: string; email: string; department_grade: string }[];
};

const emptyFilters = { q: "", source_id: "", membership: "all", attendance: "all", issue: "all", from_date: "", to_date: "" };
const statusText = { ready: "可用名單", review: "待確認", not_attending: "不參加" };
const statusColor = { ready: "bg-emerald-50 text-emerald-800", review: "bg-amber-50 text-amber-900", not_attending: "bg-stone-100 text-stone-600" };
const boolText = (value: boolean | null) => value === true ? "是" : value === false ? "否" : "未知";
const localTime = (value: string | null) => value ? new Date(value).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false }) : "未提供";

export default function RegistrationManagement({ apiBase, apiKey, initialGoalId }: {
  apiBase: string; apiKey: string; initialGoalId?: number;
}) {
  const [goals, setGoals] = useState<{ id: number; title: string }[]>([]);
  const [goalId, setGoalId] = useState(String(initialGoalId || ""));
  const [goalsLoading, setGoalsLoading] = useState(false);
  const [goalsRefresh, setGoalsRefresh] = useState(0);
  const [filters, setFilters] = useState(emptyFilters);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [action, setAction] = useState<"sync" | "export" | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailError, setDetailError] = useState("");
  const actions = useRef<AbortController | null>(null);
  const base = apiBase.replace(/\/$/, "");

  const [emailOpen, setEmailOpen] = useState(false);
  const [recipients, setRecipients] = useState<RecipientData | null>(null);
  const [recipientsLoading, setRecipientsLoading] = useState(false);
  const [eventTime, setEventTime] = useState("");
  const [eventLocation, setEventLocation] = useState("");
  const [extraNotes, setExtraNotes] = useState("");
  const [draftSubject, setDraftSubject] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [draftLoading, setDraftLoading] = useState(false);

  async function openEmailAssistant() {
    if (!goalId) return;
    setEmailOpen(true);
    setRecipientsLoading(true);
    setActionError("");
    try {
      const res = await api(`/goals/${goalId}/confirmation-recipients?ready_only=true`);
      setRecipients(await res.json());
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "無法載入收件者清單");
    } finally {
      setRecipientsLoading(false);
    }
  }

  async function generateEmailDraft() {
    if (!goalId) return;
    setDraftLoading(true);
    setActionError("");
    setNotice("");
    try {
      const res = await api(`/goals/${goalId}/confirmation-email-draft`, {
        method: "POST",
        body: JSON.stringify({ event_time: eventTime, event_location: eventLocation, extra_notes: extraNotes }),
      });
      const result = await res.json();
      setDraftSubject(result.subject || "");
      setDraftBody(result.body || "");
      setNotice("Agent 已產生報名成功確認信草稿，請檢視微調後複製發送。");
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "無法產生確認信草稿");
    } finally {
      setDraftLoading(false);
    }
  }

  async function copyText(text: string, label: string) {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setNotice(`已複製「${label}」至剪貼簿，可直接貼入 Gmail。`);
  }

  async function api(path: string, options: RequestInit = {}) {
    const response = await fetch(`${base}${path}`, { ...options, cache: "no-store",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" } });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      const message = Array.isArray(result.detail) ? result.detail.map((item: { msg: string }) => item.msg).join("；")
        : result.detail || result.error?.message;
      throw new Error(typeof message === "string" ? message : "無法載入名單，請稍後重試。");
    }
    return response;
  }

  useEffect(() => {
    const timer = setTimeout(() => { setQuery(filters.q); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [filters.q]);

  useEffect(() => {
    actions.current?.abort();
    setAction(null); setNotice(""); setGoals([]); setData(null); setError(""); setActionError("");
    if (!apiKey) { setGoalsLoading(false); return; }
    const controller = new AbortController();
    setGoalsLoading(true);
    (async () => {
      const all: { id: number; title: string }[] = [];
      let offset = 0;
      while (true) {
        const response = await api(`/goals?limit=100&offset=${offset}`, { signal: controller.signal });
        const batch = await response.json();
        all.push(...batch);
        if (batch.length < 100) break;
        offset += 100;
      }
      if (controller.signal.aborted) return;
      setGoals(all);
      setGoalId((current) => all.some((goal) => String(goal.id) === current) ? current : String(all[0]?.id || ""));
    })().catch((cause) => { if (!controller.signal.aborted) setError(cause.message); })
      .finally(() => { if (!controller.signal.aborted) setGoalsLoading(false); });
    return () => { controller.abort(); actions.current?.abort(); };
    // api uses only this connection's base and key.
  }, [base, apiKey, goalsRefresh]);

  function params() {
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries({ ...filters, q: query })) {
      if (value && !(["membership", "attendance", "issue"].includes(name) && value === "all")) search.set(name, value);
    }
    return search;
  }

  useEffect(() => {
    setSelectedId(null); setLoading(false);
    if (!goalId || !apiKey || goalsLoading || !goals.some((goal) => String(goal.id) === goalId)) return;
    setError("");
    if (filters.from_date && filters.to_date && filters.from_date > filters.to_date) {
      setError("開始日期不可晚於結束日期。"); setData(null); return;
    }
    const controller = new AbortController();
    setLoading(true);
    const search = params();
    search.set("page", String(page));
    search.set("page_size", "25");
    api(`/goals/${goalId}/registrations?${search}`, { signal: controller.signal })
      .then((response) => response.json()).then((result: Result) => {
        if (controller.signal.aborted) return;
        if (page > 1 && (page - 1) * result.page_size >= result.total) { setPage(1); return; }
        setData(result);
      }).catch((cause) => { if (!controller.signal.aborted) { setData(null); setError(cause.message); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [base, apiKey, goalId, goals, goalsLoading, query, filters.source_id, filters.membership,
    filters.attendance, filters.issue, filters.from_date, filters.to_date, page, refresh]);

  useEffect(() => {
    setDetail(null); setDetailError("");
    if (!selectedId) return;
    const controller = new AbortController();
    api(`/goals/${goalId}/registrations/${selectedId}`, { signal: controller.signal })
      .then((response) => response.json()).then((result) => { if (!controller.signal.aborted) setDetail(result); })
      .catch((cause) => { if (!controller.signal.aborted) setDetailError(cause.message); });
    return () => controller.abort();
  }, [selectedId, goalId, base, apiKey]);

  function filter(name: keyof typeof filters, value: string) {
    setFilters((current) => ({ ...current, [name]: value }));
    if (name !== "q") setPage(1);
  }

  async function exportCsv(readyOnly = false) {
    if (!data) return;
    const controller = new AbortController(); actions.current = controller;
    setAction("export"); setActionError(""); setNotice("");
    try {
      const search = readyOnly ? new URLSearchParams({ issue: "ready" }) : params();
      const response = await api(`/goals/${goalId}/registrations/export?${search}`, { signal: controller.signal });
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = `activity-${goalId}-${readyOnly ? "ready" : "registrations"}.csv`;
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(readyOnly ? "已匯出本活動全部可用名單，未套用畫面篩選。" : "已匯出目前篩選條件下的全部名單，包含其他分頁。");
    } catch (cause) { if (!controller.signal.aborted) setActionError(cause instanceof Error ? cause.message : "匯出失敗"); }
    finally { if (!controller.signal.aborted) setAction(null); }
  }

  const syncable = data?.sources.filter((source) => source.config_id && source.enabled &&
    (!filters.source_id || source.source_id === filters.source_id)) || [];
  async function syncForms() {
    const controller = new AbortController(); actions.current = controller;
    setAction("sync"); setActionError(""); setNotice("");
    let inserted = 0;
    const failures: string[] = [];
    try {
      for (let index = 0; index < syncable.length; index++) {
        const source = syncable[index];
        setNotice(`正在同步 ${index + 1}/${syncable.length}：${source.name}`);
        try {
          const response = await api(`/form-source-configs/${source.config_id}/sync`, { method: "POST", body: "{}", signal: controller.signal });
          inserted += (await response.json()).inserted;
        } catch (cause) {
          if (controller.signal.aborted) return;
          failures.push(`${source.name}：${cause instanceof Error ? cause.message : "同步失敗"}`);
        }
      }
      setNotice(`同步完成，新增 ${inserted} 筆回覆。${failures.length ? ` ${failures.length} 個來源失敗，已保留既有資料。` : ""}`);
      if (failures.length) setActionError(failures.join("；"));
      setRefresh((value) => value + 1);
    } finally { if (!controller.signal.aborted) setAction(null); }
  }

  const summary = data?.summary;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  return <section aria-labelledby="registration-title" className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div><p className="m-0 font-mono text-xs tracking-widest text-maker-blue">REGISTRATION DESK</p>
        <h2 id="registration-title" className="mb-2 mt-2 text-3xl font-semibold">活動報名名單</h2>
        <p className="m-0 text-sm text-maker-muted">整合已同步表單，找出待確認的資料，準備活動作業名單。</p></div>
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-label="重新整理報名名單" title="重新整理報名名單" aria-busy={loading || goalsLoading} onClick={() => goals.length ? setRefresh((value) => value + 1) : setGoalsRefresh((value) => value + 1)} disabled={loading || goalsLoading || !!action || !apiKey}
          className="flex min-h-11 shrink-0 items-center justify-center rounded-xl border border-maker-line bg-white px-4 py-2 text-sm disabled:opacity-40"><RefreshLabel refreshing={loading || goalsLoading} /></button>
        <button type="button" onClick={syncForms} disabled={loading || !!action || !syncable.length}
          className="rounded-xl border border-maker-blue px-4 py-2 text-sm text-maker-blue disabled:opacity-40">{action === "sync" ? "同步中…" : "同步表單回覆"}</button>
        <button type="button" onClick={() => exportCsv()} disabled={loading || !!action || !data?.total || filters.q !== query}
          className="rounded-xl bg-maker-blue px-4 py-2 text-sm text-white disabled:opacity-40">{action === "export" ? "匯出中…" : "匯出篩選結果 CSV"}</button>
      </div>
    </div>

    <label className="block max-w-xl text-sm font-semibold">活動
      <select aria-label="選擇名單活動" className="input mt-2" value={goalId} disabled={goalsLoading || !!action || !apiKey}
        onChange={(event) => { setGoalId(event.target.value); setData(null); setFilters(emptyFilters); setQuery(""); setPage(1); setNotice(""); setActionError(""); setEmailOpen(false); setRecipients(null); setDraftSubject(""); setDraftBody("");}}>
        <option value="">{goalsLoading ? "載入活動中…" : "請選擇活動"}</option>
        {goals.map((goal) => <option key={goal.id} value={goal.id}>{goal.title}</option>)}
      </select>
    </label>

    {!apiKey && <p className="rounded-xl bg-amber-50 p-4 text-sm">請先在右上角設定後端連線與 Development API key。</p>}
    {apiKey && !goalsLoading && !goals.length && !error && <p className="rounded-xl border border-dashed p-5">目前沒有活動，請先在行銷工作區建立活動目標。</p>}
    {notice && <p role="status" className="rounded-xl bg-blue-50 p-3 text-sm text-maker-blue">{notice}</p>}
    {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {actionError && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{actionError}</p>}

    {summary && <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[{ title: "報名回覆", value: summary.total, note: "本活動全部來源", issue: "all", color: "text-maker-ink" },
          { title: "可用名單", value: summary.ready, note: "願意參加且未發現資料提示", issue: "ready", color: "text-emerald-700" },
          { title: "待確認", value: summary.review, note: "疑似重複、缺漏、格式或意願未知", issue: "review", color: "text-amber-700" },
          { title: "不參加", value: summary.not_attending, note: "明確填寫不參加", issue: "all", color: "text-stone-500" }].map((card) =>
          <button key={card.title} type="button" className="rounded-2xl border border-maker-line bg-white p-5 text-left shadow-sm"
            onClick={() => { setFilters((current) => ({ ...current, issue: card.issue, attendance: card.title === "不參加" ? "no" : "all" })); setPage(1); }}>
            <span className="text-sm text-maker-muted">{card.title}</span><strong className={`my-2 block text-3xl ${card.color}`}>{card.value.toLocaleString()}</strong>
            <span className="text-xs text-maker-muted">{card.note}</span>
          </button>)}
      </div>
      <div className="grid gap-4 rounded-2xl border border-maker-line bg-white p-5 md:grid-cols-2">
        <Distribution title="社員身分" total={summary.total} items={[
          { label: "社員", count: summary.members, color: "#2f5e9e", select: () => filter("membership", "member") },
          { label: "非社員", count: summary.non_members, color: "#65bcdf", select: () => filter("membership", "non_member") },
          { label: "未知", count: summary.membership_unknown, color: "#c4bfb7", select: () => filter("membership", "unknown") }]} />
        <Distribution title="參加意願" total={summary.total} items={[
          { label: "參加", count: summary.attending, color: "#059669", select: () => filter("attendance", "yes") },
          { label: "不參加", count: summary.not_attending, color: "#898784", select: () => filter("attendance", "no") },
          { label: "未知", count: summary.attendance_unknown, color: "#eeb545", select: () => filter("attendance", "unknown") }]} />
      </div>
      <div className="rounded-2xl border border-maker-line bg-white p-5">
        <div className="flex flex-wrap gap-2">
            <button type="button" onClick={openEmailAssistant} disabled={loading || !!action || !summary.ready}
              className="rounded-xl border border-maker-blue bg-blue-50 px-4 py-2 text-sm font-medium text-maker-blue disabled:opacity-40">
              準備報名確認信（{summary.ready} 人）
            </button>
            <button type="button" onClick={() => exportCsv(true)} disabled={loading || !!action || !summary.ready}
              className="rounded-xl bg-emerald-700 px-4 py-2 text-sm text-white disabled:opacity-40">
              匯出全活動可用名單 CSV（{summary.ready} 筆）
            </button>
          </div>
        <div className="my-3 grid gap-3 md:grid-cols-3">
          {[
            { key: "duplicate", label: "疑似重複", color: "bg-amber-500" },
            { key: "missing", label: "資料缺漏", color: "bg-rose-500" },
            { key: "invalid", label: "格式異常", color: "bg-violet-500" },
          ].map(({ key, label, color }) => {
            const count = summary[key as "duplicate" | "missing" | "invalid"];
            const percent = summary.total ? count / summary.total * 100 : 0;
            const active = filters.issue === key;
            return <button type="button" key={key} aria-pressed={active} disabled={!!action}
              onClick={() => filter("issue", active ? "all" : key)}
              className="rounded-xl border border-maker-line p-3 text-left text-sm hover:bg-stone-50 aria-pressed:border-maker-blue aria-pressed:bg-blue-50">
              <span className="flex justify-between">{label}<strong>{count} 筆 · {Number(percent.toFixed(1))}%</strong></span>
              <span aria-hidden="true" className="mt-2 block h-2 overflow-hidden rounded-full bg-stone-100">
                <span className={`block h-full rounded-full ${color}`} style={{ width: `${percent}%` }} />
              </span>
            </button>;
          })}
        </div>
        <p className="m-0 text-xs leading-6 text-maker-muted">統計以全活動已同步回覆為準，同一筆可能有多項提示。點選提示可搭配下方條件篩選，再點一次可取消。系統會保留同名回覆，請核對後再使用。</p>
      </div>
    </>}
    
    {emailOpen && goalId && (
      <section aria-label="報名成功確認信助手" className="space-y-4 rounded-2xl border border-maker-blue bg-white p-5 shadow-sm">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="m-0 text-lg font-semibold">報名成功確認信助手（人工複製發送）</h3>
            <p className="m-0 mt-1 text-xs text-maker-muted">由系統整理去重後的可用名單，並由 Agent 協助撰寫信件，請複製後貼入 Gmail 密件副本（Bcc）發送。</p>
          </div>
          <button type="button" onClick={() => setEmailOpen(false)} className="rounded-lg border px-3 py-1 text-sm">收合</button>
        </div>

        {/* 1. 收件者清單 (Bcc) */}
        <div className="rounded-xl bg-stone-50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold">
              1. 收件者清單（可用名單去重：{recipientsLoading ? "載入中…" : `${recipients?.count ?? 0} 位`}）
            </span>
            <button type="button" disabled={!recipients?.bcc_string}
              onClick={() => copyText(recipients?.bcc_string || "", "密件副本收件者清單")}
              className="rounded-lg bg-maker-blue px-3 py-1.5 text-xs text-white disabled:opacity-40">
              一鍵複製所有 Email（貼入 Gmail 密件副本）
            </button>
          </div>
          {recipients && recipients.skipped_missing_email > 0 && (
            <p className="mb-0 mt-1 text-xs text-amber-800">注意：另有 {recipients.skipped_missing_email} 筆可用名單未填寫有效 Email，已自動略過。</p>
          )}
          <textarea readOnly rows={2} className="input mt-2 font-mono text-xs"
            value={recipients?.bcc_string || (recipientsLoading ? "讀取中…" : "尚無有效 Email")} />
        </div>

        {/* 2. 補充活動資訊與 Agent 生成 */}
        <div className="space-y-3 rounded-xl border border-maker-line p-4">
          <p className="m-0 text-sm font-semibold">2. 補充活動行前資訊（選填，避免 Agent 猜測時間地點）</p>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-xs">活動時間
              <input className="input mt-1" placeholder="例：2026/12/20 (日) 14:00 - 17:00"
                value={eventTime} onChange={(e) => setEventTime(e.target.value)} />
            </label>
            <label className="text-xs">活動地點
              <input className="input mt-1" placeholder="例：台大博雅教學館 201 教室"
                value={eventLocation} onChange={(e) => setEventLocation(e.target.value)} />
            </label>
          </div>
          <label className="block text-xs">其他行前提醒（攜帶物品、報到方式、聯絡人等）
            <input className="input mt-1" placeholder="例：請自備筆電並提前安裝 Arduino IDE，現場備有茶水。"
              value={extraNotes} onChange={(e) => setExtraNotes(e.target.value)} />
          </label>
          <button type="button" onClick={generateEmailDraft} disabled={draftLoading}
            className="rounded-xl bg-maker-blue px-4 py-2 text-sm text-white disabled:opacity-40">
            {draftLoading ? "Agent 撰寫中…" : "請 Agent 撰寫確認信"}
          </button>
        </div>

        {/* 3. 可編輯草稿與一鍵複製 */}
        <div className="space-y-3">
          <div>
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold">信件主旨</label>
              <button type="button" disabled={!draftSubject} onClick={() => copyText(draftSubject, "信件主旨")}
                className="text-xs text-maker-blue underline disabled:opacity-40">複製主旨</button>
            </div>
            <input className="input mt-1" value={draftSubject} onChange={(e) => setDraftSubject(e.target.value)}
              placeholder="點擊上方「請 Agent 撰寫確認信」自動產生，或直接輸入…" />
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold">信件內文</label>
              <button type="button" disabled={!draftBody} onClick={() => copyText(draftBody, "信件內文")}
                className="text-xs text-maker-blue underline disabled:opacity-40">複製內文</button>
            </div>
            <textarea rows={10} className="input mt-1 whitespace-pre-wrap text-sm"
              value={draftBody} onChange={(e) => setDraftBody(e.target.value)}
              placeholder="Agent 產生的確認信內文將顯示於此，可人工微調後複製貼至 Gmail…" />
          </div>
        </div>
      </section>
    )}


    {goalId && apiKey && <div className="rounded-2xl border border-maker-line bg-maker-paper p-5">
      <div className="grid gap-3 md:grid-cols-3 lg:grid-cols-4">
        <label className="text-sm md:col-span-2">搜尋姓名、Email、學校、系級或表單
          <input aria-label="搜尋報名名單" className="input mt-1" value={filters.q} maxLength={100} placeholder="輸入關鍵字…"
            disabled={!!action} onChange={(event) => filter("q", event.target.value)} /></label>
        <Select label="表單來源" value={filters.source_id} onChange={(value) => filter("source_id", value)} disabled={!!action}
          options={[["", "全部來源"], ...(data?.sources || []).map((source) => [source.source_id, source.name])]} />
        <Select label="整理條件" value={filters.issue} onChange={(value) => filter("issue", value)} disabled={!!action}
          options={[["all", "全部紀錄"], ["ready", "可用名單"], ["review", "待確認"], ["duplicate", "疑似重複"], ["missing", "資料缺漏"], ["invalid", "格式異常"]]} />
        <Select label="社員身分" value={filters.membership} onChange={(value) => filter("membership", value)} disabled={!!action}
          options={[["all", "全部身分"], ["member", "社員"], ["non_member", "非社員"], ["unknown", "未知"]]} />
        <Select label="參加意願" value={filters.attendance} onChange={(value) => filter("attendance", value)} disabled={!!action}
          options={[["all", "全部意願"], ["yes", "參加"], ["no", "不參加"], ["unknown", "未知"]]} />
        <label className="text-sm">填表日期起（台北）<input type="date" className="input mt-1" value={filters.from_date} disabled={!!action}
          onChange={(event) => filter("from_date", event.target.value)} /></label>
        <label className="text-sm">填表日期迄（台北）<input type="date" className="input mt-1" value={filters.to_date} disabled={!!action}
          onChange={(event) => filter("to_date", event.target.value)} /></label>
      </div>
      <div className="mt-4 flex items-center justify-between gap-3 text-sm">
        <span aria-live="polite">{loading ? "查詢名單中…" : data ? `符合條件 ${data.total.toLocaleString()} 筆` : "尚未載入名單"}</span>
        <button type="button" disabled={!!action} className="text-maker-blue underline" onClick={() => { setFilters(emptyFilters); setQuery(""); setPage(1); }}>清除篩選</button>
      </div>
      {loading && <p role="status" className="py-8 text-center text-sm text-maker-muted">正在讀取報名名單…</p>}
      {data && !loading && <>
        {!data.items.length ? <p className="my-5 rounded-xl border border-dashed p-8 text-center text-sm text-maker-muted">
          {summary?.total ? "沒有符合條件的報名資料，請調整篩選。" : data.sources.length ? "尚無已同步回覆，可按「同步表單回覆」讀取 Google 表單資料。" : "此活動尚未設定表單，請在行銷工作區建立報名表單。"}</p> :
          <div className="mt-4 overflow-x-auto rounded-xl border border-maker-line">
            <table className="w-full min-w-[850px] border-collapse text-left text-sm">
              <caption className="sr-only">活動報名名單，依填表時間由新到舊排列；每頁最多25筆。</caption>
              <thead className="bg-stone-100 text-xs text-maker-muted"><tr>
                {["姓名 / Email", "身分 / 意願", "學校 / 系級", "表單 / 填表時間", "整理提示", "回覆"].map((label) => <th key={label} scope="col" className="p-3 font-semibold">{label}</th>)}
              </tr></thead>
              <tbody>{data.items.map((row) => <tr key={row.id} className="border-t border-maker-line bg-white align-top">
                <td className="max-w-[220px] break-words p-3"><strong>{row.respondent_name || "未填姓名"}</strong><span className="mt-1 block text-xs text-maker-muted">{row.email || "未收集 Email"}</span></td>
                <td className="p-3"><span>{row.is_member === null ? "身分未知" : row.is_member ? "社員" : "非社員"}</span><span className="mt-1 block text-xs text-maker-muted">參加：{boolText(row.will_attend)}</span></td>
                <td className="max-w-[180px] break-words p-3">{row.school || "—"}<span className="mt-1 block text-xs text-maker-muted">{row.department_grade || "—"}</span></td>
                <td className="max-w-[200px] break-words p-3">{row.source_name}<span className="mt-1 block text-xs text-maker-muted">{localTime(row.submitted_at)}</span></td>
                <td className="max-w-[240px] p-3"><span className={`rounded-full px-2 py-1 text-xs ${statusColor[row.review_status]}`}>{statusText[row.review_status]}</span>
                  {!!row.duplicate_reasons.length && <p className="mb-0 mt-2 text-xs text-amber-800">疑似重複：{row.duplicate_reasons.join("、")}</p>}
                  {!!row.missing_fields.length && <p className="mb-0 mt-1 text-xs text-amber-800">缺漏：{row.missing_fields.join("、")}</p>}
                  {row.has_errors && <p className="mb-0 mt-1 text-xs text-red-700">欄位格式異常</p>}
                  {row.will_attend === null && <p className="mb-0 mt-1 text-xs text-amber-800">參加意願待確認</p>}</td>
                <td className="p-3"><button type="button" onClick={() => setSelectedId(row.id)} className="whitespace-nowrap text-maker-blue underline" aria-label={`查看 ${row.respondent_name || "未填姓名"} 的報名回覆`}>查看</button></td>
              </tr>)}</tbody>
            </table>
          </div>}
        <div className="mt-4 flex items-center justify-between gap-3 text-sm">
          <span>第 {page} / {totalPages} 頁 · 每頁 25 筆</span>
          <div className="flex gap-2"><button type="button" disabled={page <= 1 || !!action} onClick={() => setPage((value) => value - 1)} className="rounded-lg border px-3 py-2 disabled:opacity-40">上一頁</button>
            <button type="button" disabled={page >= totalPages || !!action} onClick={() => setPage((value) => value + 1)} className="rounded-lg border px-3 py-2 disabled:opacity-40">下一頁</button></div>
        </div>
      </>}
    </div>}

    {selectedId && <section aria-label="報名回覆詳情" className="rounded-2xl border border-maker-blue bg-white p-5">
      <div className="flex items-center justify-between"><h3 className="m-0 text-lg font-semibold">報名回覆 #{selectedId}</h3>
        <button type="button" onClick={() => setSelectedId(null)} className="rounded-lg border px-3 py-1 text-sm">關閉詳情</button></div>
      {detailError ? <p role="alert" className="text-red-700">{detailError}</p> : !detail ? <p role="status">載入完整回覆中…</p> : <>
        <p className="text-xs text-maker-muted">{detail.source_name} · {localTime(detail.submitted_at)} · {statusText[detail.review_status]}</p>
        <dl className="grid gap-3 sm:grid-cols-2">{Object.entries(detail.answers).map(([question, answer]) => <div key={question} className="rounded-xl bg-stone-50 p-3">
          <dt className="text-xs text-maker-muted">{question}</dt><dd className="m-0 mt-1 whitespace-pre-wrap break-words text-sm">{answer === null || answer === "" ? "未填寫" : typeof answer === "boolean" ? boolText(answer) : String(answer)}</dd>
        </div>)}</dl>
        {!Object.keys(detail.answers).length && <p className="text-sm text-maker-muted">此紀錄沒有可顯示的原始答案。</p>}
      </>}
    </section>}
  </section>;
}

function Select({ label, value, options, onChange, disabled }: {
  label: string; value: string; options: string[][]; onChange: (value: string) => void; disabled?: boolean;
}) {
  return <label className="text-sm">{label}<select className="input mt-1" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
    {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
  </select></label>;
}

const chartTypes = { bar: "長條圖", pie: "圓餅圖", donut: "環圈圖", table: "表格" };
type ChartType = keyof typeof chartTypes;
type Category = { label: string; count: number; color: string; select: () => void };

function Distribution({ title, total, items }: { title: string; total: number; items: Category[] }) {
  const [mode, setMode] = useState<ChartType>("bar");
  const storageKey = `registration.chart.${title}`;
  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved && Object.prototype.hasOwnProperty.call(chartTypes, saved)) setMode(saved as ChartType);
    } catch { /* Storage is optional in private browsing. */ }
  }, [storageKey]);

  function changeMode(next: ChartType) {
    setMode(next);
    try { localStorage.setItem(storageKey, next); } catch { /* Keep the in-memory choice. */ }
  }

  const circular = mode === "pie" || mode === "donut";
  const rows = items.map((item, i) => ({
    ...item,
    percent: total ? item.count / total * 100 : 0,
    start: total ? items.slice(0, i).reduce((sum, entry) => sum + entry.count, 0) / total * 100 : 0,
  }));

  return <section className="min-w-0">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h3 className="m-0 text-sm font-semibold">{title}</h3>
      <select aria-label={`${title}呈現方式`} value={mode} onChange={event => changeMode(event.target.value as ChartType)}
        className="rounded-lg border border-maker-line bg-white px-3 py-1.5 text-sm text-maker-blue">
        {Object.entries(chartTypes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </div>
    {!total ? <p className="py-8 text-center text-sm text-maker-muted">尚無回覆</p> :
      <div className={circular ? "flex flex-wrap items-center gap-4" : ""}>
        {circular && <div className="relative mx-auto h-32 w-32 shrink-0">
          <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" aria-hidden="true">
            {rows.filter(row => row.count).map(row => <circle key={row.label} cx="50" cy="50"
              r={mode === "pie" ? 25 : 40} strokeWidth={mode === "pie" ? 50 : 20}
              fill="none" stroke={row.color} pathLength="100" strokeDasharray={`${row.percent} 100`}
              strokeDashoffset={-row.start} onClick={row.select} className="cursor-pointer hover:opacity-75">
              <title>{row.label} · {row.count} 筆</title>
            </circle>)}
          </svg>
          {mode === "donut" && <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
            <strong className="text-lg">{total.toLocaleString()}</strong><span className="text-xs text-maker-muted">總回覆</span>
          </div>}
        </div>}
        <table aria-label={title} className="w-full min-w-[10rem] flex-1 text-right text-sm tabular-nums">
          <thead className={mode === "table" ? "bg-stone-50 text-xs text-maker-muted" : "sr-only"}>
            <tr><th className="p-2 text-left">類別</th>{mode === "bar" && <th aria-hidden="true" />}<th className="p-2">筆數</th><th className="p-2">占比</th></tr>
          </thead>
          <tbody>{rows.map(row => <tr key={row.label} className="cursor-pointer hover:bg-blue-50"
            onClick={row.select}>
            <th scope="row" className="p-2 text-left font-medium">
              <button type="button" className="flex w-full items-center gap-2 whitespace-nowrap" aria-label={`篩選${title}：${row.label}`}>
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />{row.label}
              </button>
            </th>
            {mode === "bar" && <td aria-hidden="true" className="w-full px-1">
              <div className="h-3 overflow-hidden rounded-full bg-stone-100">
                <div className="h-full rounded-full" style={{ backgroundColor: row.color, width: `${row.percent}%` }} />
              </div>
            </td>}
            <td className="whitespace-nowrap p-2 font-semibold">{row.count.toLocaleString()}</td>
            <td className="p-2 text-maker-muted">{Number(row.percent.toFixed(1))}%</td>
          </tr>)}</tbody>
        </table>
      </div>}
  </section>;
}
