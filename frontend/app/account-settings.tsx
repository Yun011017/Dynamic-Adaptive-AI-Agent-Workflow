"use client";

import { useEffect, useState } from "react";

const fields = [
  ["google_api_key", "Google Gemini API key"],
  ["openai_api_key", "OpenAI API key"],
  ["anthropic_api_key", "Anthropic API key"],
  ["meta_ig_user_id", "Instagram 專業帳號 ID"],
  ["meta_access_token", "Meta access token"],
  ["google_forms_factory_url", "Google 表單 Apps Script 網址"],
  ["google_forms_factory_secret", "Google 表單服務金鑰"],
] as const;

export default function AccountSettings({ base, token, onClose }: { base: string; token: string; onClose: () => void }) {
  const [status, setStatus] = useState<Record<string, boolean>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [models, setModels] = useState({ agent_provider: "gemini", agent_model: "gemini-3.5-flash-lite", form_provider: "gemini", form_model: "gemini-3.5-flash-lite", image_model: "gemini-3.1-flash-image" });
  const api = `${base.replace(/\/$/, "")}/accounts/me/settings`;
  const unavailable = "目前連線的後端未啟用個人帳號設定。請在連線設定確認後端網址，並重新登入。";

  async function refresh() {
    const response = await fetch(api, { headers: { Authorization: `Bearer ${token}` } });
    if (response.status === 404) throw new Error(unavailable);
    if (!response.ok) throw new Error("無法讀取個人設定，請重新登入。");
    setStatus(await response.json());
  }
  useEffect(() => { refresh().catch((error) => setMessage(error.message)); }, [api, token]);
  useEffect(() => {
    fetch(`${base.replace(/\/$/, "")}/accounts/me/preferences`, { headers: { Authorization: `Bearer ${token}` } })
      .then((response) => { if (response.status === 404) throw new Error(unavailable); if (!response.ok) throw new Error("無法讀取模型設定。"); return response.json(); })
      .then(setModels).catch((error) => setMessage(error.message));
  }, [base, token]);

  async function saveModels(event: React.FormEvent) {
    event.preventDefault(); setBusy("models"); setMessage("");
    try {
      const response = await fetch(`${base.replace(/\/$/, "")}/accounts/me/preferences`, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(models) });
      if (response.status === 404) throw new Error(unavailable);
      if (!response.ok) throw new Error("無法儲存模型設定，請檢查模型名稱。");
      setModels(await response.json()); setMessage("模型設定已儲存。");
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : "操作失敗。"); }
    finally { setBusy(""); }
  }

  async function update(name: string, remove = false) {
    setBusy(name); setMessage("");
    try {
      const response = await fetch(`${api}/${name}`, {
        method: remove ? "DELETE" : "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(remove ? {} : { body: JSON.stringify({ value: values[name] || "" }) }),
      });
      if (!response.ok) {
        if (response.status === 404) throw new Error(unavailable);
        const data = await response.json().catch(() => ({}));
        throw new Error(typeof data.detail === "string" ? data.detail : "無法儲存設定。");
      }
      setValues((previous) => ({ ...previous, [name]: "" }));
      await refresh();
      setMessage(remove ? "已移除設定。" : "已儲存設定。");
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : "操作失敗。"); }
    finally { setBusy(""); }
  }

  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="personal-settings-title">
    <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-white p-7 shadow-xl">
      <h2 id="personal-settings-title" className="text-2xl font-semibold">個人服務設定</h2>
      <p className="mt-2 text-sm leading-6 text-stone-600">只需設定會使用的服務。儲存後不會再次顯示金鑰；輸入新值可更新。</p>
      {message && <p role="status" aria-live="polite" className="sticky top-0 z-10 mt-4 rounded-lg bg-blue-50 px-4 py-3 text-sm text-blue-900">{message}</p>}
      <form onSubmit={saveModels} className="mt-6 space-y-3 rounded-xl bg-stone-50 p-4">
        <h3 className="font-semibold">AI 模型選擇</h3>
        {([ ["agent_provider", "策略與文案供應商"], ["form_provider", "表單供應商"] ] as const).map(([name, label]) => <label key={name} className="block text-sm font-semibold">{label}<select className="input mt-1" value={models[name]} onChange={(event) => setModels((previous) => ({ ...previous, [name]: event.target.value }))}><option value="gemini">Gemini</option><option value="openai">OpenAI</option><option value="claude">Anthropic</option></select></label>)}
        {([ ["agent_model", "策略與文案模型"], ["form_model", "表單模型"], ["image_model", "圖片模型（Gemini）"] ] as const).map(([name, label]) => <label key={name} className="block text-sm font-semibold">{label}<input required maxLength={120} className="input mt-1" value={models[name]} onChange={(event) => setModels((previous) => ({ ...previous, [name]: event.target.value }))} /></label>)}
        <p className="text-xs leading-5 text-stone-600">請填入所選供應商可使用的模型名稱，並在下方設定對應的 API key。</p>
        <button type="submit" disabled={!!busy} className="rounded-lg bg-blue-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">儲存模型設定</button>
      </form>
      <div className="mt-6 space-y-5">{fields.map(([name, label]) => <div key={name} className="border-t border-stone-100 pt-4">
        <label htmlFor={`secret-${name}`} className="text-sm font-semibold">{label}</label><span className="ml-3 text-xs text-stone-500">{status[name] ? "已設定" : "未設定"}</span>
        <input id={`secret-${name}`} className="input mt-2" type="password" autoComplete="off" placeholder={status[name] ? "••••••••" : ""} value={values[name] || ""} onChange={(event) => setValues((previous) => ({ ...previous, [name]: event.target.value }))} />
        <div className="mt-2 flex gap-3"><button type="button" disabled={!!busy || !values[name]?.trim()} onClick={() => update(name)} className="rounded-lg bg-blue-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">儲存</button>{status[name] && <button type="button" disabled={!!busy} onClick={() => update(name, true)} className="rounded-lg px-4 py-2 text-sm font-semibold text-red-700 disabled:opacity-40">移除</button>}</div>
      </div>)}</div>
      <button type="button" onClick={onClose} className="mt-6 rounded-xl bg-stone-100 px-5 py-3 font-semibold">關閉</button>
    </div>
  </div>;
}
