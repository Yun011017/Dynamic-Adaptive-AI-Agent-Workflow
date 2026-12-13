"use client";

import { useState } from "react";

export default function AccountSecurity({ base, token }: { base: string; token: string }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [closing, setClosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setError("");
    if (!closing && password !== repeat) { setError("兩次新密碼不一致。"); return; }
    setBusy(true);
    try {
      const response = await fetch(`${base.replace(/\/$/, "")}/accounts/me/${closing ? "close" : "password"}`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(closing ? { current_password: current, confirmation } : { current_password: current, new_password: password }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(typeof data.detail === "string" ? data.detail : "操作失敗，請檢查輸入後再試。");
      }
      sessionStorage.removeItem("agentApiKey"); sessionStorage.removeItem("agentAccountName");
      window.alert(closing ? "帳號已註銷。" : "密碼已修改，請使用新密碼重新登入。");
      window.location.reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "無法連線。"); }
    finally { setBusy(false); }
  }
  return <section className="mt-6 border-t border-stone-200 pt-5">
    <h3 className="font-semibold">帳號安全</h3>
    <div className="mt-3 flex gap-4"><button type="button" disabled={busy} onClick={() => { setClosing(false); setError(""); }} className="text-blue-800 underline">修改密碼</button><button type="button" disabled={busy} onClick={() => { setClosing(true); setError(""); }} className="text-red-700 underline">註銷帳號</button></div>
    <form onSubmit={submit} className="mt-4 space-y-3">
      <p className="text-sm leading-6 text-stone-600">{closing ? "註銷後無法再登入，個人服務金鑰將刪除，所有登入會失效。工作與發布紀錄會保留，但無法再透過此帳號存取；此操作不會刪除已發布至 Instagram 的內容。帳號名稱仍保留，不可重新註冊。" : "修改後所有裝置會登出，請以新密碼重新登入。"}</p>
      <label className="block text-sm font-semibold">目前密碼<input required type="password" autoComplete="current-password" minLength={8} maxLength={1024} className="input mt-1" value={current} onChange={e => setCurrent(e.target.value)} /></label>
      {!closing && <><label className="block text-sm font-semibold">新密碼<input required type="password" autoComplete="new-password" minLength={8} maxLength={1024} className="input mt-1" value={password} onChange={e => setPassword(e.target.value)} /></label><label className="block text-sm font-semibold">再次輸入新密碼<input required type="password" autoComplete="new-password" minLength={8} maxLength={1024} className="input mt-1" value={repeat} onChange={e => setRepeat(e.target.value)} /></label></>}
      {closing && <label className="block text-sm font-semibold">輸入「註銷帳號」確認<input required className="input mt-1" value={confirmation} onChange={e => setConfirmation(e.target.value)} /></label>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button disabled={busy || (closing && confirmation !== "註銷帳號")} className={`rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-40 ${closing ? "bg-red-700" : "bg-blue-800"}`}>{busy ? "處理中…" : closing ? "確認註銷帳號" : "更新密碼"}</button>
    </form>
  </section>;
}
