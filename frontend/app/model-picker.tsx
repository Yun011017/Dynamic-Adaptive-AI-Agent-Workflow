"use client";
import { useEffect, useState } from "react";

export default function ModelPicker({ base, token, provider, purpose = "text", value, onChange, label }: {base: string; token: string; provider: string; purpose?: string; value: string; onChange: (value: string) => void; label: string}) {
  const [models, setModels] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setModels([]); setError("");
    fetch(`${base.replace(/\/$/, "")}/accounts/me/models?provider=${encodeURIComponent(provider)}&purpose=${purpose}`, {headers: {Authorization: `Bearer ${token}`}, signal: controller.signal})
      .then(async response => { const data = await response.json(); if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "無法取得模型"); return data.models; })
      .then(data => { if (!controller.signal.aborted) setModels(data); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [base, token, provider, purpose, revision]);
  return <div><label className="block text-sm font-semibold">{label}<select required className="input mt-1" value={value} onChange={e => onChange(e.target.value)} disabled={loading}><option value="">{loading ? "載入模型中…" : "請選擇模型"}</option>{value && !models.includes(value) && <option value={value}>{value}（目前設定，未確認可用）</option>}{models.map(id => <option key={id} value={id}>{id}</option>)}</select></label><button type="button" disabled={loading} onClick={() => setRevision(n => n + 1)} className="mt-1 text-xs text-blue-800 underline">重新取得模型</button>{error && <p role="status" className="text-xs text-red-700">{error}</p>}{!loading && !error && !models.length && <p className="text-xs text-stone-600">供應商未回傳符合用途的模型。</p>}</div>;
}
