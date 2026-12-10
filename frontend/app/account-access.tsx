"use client";

import { useState } from "react";

type Props = { base: string; onLogin: (token: string, username: string) => void; onClose: () => void };

export default function AccountAccess({ base, onLogin, onClose }: Props) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${base.replace(/\/$/, "")}/accounts/${mode}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const result = await response.json().catch(() => ({}));
      if (response.status === 404) throw new Error("此後端尚未啟用個人帳號，請先完成帳號資料庫與加密設定。仍可使用原本的連線設定。");
      if (!response.ok) {
        const action = mode === "register" ? "建立帳號" : "登入";
        if (typeof result.detail === "string") throw new Error(result.detail);
        if (response.status === 422 && Array.isArray(result.detail)) {
          const passwordError = result.detail.some((item: { loc?: string[] }) => item.loc?.includes("password"));
          throw new Error(passwordError
            ? "密碼至少需要 8 個字元；若已符合，請重新啟動後端以載入最新設定。"
            : "請確認帳號為 3 至 64 個英文字母、數字或 . _ -。");
        }
        throw new Error(`${action}失敗，請稍後再試（${response.status}）。`);
      }
      setPassword("");
      onLogin(result.access_token, result.username);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "無法連線，請稍後再試。");
    } finally { setBusy(false); }
  }

  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="account-title">
    <form onSubmit={submit} className="w-full max-w-md rounded-2xl bg-white p-7 shadow-xl">
      <p className="font-mono text-xs font-semibold tracking-widest text-blue-800">YOUR WORKSPACE</p>
      <h2 id="account-title" className="mt-2 text-2xl font-semibold">{mode === "login" ? "登入個人帳號" : "建立個人帳號"}</h2>
      <p className="mt-2 text-sm leading-6 text-stone-600">使用自己的帳號管理工作與服務設定。</p>
      <label className="mt-5 block text-sm font-semibold">帳號<input className="input mt-2" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required minLength={3} maxLength={64} /></label>
      <label className="mt-4 block text-sm font-semibold">密碼<input className="input mt-2" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} /></label>
      {mode === "register" && <p className="mt-2 text-xs text-stone-600">至少 8 個字元；帳號可使用英文字母、數字與 . _ -。</p>}
      {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
      <div className="mt-6 flex flex-wrap gap-3"><button disabled={busy} className="rounded-xl bg-blue-800 px-5 py-3 font-semibold text-white disabled:opacity-50">{busy ? "處理中…" : mode === "login" ? "登入" : "建立帳號"}</button><button type="button" onClick={onClose} className="rounded-xl bg-stone-100 px-5 py-3 font-semibold">取消</button></div>
      <button type="button" onClick={() => { setMode(mode === "login" ? "register" : "login"); setError(""); }} className="mt-5 text-sm font-semibold text-blue-800 underline">{mode === "login" ? "還沒有帳號？建立帳號" : "已有帳號？返回登入"}</button>
    </form>
  </div>;
}
