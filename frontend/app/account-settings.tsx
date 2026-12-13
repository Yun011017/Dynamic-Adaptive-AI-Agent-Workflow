"use client";

import { useEffect, useState } from "react";
import AccountSecurity from "./account-security";
import ModelPicker from "./model-picker";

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
  const [helpOpen, setHelpOpen] = useState(false);
  const [scriptFeedback, setScriptFeedback] = useState("");
  const [copyingScript, setCopyingScript] = useState(false);

  async function copyFormScript() {
    setCopyingScript(true);
    setScriptFeedback("");
    try {
      const response = await fetch("/downloads/Code.gs");
      if (!response.ok) throw new Error();
      const script = await response.text();
      if (!script.includes("function doPost(")) throw new Error();
      await navigator.clipboard.writeText(script);
      setScriptFeedback("已複製完整程式碼，請貼到 Apps Script 編輯器，取代原有內容。");
    } catch {
      setScriptFeedback("無法複製，請下載程式碼，開啟檔案後複製全部內容。");
    } finally {
      setCopyingScript(false);
    }
  }
  const [models, setModels] = useState({ agent_provider: "gemini", agent_model: "gemini-3.5-flash-lite", form_provider: "gemini", form_model: "gemini-3.5-flash-lite", image_provider: "gemini", image_model: "gemini-3.1-flash-image" });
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

  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="personal-settings-title" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-white p-7 shadow-xl">
      <div className="flex items-center justify-between gap-4">
        <h2 id="personal-settings-title" className="text-2xl font-semibold">個人服務設定</h2>
        <button type="button" aria-label="查看服務金鑰取得方式" aria-expanded={helpOpen} aria-controls="service-key-help" onClick={() => setHelpOpen(!helpOpen)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-blue-200 bg-blue-50 text-lg font-bold text-blue-800 hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-800">?</button>
      </div>
      <p className="mt-2 text-sm leading-6 text-stone-600">只需設定會使用的服務。儲存後不會再次顯示金鑰；輸入新值可更新。</p>
      {helpOpen && <section id="service-key-help" aria-labelledby="service-key-help-title" className="mt-5 space-y-4 rounded-xl border border-blue-100 bg-blue-50 p-4 text-sm leading-6 text-stone-700">
        <div className="flex items-start justify-between gap-3"><h3 id="service-key-help-title" className="font-semibold text-blue-900">服務金鑰怎麼取得？</h3><button type="button" onClick={() => setHelpOpen(false)} className="shrink-0 text-blue-800 underline">收合說明</button></div>
        <p>只填會使用的服務。模型名稱需搭配所選供應商及帳號可使用的模型；圖片可選 Gemini 或 OpenAI。</p>
        <details><summary className="cursor-pointer font-semibold">Google Gemini API key</summary><p className="mt-2">登入 <a className="text-blue-800 underline" href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">Google AI Studio（另開分頁）</a>，在 API keys 頁面建立金鑰，選擇或建立 Google Cloud 專案，再複製金鑰到 Gemini 欄位。可用模型與額度依專案設定為準。</p></details>
        <details><summary className="cursor-pointer font-semibold">OpenAI API key</summary><p className="mt-2">登入 <a className="text-blue-800 underline" href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer">OpenAI API Platform（另開分頁）</a>，選擇專案，在 API keys 建立 secret key 並複製到 OpenAI 欄位。API 使用額度與 ChatGPT 訂閱分開管理。</p></details>
        <details><summary className="cursor-pointer font-semibold">Anthropic API key</summary><p className="mt-2">依 <a className="text-blue-800 underline" href="https://platform.claude.com/docs/en/get-api-key" target="_blank" rel="noopener noreferrer">Claude 官方金鑰說明（另開分頁）</a> 登入 Console，在 API keys 建立金鑰，複製到 Anthropic 欄位。策略或表單供應商選 Anthropic 時，請搭配可用的 Claude 模型名稱。</p></details>
        <details><summary className="cursor-pointer font-semibold">Instagram 專業帳號 ID 與 Meta access token</summary><div className="mt-2 space-y-2"><p>目前系統使用 Instagram API with Facebook Login。先準備連結 Facebook 粉絲專頁的 Instagram 商業或創作者帳號，再於 <a className="text-blue-800 underline" href="https://developers.facebook.com/" target="_blank" rel="noopener noreferrer">Meta for Developers（另開分頁）</a> 設定應用程式並完成授權。</p><p>依 <a className="text-blue-800 underline" href="https://www.postman.com/meta/instagram/documentation/6yqw8pt/instagram-api" target="_blank" rel="noopener noreferrer">Meta 官方 API 範例（另開分頁）</a> 取得你管理的粉絲專頁及其 Instagram 帳號；將 instagram_business_account.id 填入專業帳號 ID，使用對應帳號且具 instagram_basic、instagram_content_publish 與所需粉專權限的 access token。這裡填的是數字 ID，不是 @帳號、粉專 ID 或 App ID。</p><p>Token 可能到期或被撤銷，失效後需重新授權並更新。若不是應用程式管理者，請向整合管理者取得你有權使用的 ID 與 token。</p></div></details>
        <details><summary className="cursor-pointer font-semibold">Google 表單 Apps Script 網址與服務金鑰</summary><div className="mt-2 space-y-2"><p>這兩項來自本系統的表單建立腳本，不是 Google API key，也不是表單填寫連結。若由團隊管理整合，請向管理者索取這一組設定。</p><p>自行設定時，在 <a className="text-blue-800 underline" href="https://script.google.com/" target="_blank" rel="noopener noreferrer">Apps Script（另開分頁）</a> 建立專案，使用下方按鈕複製完整程式碼，貼到編輯器並取代預設內容。在專案設定的指令碼屬性加入 FACTORY_SECRET（自行產生至少 32 字元的隨機金鑰）與 SPREADSHEET_ID（你有編輯權限的回覆試算表 ID）。</p><div className="flex flex-wrap items-center gap-3 py-2"><button type="button" disabled={copyingScript} onClick={copyFormScript} className="rounded-lg bg-blue-800 px-4 py-2 font-semibold text-white disabled:opacity-50">{copyingScript ? "複製中…" : "複製 Apps Script 程式碼"}</button><a href="/downloads/Code.gs" download="Code.gs" className="text-blue-800 underline">下載程式碼</a></div>{scriptFeedback && <p role="status" aria-live="polite">{scriptFeedback}</p>}<p>依 <a className="text-blue-800 underline" href="https://developers.google.com/apps-script/guides/web" target="_blank" rel="noopener noreferrer">Google 網頁應用程式部署說明（另開分頁）</a> 部署腳本，執行身分選自己，依本系統整合要求開放存取並完成授權。將結尾為 /exec 的部署網址填入 Apps Script 網址，將同一個 FACTORY_SECRET 填入表單服務金鑰。組織政策若禁止此部署方式，請聯絡管理者。</p></div></details>
      </section>}
      {message && <p role="status" aria-live="polite" className="sticky top-0 z-10 mt-4 rounded-lg bg-blue-50 px-4 py-3 text-sm text-blue-900">{message}</p>}
      <form onSubmit={saveModels} className="mt-6 space-y-3 rounded-xl bg-stone-50 p-4">
        <h3 className="font-semibold">AI 模型選擇</h3>
        {([ ["agent_provider", "策略與文案供應商"], ["form_provider", "表單供應商"] ] as const).map(([name, label]) => <label key={name} className="block text-sm font-semibold">{label}<select className="input mt-1" value={models[name]} onChange={(event) => setModels((previous) => ({ ...previous, [name]: event.target.value }))}><option value="gemini">Gemini</option><option value="openai">OpenAI</option><option value="claude">Anthropic</option></select></label>)}
        <label className="block text-sm font-semibold">圖片供應商<select className="input mt-1" value={models.image_provider} onChange={e => setModels(previous => ({...previous, image_provider: e.target.value, image_model: ""}))}><option value="gemini">Gemini</option><option value="openai">OpenAI</option></select></label>
        <ModelPicker base={base} token={token} provider={models.agent_provider} value={models.agent_model} onChange={value => setModels(previous => ({...previous, agent_model: value}))} label="策略與文案模型" />
        <ModelPicker base={base} token={token} provider={models.form_provider} value={models.form_model} onChange={value => setModels(previous => ({...previous, form_model: value}))} label="表單模型" />
        <ModelPicker base={base} token={token} provider={models.image_provider || "gemini"} purpose="image" value={models.image_model} onChange={value => setModels(previous => ({...previous, image_model: value}))} label="圖片模型" />
        <p className="text-xs leading-5 text-stone-600">請先儲存對應供應商的 API key，再重新取得模型。清單來自供應商 API；是否支援工具呼叫或圖片生成仍依模型能力及帳號權限而定。</p>
        <button type="submit" disabled={!!busy} className="rounded-lg bg-blue-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">儲存模型設定</button>
      </form>
      <div className="mt-6 space-y-5">{fields.map(([name, label]) => <div key={name} className="border-t border-stone-100 pt-4">
        <label htmlFor={`secret-${name}`} className="text-sm font-semibold">{label}</label><span className="ml-3 text-xs text-stone-500">{status[name] ? "已設定" : "未設定"}</span>
        <input id={`secret-${name}`} className="input mt-2" type="password" autoComplete="off" placeholder={status[name] ? "••••••••" : ""} value={values[name] || ""} onChange={(event) => setValues((previous) => ({ ...previous, [name]: event.target.value }))} />
        <div className="mt-2 flex gap-3"><button type="button" disabled={!!busy || !values[name]?.trim()} onClick={() => update(name)} className="rounded-lg bg-blue-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">儲存</button>{status[name] && <button type="button" disabled={!!busy} onClick={() => update(name, true)} className="rounded-lg px-4 py-2 text-sm font-semibold text-red-700 disabled:opacity-40">移除</button>}</div>
      </div>)}</div>
      <AccountSecurity base={base} token={token} />
      <button type="button" onClick={onClose} className="mt-6 rounded-xl bg-stone-100 px-5 py-3 font-semibold">關閉</button>
    </div>
  </div>;
}
