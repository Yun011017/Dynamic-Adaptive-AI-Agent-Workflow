"use client";

import { useEffect, useRef, useState } from "react";
import FormBindingPanel from "./form-binding-panel";
import RegistrationManagement from "./registration-management";
import AccountAccess from "./account-access";
import AccountSettings from "./account-settings";
import RefreshLabel from "./refresh-label";

const labels = {
  PENDING: "等待 worker",
  RUNNING: "執行中",
  COMPLETED: "已完成",
  FAILED: "執行失敗",
  DRAFT: "待編修",
  PENDING_REVIEW: "待審核",
  SCHEDULED: "已排程",
  EXECUTING: "發布中",
  SUCCEEDED: "已發布",
  SUPERSEDED: "已由新版取代",
};
const colors = {
  PENDING: "bg-amber-100 text-amber-800",
  RUNNING: "bg-blue-100 text-maker-blue",
  COMPLETED: "bg-emerald-100 text-emerald-800",
  FAILED: "bg-red-100 text-red-800",
  DRAFT: "bg-stone-100 text-stone-700",
  PENDING_REVIEW: "bg-amber-100 text-amber-800",
  SCHEDULED: "bg-orange-100 text-orange-900",
  EXECUTING: "bg-blue-100 text-maker-blue",
  SUCCEEDED: "bg-emerald-100 text-emerald-800",
  SUPERSEDED: "bg-stone-100 text-stone-500",
};
const goalMetrics = [
  { key: "reach", label: "觸及帳號數" },
  { key: "registrations", label: "有效報名人數" },
] as const;
const blank = {
  goal: "",
  context: "",
  signupUrl: "",
  channel: "instagram",
  kpi: { reach: "", registrations: "" },
};
const blankDraft = {
  title: "",
  caption: "",
  hashtags: "",
  imageRequirement: "",
  videoRequirement: "",
  imageUrls: "",
  videoUrls: "",
  scheduledAt: "",
  scheduleRequested: false,
  postFormat: "image_carousel",
};

type Strategy = {
  id: number;
  goal_id: number;
  version: number;
  content: string;
  rationale: string | null;
};

type Goal = {
  id: number;
  title: string;
};

type ContentDraft = {
  id: number;
  execution_id: number;
  status: string;
  draft_version: number;
  external_id?: string | null;
  payload: {
    channel?: "instagram";
    title?: string;
    caption?: string;
    hashtags?: string[];
    image_requirements?: string[];
    video_requirements?: string[];
    image_urls?: string[];
    video_urls?: string[];
    signup_url?: string | null;
    post_format?: "image" | "reel" | "mixed_carousel";
    carousel?: boolean;
    scheduled_at?: string | null;
    schedule_requested?: boolean;
    strategy_id?: number;
    proposal_version?: number;
    external_id?: string | null; // 若後端同時放進 payload，也可選填
    publish_result?: {
      status?: "SUCCEEDED" | "FAILED";
      external_id?: string;
      published_at?: string;
      failed_at?: string;
      message?: string;
    };
  };
};
type DraftAssistantSuggestion = {
  title: string;
  caption: string;
  hashtags: string[];
  image_requirements: string[];
  video_requirements: string[];
};
type DraftAssistantMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  suggestion?: DraftAssistantSuggestion;
};
type ApprovalItem = {
  id: number;
  action_id: number;
  draft_version: number;
  content_hash: string;
  status: string;
  requested_at: string;
  campaign_name?: string | null;
  action_payload?: ContentDraft["payload"] | null;
};

function Pill({ status }) {
  return (
    <span
      className={`inline-flex shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 font-mono text-[11px] font-semibold ${colors[status] || "bg-stone-100"}`}
    >
      {labels[status] || status}
    </span>
  );
}

function formatTaipeiTime(value?: string | null) {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-TW", {
    timeZone: "Asia/Taipei",
  });
}

function InlineTextDiff({ before, after }: { before: string; after: string }) {
  const oldText = Array.from(before);
  const newText = Array.from(after);
  let prefixLength = 0;
  while (
    prefixLength < oldText.length &&
    prefixLength < newText.length &&
    oldText[prefixLength] === newText[prefixLength]
  ) {
    prefixLength += 1;
  }
  let oldSuffix = oldText.length;
  let newSuffix = newText.length;
  while (
    oldSuffix > prefixLength &&
    newSuffix > prefixLength &&
    oldText[oldSuffix - 1] === newText[newSuffix - 1]
  ) {
    oldSuffix -= 1;
    newSuffix -= 1;
  }
  const unchangedStart = oldText.slice(0, prefixLength).join("");
  const removed = oldText.slice(prefixLength, oldSuffix).join("");
  const added = newText.slice(prefixLength, newSuffix).join("");
  const unchangedEnd = oldText.slice(oldSuffix).join("");
  return (
    <p className="mb-0 mt-2 break-all whitespace-pre-wrap text-maker-ink">
      {unchangedStart}
      {removed && <del className="bg-red-100 text-red-800 decoration-red-600">{removed}</del>}
      {added && <ins className="bg-emerald-100 text-emerald-800 no-underline">{added}</ins>}
      {unchangedEnd}
    </p>
  );
}

function Field({ label, children }) {
  return (
    <label className="block text-sm font-semibold">
      {label}
      <span className="mt-1.5 block">{children}</span>
    </label>
  );
}

function InstagramPostPreview({
  accountLabel = "NTUMaker",
  caption,
  hashtags,
  imageUrls,
  videoUrls,
  postFormat,
}: {
  accountLabel?: string;
  caption: string;
  hashtags: string[];
  imageUrls: string[];
  videoUrls: string[];
  postFormat: string;
}) {
  const [unavailableUrls, setUnavailableUrls] = useState<string[]>([]);
  const [currentMediaIndex, setCurrentMediaIndex] = useState(0);
  const swipeStartX = useRef<number | null>(null);
  const publicImageUrls = imageUrls.filter((url) => {
    try {
      return new URL(url).protocol === "https:";
    } catch {
      return false;
    }
  });
  const publicVideoUrls = videoUrls.filter((url) => {
    try {
      return new URL(url).protocol === "https:";
    } catch {
      return false;
    }
  });
  const mediaItems =
    postFormat === "reel"
      ? publicVideoUrls.map((url) => ({ url, type: "video" as const }))
      : [
          ...publicImageUrls.map((url) => ({ url, type: "image" as const })),
          ...publicVideoUrls.map((url) => ({ url, type: "video" as const })),
        ];
  const totalMedia = mediaItems.length;
  const activeMedia = totalMedia
    ? mediaItems[currentMediaIndex % totalMedia]
    : null;
  const isCarousel = postFormat !== "reel" && totalMedia > 1;

  const markUnavailable = (url: string) => {
    setUnavailableUrls((current) =>
      current.includes(url) ? current : [...current, url],
    );
  };
  const changeMedia = (direction: -1 | 1) => {
    if (!totalMedia) return;
    setCurrentMediaIndex(
      (current) => (current + direction + totalMedia) % totalMedia,
    );
  };
  const finishSwipe = (clientX: number) => {
    if (swipeStartX.current === null) return;
    const distance = clientX - swipeStartX.current;
    swipeStartX.current = null;
    if (Math.abs(distance) >= 40) changeMedia(distance > 0 ? -1 : 1);
  };

  return (
    <section className="mt-1" aria-label="Instagram 貼文預覽">
      <article className="mx-auto max-w-md overflow-hidden rounded-xl border border-maker-line bg-white shadow-sm">
        <div
          className="relative touch-pan-y"
          onPointerDown={(event) => {
            swipeStartX.current = event.clientX;
          }}
          onPointerUp={(event) => finishSwipe(event.clientX)}
          onPointerCancel={() => {
            swipeStartX.current = null;
          }}
        >
          {activeMedia && !unavailableUrls.includes(activeMedia.url) ? (
            activeMedia.type === "video" ? (
              <video
                src={activeMedia.url}
                className={`${postFormat === "reel" ? "aspect-[9/16]" : "aspect-[4/5]"} w-full bg-black object-contain`}
                controls
                preload="metadata"
                aria-label="貼文影片預覽"
                onError={() => markUnavailable(activeMedia.url)}
              />
            ) : (
              <img
                src={activeMedia.url}
                alt="貼文圖片預覽"
                className="aspect-[4/5] w-full object-cover"
                loading="lazy"
                onError={() => markUnavailable(activeMedia.url)}
              />
            )
          ) : (
            <div
              className="flex aspect-[4/5] items-center justify-center bg-stone-100 px-6 text-center text-sm text-maker-muted"
              role="status"
            >
              {activeMedia
                ? "此素材無法預覽，請確認網址可公開開啟。"
                : "填入公開圖片或影片網址後，會在這裡顯示貼文預覽。"}
            </div>
          )}
          {isCarousel && (
            <>
              <button
                type="button"
                onClick={() => changeMedia(-1)}
                aria-label="查看上一個素材"
                title="上一張"
                className="absolute left-3 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-black/60 text-2xl text-white transition hover:bg-black/80 focus:outline-none focus:ring-2 focus:ring-maker-blue"
              >
                ‹
              </button>
              <button
                type="button"
                onClick={() => changeMedia(1)}
                aria-label="查看下一個素材"
                title="下一張"
                className="absolute right-3 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-black/60 text-2xl text-white transition hover:bg-black/80 focus:outline-none focus:ring-2 focus:ring-maker-blue"
              >
                ›
              </button>
              <span className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-2.5 py-1 text-xs font-semibold text-white">
                {(currentMediaIndex % totalMedia) + 1} / {totalMedia}
              </span>
            </>
          )}
        </div>
        <div className="space-y-2 p-4">
          <p className="m-0 break-words text-sm font-semibold text-maker-ink">{accountLabel}</p>
          <p className="m-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm leading-6 text-maker-ink">
            {caption.trim() || "貼文文案會顯示在這裡。"}
          </p>
          {hashtags.length > 0 && (
            <p className="m-0 text-sm text-maker-blue">
              {hashtags.map((tag) => `#${tag}`).join(" ")}
            </p>
          )}
        </div>
      </article>
    </section>
  );
}

function proposalVersion(draft: Pick<ContentDraft, "draft_version"> & {
  payload?: ContentDraft["payload"] | null;
}) {
  const major = draft.payload?.proposal_version;
  if (!major) return `舊資料 v${draft.draft_version}`;
  return `v${major}.${draft.draft_version}`;
}

function ApprovalPostDetails({ request, accountLabel }: { request: ApprovalItem; accountLabel?: string }) {
  const payload = request.action_payload;
  const scheduledAt = payload?.scheduled_at;
  const version = proposalVersion({ draft_version: request.draft_version, payload });
  const requirements = [
    { label: "圖片素材需求", items: payload?.image_requirements },
    { label: "影片素材需求", items: payload?.video_requirements },
  ];

  return (
    <details className="group">
      <summary className="cursor-pointer rounded-md text-sm text-maker-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-maker-blue">
        <span className="break-words text-base font-semibold">
          {request.campaign_name || "未命名活動"} · {payload?.title || "未命名貼文"} · {version}
        </span>
        <span className="ml-2 text-xs text-maker-muted group-open:hidden">查看詳情</span>
      </summary>
      <div className="mt-3 space-y-4 border-t border-stone-200 pt-3 text-sm">
        <div>
          <h3 className="m-0 text-sm font-semibold">已排定的發布時間</h3>
          <p className="mb-0 mt-1 text-maker-muted">
            {scheduledAt ? (
              <time dateTime={scheduledAt}>
                {new Date(scheduledAt).toLocaleString("zh-TW", {
                  timeZone: "Asia/Taipei",
                  timeZoneName: "short",
                })}
              </time>
            ) : "未設定"}
          </p>
        </div>
        {requirements.map(({ label, items }) => (
          <div key={label}>
            <h3 className="m-0 text-sm font-semibold">{label}</h3>
            {items?.length ? (
              <ul className="mb-0 mt-1 list-disc space-y-1 break-words pl-5 text-maker-muted">
                {items.map((item, index) => <li key={index}>{item}</li>)}
              </ul>
            ) : (
              <p className="mb-0 mt-1 text-maker-muted">未填寫</p>
            )}
          </div>
        ))}
        <div className="break-words">
          <h3 className="mb-2 mt-0 text-sm font-semibold">完整文案與素材預覽</h3>
          <InstagramPostPreview
            accountLabel={accountLabel}
            caption={payload?.caption || ""}
            hashtags={payload?.hashtags || []}
            imageUrls={payload?.image_urls || []}
            videoUrls={payload?.video_urls || []}
            postFormat={payload?.post_format || "image"}
          />
        </div>
      </div>
    </details>
  );
}

export default function Dashboard() {
  const [workspaceView, setWorkspaceView] = useState<"marketing" | "registrations">("marketing");
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);

  const fallback =
    process.env.NEXT_PUBLIC_API_BASE_URL || "http://127.0.0.1:8000";
  const [base, setBase] = useState(fallback);
  const [key, setKey] = useState("");
  const [accountName, setAccountName] = useState("");
  const [accountAccessOpen, setAccountAccessOpen] = useState(false);
  const [accountSettingsOpen, setAccountSettingsOpen] = useState(false);
  const [runs, setRuns] = useState([]);
  const [strategies, setStrategies] = useState<Strategy[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [drafts, setDrafts] = useState<ContentDraft[]>([]);
  const [scheduledDrafts, setScheduledDrafts] = useState<ContentDraft[]>([]);
  const [publicationDrafts, setPublicationDrafts] = useState<ContentDraft[]>([]);
  const [selectedStrategy, setSelectedStrategy] = useState<number | null>(null);
  const [draftForm, setDraftForm] = useState(blankDraft);
  const [editingDraft, setEditingDraft] = useState<ContentDraft | null>(null);
  const [assistantMessages, setAssistantMessages] = useState<DraftAssistantMessage[]>([]);
  const [assistantInput, setAssistantInput] = useState("");
  const [assistantSending, setAssistantSending] = useState(false);
  const [assistantError, setAssistantError] = useState("");
  const [assistantUndoForms, setAssistantUndoForms] = useState<typeof blankDraft[]>([]);
  const [draftSaving, setDraftSaving] = useState(false);
  const [scheduleUpdatingId, setScheduleUpdatingId] = useState<number | null>(null);
  const [mediaUploading, setMediaUploading] = useState<"image" | "video" | null>(null);
  const [mediaUploadError, setMediaUploadError] = useState<{
    mediaType: "image" | "video";
    message: string;
  } | null>(null);
  const [signupUrlError, setSignupUrlError] = useState("");
  const [draftRefreshing, setDraftRefreshing] = useState(false);
  const [workSubmitting, setWorkSubmitting] = useState(false);
  const [historyRefreshing, setHistoryRefreshing] = useState(false);
  const [publicationRefreshing, setPublicationRefreshing] = useState(false);
  const [runOpeningId, setRunOpeningId] = useState<string | null>(null);
  const [runDeletingId, setRunDeletingId] = useState<string | null>(null);
  const [draftGenerationRun, setDraftGenerationRun] = useState<string | null>(
    null,
  );
  const [draftGenerating, setDraftGenerating] = useState(false);
  const [imagePrompt, setImagePrompt] = useState("");
  const [imageSubmitting, setImageSubmitting] = useState(false);
  const imageContextRef = useRef("");
  imageContextRef.current = `${selectedStrategy}:${editingDraft?.id ?? "new"}`;
  const [imageRun, setImageRun] = useState<{ id: string; strategy: number; draft: number | null } | null>(null);
  const [imageCandidate, setImageCandidate] = useState<string | null>(null);
  const [imageError, setImageError] = useState("");
  const [reviewSubmittingId, setReviewSubmittingId] = useState<number | null>(
    null,
  );
  const [approvalProcessingId, setApprovalProcessingId] = useState<
    number | null
  >(null);
  const [feedback, setFeedback] = useState("");
  const [selected, setSelected] = useState(null);
  const [form, setForm] = useState(blank);
  const [showForm, setShowForm] = useState(true);
  const [settings, setSettings] = useState(false);
  const [error, setError] = useState("");
  const [connection, setConnection] = useState(false);
  const resultRef = useRef(null);
  const finished = useRef(new Set());
  const assistantConversationRef = useRef<HTMLDivElement | null>(null);
  const suggestionChangesRef = useRef<HTMLDivElement | null>(null);
  const normal = () => base.trim().replace(/\/$/, "");
  useEffect(() => {
    const panel = assistantConversationRef.current;
    if (panel) {
      panel.scrollTo({ top: panel.scrollHeight, behavior: "smooth" });
    }
  }, [assistantMessages]);
  useEffect(() => {
    const panel = suggestionChangesRef.current;
    if (panel) {
      panel.scrollTo({ top: panel.scrollHeight, behavior: "smooth" });
    }
  }, [assistantMessages]);
  const call = async (path, options = {}) => {
    if (!key) throw new Error("請先設定 Development API key。");
    const response = await fetch(`${normal()}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = Array.isArray(body.detail)
        ? body.detail.map((item) => item.msg || "資料格式不正確").join("；")
        : body.detail;
      throw new Error(detail || body.error?.message || "後端請求失敗。");
    }
    return body;
  };
  const loadHistory = async () => {
    const [values, strategyValues, goalValues] = await Promise.all([
      call("/agent/runs"),
      call("/strategies"),
      call("/goals"),
    ]);
    setRuns(values);
    setStrategies(strategyValues);
    setGoals(goalValues);
    setSelectedStrategy(
      (selected) => selected ?? strategyValues[0]?.id ?? null,
    );
    setConnection(true);
    return strategyValues;
  };
  const latestStrategyId = (strategyId, values = strategies) => {
    const strategy = values.find((item) => item.id === strategyId);
    if (!strategy) return strategyId;
    return (
      values
        .filter((item) => item.goal_id === strategy.goal_id)
        .sort((a, b) => b.version - a.version || b.id - a.id)[0]?.id ??
      strategyId
    );
  };
  const loadScheduledDrafts = async () => {
    if (!key) {
      setScheduledDrafts([]);
      return;
    }
    const scheduled = (await call(
      "/content-drafts/scheduled",
    )) as ContentDraft[];
    // 排程頁面應以真正的發布先後呈現，而不是草稿建立先後。
    // 舊資料可能沒有時間，保留在清單最後方便補齊。
    scheduled.sort((a, b) => {
      const aTime = a.payload.scheduled_at
        ? new Date(a.payload.scheduled_at).getTime()
        : Number.POSITIVE_INFINITY;
      const bTime = b.payload.scheduled_at
        ? new Date(b.payload.scheduled_at).getTime()
        : Number.POSITIVE_INFINITY;
      return aTime - bTime;
    });
    setScheduledDrafts(scheduled);
  };
  const loadPublicationHistory = async () => {
    if (!key) {
      setPublicationDrafts([]);
      return;
    }
    const published = (await call(
      "/content-drafts/publication-history",
    )) as ContentDraft[];
    setPublicationDrafts(published);
  };
  const refreshPublicationHistory = async () => {
    setPublicationRefreshing(true);
    try {
      await loadPublicationHistory();
      setFeedback("發布紀錄已更新。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "無法更新發布紀錄。");
    } finally {
      setPublicationRefreshing(false);
    }
  };
  const refreshDrafts = async (showFeedback = false) => {
    if (!selectedStrategy) return;
    setDraftRefreshing(true);
    try {
      const items = await call(
        `/strategies/${selectedStrategy}/content-drafts`,
      );
      setDrafts(items);
      if (showFeedback) setFeedback("內容提案已更新。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "無法更新內容提案。");
    } finally {
      setDraftRefreshing(false);
    }
  };
  const refreshHistory = async (showFeedback = false) => {
    setHistoryRefreshing(true);
    try {
      await loadHistory();
      if (showFeedback) setFeedback("策略工作紀錄已更新。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "無法更新歷史紀錄。");
    } finally {
      setHistoryRefreshing(false);
    }
  };
  useEffect(() => {
    const savedBase = sessionStorage.getItem("agentApiBase"),
      savedKey = sessionStorage.getItem("agentApiKey");
    if (savedBase) setBase(savedBase);
    if (savedKey) setKey(savedKey);
    setAccountName(sessionStorage.getItem("agentAccountName") || "");
  }, []);
  useEffect(() => {
    if (key) loadHistory().catch(() => setConnection(false));
  }, [key, base]);
  useEffect(() => {
    const active = runs.filter((run) =>
      ["PENDING", "RUNNING"].includes(run.status),
    );
    if (!active.length || !key) return;
    const timer = setInterval(async () => {
      try {
        const values = await Promise.all(
          active.map((run) => call(`/agent/runs/${run.run_id}`)),
        );
        setRuns((all) =>
          all.map(
            (run) => values.find((value) => value.run_id === run.run_id) || run,
          ),
        );
        setConnection(true);
      } catch {
        setConnection(false);
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [runs, key, base]);
  useEffect(() => {
    setImageRun(null);
    setImageCandidate(null);
    setImageError("");
  }, [selectedStrategy, editingDraft?.id]);
  useEffect(() => {
    if (!imageRun) return;
    const run = runs.find((item) => item.run_id === imageRun.id);
    if (run?.status === "COMPLETED") {
      if (run.output_payload?.image_url) setImageCandidate(run.output_payload.image_url);
      else setImageError("圖片工作完成，但沒有收到圖片，請重試。");
      setImageRun(null);
    } else if (run?.status === "FAILED") {
      const imageErrors: Record<string, string> = {
        IMAGE_QUOTA_EXCEEDED: "圖片生成額度或請求次數已達限制，請確認圖片供應商的額度後再試。",
        AGENT_MODEL_NOT_FOUND: "無法存取所選圖片模型：請到個人 API 設定重新取得模型清單，確認模型名稱與此 API key 的使用權限。",
        AGENT_PROVIDER_AUTH_FAILED: "圖片供應商的 API key 無效，請更新個人 API 設定。",
        AGENT_PROVIDER_FORBIDDEN: "圖片模型存取被拒絕，請確認 API key 與模型權限。",
        AGENT_PROVIDER_RATE_LIMITED: "圖片供應商的速率或配額已達限制，請確認用量後重試。",
        AGENT_TIMEOUT: "圖片生成請求逾時，請稍後再試。",
      };
      setImageError(imageErrors[run.error_code] || (run.error_code?.startsWith("PERSONAL_") && run.error_message ? `圖片生成失敗：${run.error_message}` : "圖片生成失敗，請確認圖片模型與素材儲存設定後重試。"));
      setImageRun(null);
    }
  }, [runs, imageRun]);
  useEffect(() => {
    if (!key || !selectedStrategy) {
      setDrafts([]);
      return;
    }
    refreshDrafts();
  }, [selectedStrategy, key, base]);
  useEffect(() => {
    loadScheduledDrafts().catch(() => setScheduledDrafts([]));
  }, [key, base]);
  useEffect(() => {
    loadPublicationHistory().catch(() => setPublicationDrafts([]));
  }, [key, base]);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 5_000);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  useEffect(() => {
    if (!draftGenerationRun || !selectedStrategy) return;
    const run = runs.find((item) => item.run_id === draftGenerationRun);
    if (run?.status === "COMPLETED") {
      call(`/strategies/${selectedStrategy}/content-drafts`)
        .then(setDrafts)
        .catch(() => setError("草稿已產生，但無法更新草稿清單。"));
      setDraftGenerating(false);
      setDraftGenerationRun(null);
      setFeedback("內容提案已由 Agent 產生，可補齊素材後送交人工審核。");
    }
    if (run?.status === "FAILED") {
      setDraftGenerating(false);
      setDraftGenerationRun(null);
      setError(run.error_message ? `內容草稿產生失敗：${run.error_message}` : "內容草稿產生失敗，請檢查 worker 後再重試。");
    }
  }, [runs, draftGenerationRun, selectedStrategy, key, base]);
  useEffect(() => {
    const run = runs.find((item) => item.run_id === selected);
    if (
      run &&
      ["COMPLETED", "FAILED"].includes(run.status) &&
      !finished.current.has(run.run_id)
    ) {
      finished.current.add(run.run_id);
      resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      loadHistory().catch(() =>
        setError("Strategy 已完成，但無法更新策略清單。"),
      );
    }
  }, [runs, selected]);
  async function save(event) {
    event.preventDefault();
    setError("");
    try {
      const response = await fetch(`${normal()}/health`);
      if (!response.ok) throw new Error();
      sessionStorage.setItem("agentApiBase", normal());
      sessionStorage.setItem("agentApiKey", key);
      sessionStorage.removeItem("agentAccountName");
      window.location.reload();
    } catch {
      setError("無法連線後端，請確認 FastAPI URL。 ");
    }
  }
  async function submit(event) {
    event.preventDefault();
    if (!form.goal.trim()) return setError("請填寫活動目標。");
    const signupUrl = form.signupUrl.trim();
    if (signupUrl) {
      try {
        const parsed = new URL(signupUrl);
        if (parsed.protocol !== "https:" || !parsed.hostname) throw new Error();
      } catch {
        setSignupUrlError("請填寫可公開開啟的 HTTPS 報名網址。");
        return;
      }
    }
    const kpiDefinition: Record<string, number> = {};
    for (const { key, label } of goalMetrics) {
      const input = form.kpi[key].trim();
      if (!input) continue;
      const value = Number(input);
      if (!Number.isSafeInteger(value) || value < 0) {
        return setError(`${label}目標請填寫非負整數。`);
      }
      kpiDefinition[key] = value;
    }
    setWorkSubmitting(true);
    setError("");
    try {
      const goal = await call("/goals", {
        method: "POST",
        body: JSON.stringify({
          title: form.goal.trim(),
          description: form.context.trim() || null,
          kpi_definition: kpiDefinition,
          constraints: {
            channel: form.channel,
            ...(signupUrl ? { signup_url: signupUrl } : {}),
          },
        }),
      });
      const run = await call("/agent/runs", {
        method: "POST",
        body: JSON.stringify({
          goal_id: goal.id,
          goal: form.goal.trim(),
          context: form.context.trim(),
          constraints: {
            channel: form.channel,
            ...(signupUrl ? { signup_url: signupUrl } : {}),
          },
        }),
      });
      setRuns((all) => [run, ...all]);
      setSelected(run.run_id);
      setForm(blank);
      setShowForm(false);
      setFeedback("Agent 工作已建立，正在產生 Strategy。");
    } catch (cause) {
      setError(cause.message);
    } finally {
      setWorkSubmitting(false);
    }
  }
  async function openRun(run) {
    setRunOpeningId(run.run_id);
    setSelected(run.run_id);
    resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      const strategyId = await ensureStrategyForRun(run);
      if (typeof strategyId === "number") {
        // A newly completed regeneration may not be in the selector's previous
        // list yet. Refresh before setting its value so the native select can
        // render Strategy v2 instead of falling back to the first option.
        const refreshedStrategies = await loadHistory();
        setSelectedStrategy(latestStrategyId(strategyId, refreshedStrategies));
        setEditingDraft(null);
        setDraftForm(blankDraft);
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "無法開啟策略工作紀錄。",
      );
    } finally {
      setRunOpeningId(null);
    }
  }
  function strategyIdForRun(run) {
    const directId = run.output_payload?.strategy_id;
    if (typeof directId === "number") return directId;

    // Some earlier saved runs predate strategy_id in output_payload. Recover
    // their persisted Strategy through the same Goal and saved version.
    const goalId =
      run.goal_id ??
      run.input_payload?.goal_id ??
      goals.find((goal) => goal.title === run.input_payload?.goal)?.id;
    if (typeof goalId !== "number") return null;
    const version = run.output_payload?.strategy_version;
    const matches = strategies
      .filter((strategy) => strategy.goal_id === goalId)
      .sort((a, b) => b.version - a.version || b.id - a.id);
    return (
      (typeof version === "number"
        ? matches.find((strategy) => strategy.version === version)
        : matches[0]
      )?.id ?? null
    );
  }
  async function ensureStrategyForRun(run) {
    let strategyId = strategyIdForRun(run);
    try {
      if (!strategyId) {
        const savedRun = await call(`/agent/runs/${run.run_id}/strategies`, {
          method: "POST",
        });
        strategyId = savedRun.output_payload?.strategy_id;
        if (typeof strategyId !== "number") {
          throw new Error("無法建立此紀錄對應的 Strategy。");
        }
        setRuns((all) =>
          all.map((item) =>
            item.run_id === savedRun.run_id ? savedRun : item,
          ),
        );
        await loadHistory();
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "無法保存舊的 Strategy 紀錄。",
      );
      return null;
    }
    return strategyId;
  }
  async function startContentProposal(run) {
    setError("");
    const strategyId = await ensureStrategyForRun(run);
    if (!strategyId) return;
    const refreshedStrategies = await loadHistory();
    setSelectedStrategy(latestStrategyId(strategyId, refreshedStrategies));
    setEditingDraft(null);
    setDraftForm(blankDraft);
    requestAnimationFrame(() => {
      document.getElementById("content-drafts")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
  }
  async function regenerateStrategy(run) {
    const payload = run?.input_payload;
    const goalId = run?.goal_id ?? payload?.goal_id;
    if (!goalId) return setError("這筆工作沒有可沿用的活動目標。");
    setError("");
    try {
      const nextRun = await call("/agent/runs", {
        method: "POST",
        body: JSON.stringify({
          goal_id: goalId,
          goal: payload.goal,
          context: payload.context || "",
          constraints: payload.constraints || {},
          data_source: payload.data_source || "neon_form_summary",
        }),
      });
      setRuns((all) => [nextRun, ...all]);
      setSelected(nextRun.run_id);
      setSelectedStrategy(null);
      setDrafts([]);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "無法重新產生 Strategy。",
      );
    }
  }
  async function deleteStrategyRun(run) {
    if (
      !window.confirm(
        "確定刪除這筆策略工作紀錄嗎？已保存的 Strategy、內容提案與排程不會受影響。",
      )
    ) {
      return;
    }
    setRunDeletingId(run.run_id);
    setError("");
    try {
      await call(`/agent/runs/${run.run_id}`, { method: "DELETE" });
      setRuns((all) => all.filter((item) => item.run_id !== run.run_id));
      if (selected === run.run_id) setSelected(null);
      setFeedback("策略工作紀錄已刪除。");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "無法刪除策略工作紀錄。",
      );
    } finally {
      setRunDeletingId(null);
    }
  }
  async function saveDraft() {
    if (!selectedStrategy) return setError("請先選擇一筆 Strategy。");
    if (!draftForm.title.trim()) return setError("請填寫提案名稱。");
    if (!draftForm.caption.trim()) return setError("請填寫貼文文案。");
    if (uniqueDraftImageUrls.length !== draftImageUrls.length) {
      return setError("圖片網址不可重複，請填寫不同的公開 HTTPS 圖片網址。");
    }
    if (draftForm.postFormat === "image_carousel" && draftImageUrls.length === 1) {
      return setError("目前選擇多張圖片輪播，但只有一張圖片。請改選「單張圖片貼文」，或再加入至少一張不同圖片，才能建立新版本。");
    }
    setDraftSaving(true);
    setError("");
    const saveController = new AbortController();
    const saveTimeout = window.setTimeout(() => saveController.abort(), 30_000);
    try {
      const path = editingDraft
        ? `/content-drafts/${editingDraft.id}/versions`
        : `/strategies/${selectedStrategy}/content-drafts`;
      const draft = await call(path, {
        method: "POST",
        signal: saveController.signal,
        body: JSON.stringify({
          channel: "instagram",
          title: draftForm.title.trim(),
          caption: draftForm.caption.trim(),
          hashtags: draftForm.hashtags.split(/[\s,，]+/).filter(Boolean),
          post_format:
            draftForm.postFormat === "reel"
              ? "reel"
              : draftForm.postFormat === "mixed_carousel"
                ? "mixed_carousel"
                : "image",
          image_requirements: draftForm.imageRequirement
            .split("\n")
            .filter((value) => value.trim()),
          video_requirements: draftForm.videoRequirement
            .split("\n")
            .filter((value) => value.trim()),
          image_urls: draftForm.imageUrls
            .split("\n")
            .filter((value) => value.trim()),
          video_urls: draftForm.videoUrls
            .split("\n")
            .filter((value) => value.trim()),
          carousel:
            draftForm.postFormat === "image_carousel" ||
            draftForm.postFormat === "mixed_carousel",
          scheduled_at: draftForm.scheduledAt
            ? new Date(draftForm.scheduledAt).toISOString()
            : null,
          schedule_requested: false,
        }),
      });
      if (editingDraft) {
        setEditingDraft(draft);
        setDraftForm((form) => ({ ...form, scheduleRequested: false }));
      } else {
        setDrafts((all) => [
          draft,
          ...all.filter((item) => item.id !== draft.id),
        ]);
        setDraftForm(blankDraft);
      }
      // 建立新版本時，後端會將同一提案下所有舊的可操作版本都標為
      // SUPERSEDED；從歷史版本回復時不可只在前端更新目前那一張卡片。
      refreshDrafts().catch(() => setError("提案已儲存，但清單更新失敗，請按重新整理查看；不要重複建立版本。"));
      loadScheduledDrafts().catch(() => setScheduledDrafts([]));
      setFeedback(
        editingDraft ? "已建立新的內容提案版本。" : "內容提案已儲存。",
      );
    } catch (cause) {
      setError(saveController.signal.aborted ? "儲存等待超過 30 秒，結果尚未確認。請先重新整理提案清單，確認是否已有新版本，再決定是否重試。" : cause instanceof Error ? cause.message : "無法建立內容草稿。");
    } finally {
      window.clearTimeout(saveTimeout);
      setDraftSaving(false);
    }
  }
  async function updateApprovedSchedule() {
    if (!editingDraft || editingDraft.status !== "SCHEDULED") return;
    if (!draftForm.scheduledAt || new Date(draftForm.scheduledAt).getTime() <= Date.now()) {
      setError("請選擇晚於目前時間的發布時間。");
      return;
    }
    setScheduleUpdatingId(editingDraft.id);
    setError("");
    try {
      const updated = await call(`/content-drafts/${editingDraft.id}/schedule`, {
        method: "PATCH",
        body: JSON.stringify({ scheduled_at: new Date(draftForm.scheduledAt).toISOString() }),
      });
      setDrafts((all) => all.map((draft) => draft.id === updated.id ? updated : draft));
      loadScheduledDrafts().catch(() =>
        setScheduledDrafts((all) =>
          all.map((draft) => draft.id === updated.id ? updated : draft),
        ),
      );
      beginRevision(updated);
      setFeedback("已更新發布時間；文案與素材維持原核准版本，無須重新送審。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "無法更新發布時間。");
    } finally {
      setScheduleUpdatingId(null);
    }
  }
  async function uploadMedia(mediaType: "image" | "video", file: File) {
    if (!key) {
      return setMediaUploadError({ mediaType, message: "請先設定 Development API key。" });
    }
    if (!file.type) {
      return setMediaUploadError({ mediaType, message: "無法辨識素材格式，請選擇 JPG、PNG、WebP、MP4 或 MOV 檔案。" });
    }
    const normalizedContentType =
      file.type === "image/jpg" || file.type === "image/pjpeg"
        ? "image/jpeg"
        : file.type === "video/x-m4v"
          ? "video/mp4"
          : file.type;
    setMediaUploading(mediaType);
    setMediaUploadError(null);
    setError("");
    try {
      const presignResponse = await fetch(`${normal()}/media/uploads/presign`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          media_type: mediaType,
          filename: file.name,
          content_type: normalizedContentType,
          size_bytes: file.size,
        }),
      });
      const presign = await presignResponse.json().catch(() => ({}));
      if (!presignResponse.ok) throw new Error(presign.detail || presign.error?.message || "無法建立素材上傳連結。");
      const directData = new FormData();
      Object.entries(presign.fields || {}).forEach(([name, value]) => directData.append(name, String(value)));
      directData.append("file", file);
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 45_000);
      let directSucceeded = false;
      try {
        const r2Response = await fetch(presign.upload_url, {
          method: "POST",
          body: directData,
          signal: controller.signal,
        });
        directSucceeded = r2Response.ok;
      } catch {
        directSucceeded = false;
      } finally {
        window.clearTimeout(timeout);
      }
      let body: { url?: string; detail?: string; error?: { message?: string } };
      if (directSucceeded) {
        const completeResponse = await fetch(`${normal()}/media/uploads/${presign.asset_id}/complete`, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}` },
        });
        body = await completeResponse.json().catch(() => ({}));
        if (!completeResponse.ok) throw new Error(body.detail || body.error?.message || "素材驗證失敗。");
      } else {
        const fallbackData = new FormData();
        fallbackData.append("file", file);
        const fallbackResponse = await fetch(`${normal()}/media/uploads?media_type=${mediaType}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}` },
          body: fallbackData,
        });
        body = await fallbackResponse.json().catch(() => ({}));
        if (!fallbackResponse.ok) {
          throw new Error(body.detail || body.error?.message || "素材未能上傳至 R2，請確認網路或 R2 直傳設定後再試。");
        }
        setFeedback(`${mediaType === "image" ? "圖片" : "影片"}已透過備援上傳至 Cloudflare R2，並加入素材網址。請記得建立新版本保存內容提案。`);
      }
      const field = mediaType === "image" ? "imageUrls" : "videoUrls";
      setDraftForm((current) => ({
        ...current,
        [field]: current[field].trim() ? `${current[field].trim()}\n${body.url}` : body.url,
      }));
      if (directSucceeded) {
        setFeedback(`${mediaType === "image" ? "圖片" : "影片"}已上傳至 Cloudflare R2，並加入素材網址。請記得建立新版本保存內容提案。`);
      }
    } catch (cause) {
      setMediaUploadError({
        mediaType,
        message: cause instanceof Error ? cause.message : "素材上傳失敗。",
      });
    } finally {
      setMediaUploading(null);
    }
  }
  async function generateImage() {
    if (!selectedStrategy || !imagePrompt.trim()) {
      setImageError("請先選擇 Strategy 並輸入圖片方向。");
      return;
    }
    setImageError("");
    setImageSubmitting(true);
    const context = imageContextRef.current;
    try {
      const strategy = selectedStrategy;
      const draft = editingDraft?.id ?? null;
      const run = await call(`/strategies/${strategy}/image-generation-runs`, {
        method: "POST",
        body: JSON.stringify({ prompt: imagePrompt, caption: draftForm.caption, image_requirements: draftForm.imageRequirement }),
      });
      if (context !== imageContextRef.current) return;
      setImageCandidate(null);
      setImageRun({ id: run.run_id, strategy, draft });
      setRuns((all) => [run, ...all]);
    } catch (cause) {
      if (context === imageContextRef.current) setImageError(cause instanceof Error ? cause.message : "無法建立圖片生成工作。");
    } finally {
      setImageSubmitting(false);
    }
  }
  function useGeneratedImage() {
    if (!imageCandidate) return;
    if (draftForm.postFormat === "image" && draftForm.imageUrls.trim() && !window.confirm("目前已有圖片，確定替換為這張生成圖片嗎？")) return;
    setDraftForm((current) => ({ ...current, imageUrls: current.postFormat === "image" ? imageCandidate : [current.imageUrls.trim(), imageCandidate].filter(Boolean).join("\n") }));
    setImageCandidate(null);
    setFeedback("圖片已加入草稿，請儲存內容提案。");
  }
  async function generateDraft() {
    if (!selectedStrategy) return setError("請先選擇一筆 Strategy。");
    setDraftGenerating(true);
    setError("");
    try {
      const run = await call(
        `/strategies/${selectedStrategy}/content-draft-runs`,
        {
          method: "POST",
          body: JSON.stringify({
            channel: "instagram",
            content_format:
              draftForm.postFormat === "reel"
                ? "reel"
                : draftForm.postFormat === "mixed_carousel"
                  ? "mixed_carousel"
                  : draftForm.postFormat === "image_carousel"
                    ? "carousel"
                    : "single",
            scheduled_at: draftForm.scheduledAt
              ? new Date(draftForm.scheduledAt).toISOString()
              : null,
            schedule_requested: false,
          }),
        },
      );
      setRuns((all) => [run, ...all]);
      setDraftGenerationRun(run.run_id);
      setFeedback("Agent 正在產生內容提案，完成後會自動更新在右側清單。");
    } catch (cause) {
      setDraftGenerating(false);
      setError(
        cause instanceof Error ? cause.message : "無法建立內容草稿工作。",
      );
    }
  }
  async function askDraftAssistant() {
    if (!editingDraft) {
      setAssistantError("請先從上方內容提案選擇一則貼文。");
      return;
    }
    const message = assistantInput.trim();
    if (!message) {
      setAssistantError("請輸入希望 Agent 如何修改貼文。");
      return;
    }
    if (editingDraft.status === "SUCCEEDED" || editingDraft.status === "EXECUTING") {
      setAssistantError("此貼文已發布或正在發布，只能查看，不能再建立修改建議。");
      return;
    }
    const userMessage: DraftAssistantMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      text: message,
    };
    setAssistantMessages((messages) => [...messages, userMessage]);
    setAssistantInput("");
    setAssistantSending(true);
    setAssistantError("");
    try {
      const result = (await call(`/content-drafts/${editingDraft.id}/assistant`, {
        method: "POST",
        body: JSON.stringify({
          message,
          current_content: {
            title: draftForm.title,
            caption: draftForm.caption,
            hashtags: draftForm.hashtags.split(/[\s,，]+/).filter(Boolean),
            image_requirements: draftForm.imageRequirement.split("\n").filter((value) => value.trim()),
            video_requirements: draftForm.videoRequirement.split("\n").filter((value) => value.trim()),
          },
        }),
      })) as { reply: string; suggestion: DraftAssistantSuggestion };
      setAssistantMessages((messages) => [
        ...messages,
        {
          id: `assistant-${Date.now()}`,
          role: "assistant",
          text: result.reply,
          suggestion: result.suggestion,
        },
      ]);
    } catch (cause) {
      setAssistantError(cause instanceof Error ? cause.message : "Agent 暫時無法編修貼文。");
    } finally {
      setAssistantSending(false);
    }
  }
  function applyAssistantSuggestion(suggestion: DraftAssistantSuggestion) {
    setAssistantUndoForms((history) => [...history, draftForm]);
    setDraftForm((form) => ({
      ...form,
      title: suggestion.title,
      caption: suggestion.caption,
      hashtags: suggestion.hashtags.join(", "),
      imageRequirement: suggestion.image_requirements.join("\n"),
      videoRequirement: suggestion.video_requirements.join("\n"),
    }));
    setFeedback("Agent 建議已帶回內容提案，你可以繼續手動修改；確認預覽後，按「建立新版本」才會儲存。");
    document
      .getElementById("draft-form")
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function undoLastAssistantSuggestion() {
    const previous = assistantUndoForms.at(-1);
    if (!previous) return;
    setDraftForm(previous);
    setAssistantUndoForms((history) => history.slice(0, -1));
    setFeedback("已還原套用前的內容提案；你可以繼續修改或再請 Agent 提出建議。");
  }
  function beginRevision(draft: ContentDraft) {
    // A publishing plan belongs to the proposal across revisions. Older rows
    // may predate that plan, so show the newest saved time rather than making
    // it appear to disappear when the user only opens another version.
    const scheduledSource = draft.payload.scheduled_at
      ? draft
      : drafts
          .filter(
            (item) =>
              item.execution_id === draft.execution_id &&
              item.payload.scheduled_at,
          )
          .sort((a, b) => b.draft_version - a.draft_version)[0];
    const scheduledAt = scheduledSource?.payload.scheduled_at
      ? new Date(
          new Date(scheduledSource.payload.scheduled_at).getTime() -
            new Date().getTimezoneOffset() * 60_000,
        )
          .toISOString()
          .slice(0, 16)
      : "";
    setEditingDraft(draft);
    setAssistantMessages([]);
    setAssistantInput("");
    setAssistantError("");
    setAssistantUndoForms([]);
    setDraftForm({
      title: draft.payload.title || "",
      caption: draft.payload.caption || "",
      hashtags: (draft.payload.hashtags || []).join(", "),
      imageRequirement: (draft.payload.image_requirements || []).join("\n"),
      videoRequirement: (draft.payload.video_requirements || []).join("\n"),
      imageUrls: (draft.payload.image_urls || []).join("\n"),
      videoUrls: (draft.payload.video_urls || []).join("\n"),
      scheduledAt,
      scheduleRequested: Boolean(draft.payload.schedule_requested),
      postFormat:
        draft.payload.post_format === "reel"
          ? "reel"
          : draft.payload.post_format === "mixed_carousel"
            ? "mixed_carousel"
            : draft.payload.carousel
              ? "image_carousel"
              : "image",
    });
    document
      .getElementById("draft-form")
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function openScheduledDraft(draft: ContentDraft) {
    const strategyId = draft.payload.strategy_id;
    const parsedStrategyId = Number(strategyId);
    if (Number.isInteger(parsedStrategyId) && parsedStrategyId > 0) {
      setSelectedStrategy(latestStrategyId(parsedStrategyId));
    }
    beginRevision(draft);
  }
  const current = runs.find((run) => run.run_id === selected);
  const canStartContentProposal = current?.status === "COMPLETED";
  const strategyRuns = runs.filter(
    (run) => !["CONTENT_DRAFT", "IMAGE_GENERATION"].includes(run.input_payload.job_type),
  );
  const legacyStrategyRuns = strategyRuns.filter(
    (run) => run.status === "COMPLETED" && !strategyIdForRun(run),
  );
  const selectableStrategies = Object.values(
    strategies.reduce(
      (latest, strategy) => {
        const current = latest[strategy.goal_id];
        if (
          !current ||
          strategy.version > current.version ||
          (strategy.version === current.version && strategy.id > current.id)
        ) {
          latest[strategy.goal_id] = strategy;
        }
        return latest;
      },
      {} as Record<number, Strategy>,
    ),
  ) as Strategy[];
  // 已排程的內容仍屬於這一筆 Strategy：右側保留它作為版本與
  // 排程關聯的入口；最下方的「已加入排程」則是跨 Strategy 的總覽。
  // 下拉選單會只顯示同一目標的最新 Strategy 版本；排程可能由舊版
  // 建立，因此以 goal_id 判斷關聯，不能只比對單一 strategy_id。
  const selectedStrategyRecord = strategies.find(
    (strategy) => strategy.id === selectedStrategy,
  );
  const draftsForSelectedStrategy = [
    ...drafts,
    ...scheduledDrafts.filter(
      (scheduled) => {
        const scheduledStrategyId = Number(scheduled.payload.strategy_id);
        const scheduledStrategy = strategies.find(
          (strategy) => strategy.id === scheduledStrategyId,
        );
        const belongsToSelectedGoal = Boolean(
          selectedStrategyRecord &&
            scheduledStrategy &&
            scheduledStrategy.goal_id === selectedStrategyRecord.goal_id,
        );
        return (
          (scheduledStrategyId === selectedStrategy || belongsToSelectedGoal) &&
          !drafts.some((draft) => draft.id === scheduled.id)
        );
      },
    ),
  ];
  const activeDrafts = draftsForSelectedStrategy.filter(
    (draft) => draft.status !== "SUPERSEDED",
  );
  const publicationHistory = publicationDrafts;
  const isViewingPublishedDraft = editingDraft?.status === "SUCCEEDED";
  const latestAssistantSuggestion = [...assistantMessages]
    .reverse()
    .find((message) => message.suggestion)?.suggestion;
  const suggestionChanges = latestAssistantSuggestion
    ? [
        {
          label: "提案名稱",
          before: draftForm.title,
          after: latestAssistantSuggestion.title,
        },
        {
          label: "Instagram 文案",
          before: draftForm.caption,
          after: latestAssistantSuggestion.caption,
        },
        {
          label: "Hashtags",
          before: draftForm.hashtags,
          after: latestAssistantSuggestion.hashtags.join(", "),
        },
        {
          label: "圖片素材方向",
          before: draftForm.imageRequirement,
          after: latestAssistantSuggestion.image_requirements.join("\n"),
        },
        {
          label: "影片素材方向",
          before: draftForm.videoRequirement,
          after: latestAssistantSuggestion.video_requirements.join("\n"),
        },
      ].filter((change) => change.before.trim() !== change.after.trim())
    : [];
  const revisionHistory = editingDraft
    ? drafts
        .filter((draft) => draft.execution_id === editingDraft.execution_id)
        .sort((a, b) => b.draft_version - a.draft_version)
    : [];
  const hasFutureScheduleTime =
    Boolean(draftForm.scheduledAt) &&
    new Date(draftForm.scheduledAt).getTime() > Date.now();
  const draftImageUrls = draftForm.imageUrls
    .split("\n")
    .filter((value) => value.trim());
  const draftVideoUrls = draftForm.videoUrls
    .split("\n")
    .filter((value) => value.trim());
  const isEditingApprovedSchedule = editingDraft?.status === "SCHEDULED";
  const uniqueDraftImageUrls = [
    ...new Set(draftImageUrls.map((url) => url.trim())),
  ];
  const reviewRequirements = (draft: ContentDraft) => {
    const scheduledAt = draft.payload.scheduled_at;
    const validFutureTime =
      Boolean(scheduledAt) &&
      new Date(scheduledAt as string).getTime() > Date.now();
    const imageUrls = (draft.payload.image_urls || []).map((url) => url.trim());
    const videoUrls = (draft.payload.video_urls || []).map((url) => url.trim());
    const uniqueImages = [
      ...new Set(imageUrls.filter((url) => url.startsWith("https://"))),
    ];
    const uniqueVideos = [
      ...new Set(videoUrls.filter((url) => url.startsWith("https://"))),
    ];
    const postFormat = draft.payload.post_format || "image";
    return [
      !validFutureTime && "未來的發布時間",
      postFormat === "image" &&
        uniqueImages.length < (draft.payload.carousel ? 2 : 1) &&
        `${draft.payload.carousel ? "至少兩張" : "一張"}公開 HTTPS 圖片網址`,
      postFormat === "reel" &&
        uniqueVideos.length !== 1 &&
        "一支公開 HTTPS Reel 影片網址",
      postFormat === "mixed_carousel" &&
        uniqueImages.length < 1 &&
        "至少一張公開 HTTPS 圖片網址",
      postFormat === "mixed_carousel" &&
        uniqueVideos.length < 1 &&
        "至少一支公開 HTTPS 影片網址",
    ].filter(Boolean) as string[];
  };

  const loadApprovals = async () => {
    if (!key) return;
    try {
      const list = await call("/approval-requests?status=PENDING_REVIEW");
      setApprovals(list);
    } catch {
      setApprovals([]);
    }
  };

  useEffect(() => {
    if (key) {
      loadApprovals();
      const interval = setInterval(loadApprovals, 5000);
      return () => clearInterval(interval);
    }
  }, [key, base]);

  // 提交草稿進入審核
  const submitForReview = async (actionId: number) => {
    setReviewSubmittingId(actionId);
    setError("");
    try {
      await call(`/actions/${actionId}/approval-requests`, { method: "POST" });
      await loadApprovals();
      await loadScheduledDrafts();
      if (selectedStrategy) {
        call(`/strategies/${selectedStrategy}/content-drafts`).then(setDrafts);
      }
      setFeedback("已送交人工審核，請在待審核貼文佇列處理。");
    } catch (err: any) {
      setError(err.message || "送審失敗");
    } finally {
      setReviewSubmittingId(null);
    }
  };

  // 處理人工核准 / 退回 / 拒絕
  const handleApprovalDecision = async (
    approvalId: number,
    decision: "approved" | "rejected" | "needs_revision",
  ) => {
    setApprovalProcessingId(approvalId);
    setError("");
    try {
      await call(`/approval-requests/${approvalId}/decision`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          reason: decision === "approved" ? "人工確認核可" : "審核未通過",
        }),
      });
      await loadApprovals();
      await loadScheduledDrafts();
      if (selectedStrategy) {
        call(`/strategies/${selectedStrategy}/content-drafts`).then(setDrafts);
      }
      setFeedback(
        decision === "approved"
          ? "已核准，內容已加入最下方的排程區塊。"
          : decision === "needs_revision"
            ? "已退回修改，內容提案已回到原 Strategy 的清單。"
            : "已拒絕此內容提案。",
      );
    } catch (err: any) {
      setError(err.message || "審核操作失敗");
    } finally {
      setApprovalProcessingId(null);
    }
  };

  return (
    <main className="mx-auto min-h-screen w-[calc(100%-1.5rem)] max-w-[1440px] py-4 text-maker-ink sm:w-[94vw] sm:py-8 lg:py-10">
      <div className="flex flex-col gap-4 sm:gap-6 lg:flex-row">
      <aside className="h-fit rounded-2xl border border-maker-line bg-white p-4 lg:sticky lg:top-6 lg:w-56 lg:shrink-0 lg:p-5" aria-label="工作流程導覽">
        <a href="/" className="font-mono text-xs font-bold tracking-widest text-maker-blue">← 返回首頁</a>
        <label className="mt-3 block text-sm font-semibold lg:hidden">工作流程<select defaultValue="" className="input mt-2 min-h-11" onChange={event => { const target = document.getElementById(event.target.value); target?.scrollIntoView({behavior: "smooth", block: "start"}); }}><option value="" disabled>選擇要前往的步驟</option>{[["work", "01 建立策略"], ["content-drafts", "02 內容提案"], ["approval", "03 人工審核"], ["schedule", "04 排程發布"], ["publication", "05 發布紀錄"]].map(([id, title]) => <option key={id} value={id}>{title}</option>)}</select></label>
        <h2 className="mt-6 hidden text-lg font-semibold lg:block">工作流程</h2>
        <p className="mt-1 hidden text-sm text-maker-muted lg:block">依步驟建立與管理活動</p>
        <nav className="mt-5 hidden gap-2 lg:flex lg:flex-col">
          {[["#work", "01", "建立策略"], ["#content-drafts", "02", "內容提案"], ["#approval", "03", "人工審核"], ["#schedule", "04", "排程發布"], ["#publication", "05", "發布紀錄"]].map(([href, number, title]) => <a key={href} href={href} className="rounded-xl px-3 py-3 text-sm font-semibold text-stone-700 hover:bg-blue-50 hover:text-maker-blue"><span className="mr-3 font-mono text-xs text-maker-blue">{number}</span>{title}</a>)}
        </nav>
      </aside>
      <div className="min-w-0 flex-1">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-4 sm:mb-8">
        <div>
          <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-maker-blue">
            NTU MAKER · AGENT CONSOLE
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">{workspaceView === "registrations" ? "活動報名資料整理" : "行銷建議工作"}</h1>
        </div>
        <div className="grid w-full min-w-0 grid-cols-2 items-stretch gap-3 lg:w-72 lg:shrink-0">
          <span className="col-span-2 whitespace-nowrap pb-1 font-mono text-xs lg:text-right">
            {connection ? "● 後端已連線" : "● 尚未連線"}
          </span>
          {accountName ? <>
            <button type="button" onClick={() => setAccountSettingsOpen(true)} className="min-h-11 min-w-0 rounded-xl bg-blue-50 px-4 py-3 text-sm font-semibold text-maker-blue"><span className="block truncate">{accountName}</span><span className="mt-1 block whitespace-nowrap text-xs">個人 API 設定</span></button>
            <button type="button" onClick={async () => {
              try { await fetch(`${normal()}/accounts/logout`, { method: "POST", headers: { Authorization: `Bearer ${key}` } }); }
              finally { sessionStorage.removeItem("agentApiKey"); sessionStorage.removeItem("agentAccountName"); window.location.reload(); }
            }} className="min-h-11 shrink-0 whitespace-nowrap rounded-xl bg-stone-100 px-3 py-3 text-sm font-semibold">登出</button>
          </> : <button type="button" onClick={() => setAccountAccessOpen(true)} className="rounded-xl bg-blue-800 px-4 py-3 font-semibold text-white">登入／註冊</button>}
          {!accountName && <button
            onClick={() => setSettings(true)}
            className="min-h-11 shrink-0 whitespace-nowrap rounded-xl bg-stone-100 px-3 py-3 text-sm font-semibold text-maker-blue"
          >
            連線設定
          </button>}
        </div>
      </header>
      {feedback && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 max-w-sm rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-900 shadow-lg"
        >
          {feedback}
        </div>
      )}
      <nav aria-label="工作區切換" className="mb-6 flex gap-2 rounded-xl border border-maker-line bg-white p-1.5">
        <button type="button" aria-pressed={workspaceView === "marketing"} onClick={() => setWorkspaceView("marketing")}
          className={`rounded-lg px-5 py-2.5 text-sm font-semibold ${workspaceView === "marketing" ? "bg-maker-blue text-white" : "text-maker-muted"}`}>行銷工作區</button>
        <button type="button" aria-pressed={workspaceView === "registrations"} onClick={() => setWorkspaceView("registrations")}
          className={`rounded-lg px-5 py-2.5 text-sm font-semibold ${workspaceView === "registrations" ? "bg-maker-blue text-white" : "text-maker-muted"}`}>報名名單管理</button>
      </nav>
      {workspaceView === "registrations" && <RegistrationManagement apiBase={normal()} apiKey={key} initialGoalId={selectedStrategyRecord?.goal_id} />}
      <div hidden={workspaceView !== "marketing"}>
      <div id="work" className="grid scroll-mt-6 gap-5 lg:grid-cols-[.9fr_1.1fr]">
        <section className="min-w-0 rounded-2xl border border-maker-line bg-maker-paper p-4 shadow-panel sm:p-6">
          {showForm ? (
            <>
              <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-maker-blue">
                NEW WORK
              </p>
              <h2 className="mt-1 pb-4 text-xl">新增工作</h2>
              <form onSubmit={submit} className="space-y-5">
                <Field label="活動目標 *">
                  <input
                    className="input"
                    value={form.goal}
                    onChange={(e) => setForm({ ...form, goal: e.target.value })}
                    placeholder="例如：提高新手創客工作坊報名人數"
                  />
                </Field>
                <Field label="活動背景">
                  <textarea
                    className="input min-h-32 resize-y"
                    value={form.context}
                    onChange={(e) =>
                      setForm({ ...form, context: e.target.value })
                    }
                  />
                </Field>
                <Field label="報名入口（選填）">
                  <input
                    className="input"
                    type="url"
                    inputMode="url"
                    value={form.signupUrl}
                    onChange={(e) => {
                      setForm({ ...form, signupUrl: e.target.value });
                      if (signupUrlError) setSignupUrlError("");
                    }}
                    onBlur={(e) => {
                      const value = e.target.value.trim();
                      if (!value) return setSignupUrlError("");
                      try {
                        const parsed = new URL(value);
                        setSignupUrlError(
                          parsed.protocol === "https:" && parsed.hostname
                            ? ""
                            : "請填寫可公開開啟的 HTTPS 報名網址。",
                        );
                      } catch {
                        setSignupUrlError(
                          "請填寫可公開開啟的 HTTPS 報名網址。",
                        );
                      }
                    }}
                    placeholder="https://example.com/register"
                    aria-describedby="signup-url-help"
                  />
                  <small
                    id="signup-url-help"
                    className="mt-1 block text-maker-muted"
                  >
                    會保存並提供 Agent 生成 Strategy 與後續貼文的報名 CTA。
                  </small>
                  {signupUrlError && (
                    <small
                      role="alert"
                      className="mt-1 block font-semibold text-red-700"
                    >
                      {signupUrlError}
                    </small>
                  )}
                </Field>
                <fieldset className="space-y-3">
                  <legend>KPI 目標（選填）</legend>
                  <p className="text-sm">
                    請填寫希望達到的數量，留白的項目不納入評估。
                  </p>
                  {goalMetrics.map(({ key, label }) => (
                    <Field key={key} label={label}>
                      <input
                        className="input"
                        type="number"
                        min={0}
                        step={1}
                        value={form.kpi[key]}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            kpi: { ...form.kpi, [key]: e.target.value },
                          })
                        }
                      />
                    </Field>
                  ))}
                </fieldset>
                <Field label="建議渠道">
                  <select
                    className="input"
                    value={form.channel}
                    onChange={(e) =>
                      setForm({ ...form, channel: e.target.value })
                    }
                  >
                    <option value="instagram">Instagram</option>
                    <option value="google_forms">Google Forms</option>
                    <option value="multi_channel">多渠道</option>
                  </select>
                </Field>
                {error && (
                  <p role="alert" className="text-sm text-red-700">
                    {error}
                  </p>
                )}
                <button
                  disabled={workSubmitting}
                  className="w-full rounded-xl bg-maker-blue px-4 py-3 font-semibold text-white transition hover:bg-[#244e83] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {workSubmitting ? "建立工作中…" : "建立 Agent 工作"}
                </button>
              </form>
            </>
          ) : (
            <div className="grid min-h-48 place-items-center py-3 text-center sm:min-h-64">
              <div>
                <p className="font-mono text-xs text-maker-blue">WORK QUEUED</p>
                <h2 className="text-2xl">工作已建立</h2>
                <p className="text-maker-muted">
                  結果會顯示在策略工作紀錄，完成後自動帶你查看。
                </p>
                <button
                  onClick={() => setShowForm(true)}
                  className="mt-3 rounded-xl bg-maker-blue px-4 py-3 font-semibold text-white"
                >
                  建立下一筆工作
                </button>
              </div>
            </div>
          )}
        </section>
        <section className="rounded-2xl border border-maker-line bg-maker-paper p-6 shadow-panel">
          <div className="mb-5 flex items-center justify-between gap-3">
            <div>
              <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-maker-blue">
                STRATEGY RUNS
              </p>
              <h2 className="mt-1 text-xl">策略工作紀錄</h2>
              <p className="mb-0 mt-1 text-sm text-maker-muted">
                選擇一筆完成的策略工作查看分析結果；內容草稿會顯示在下方。
              </p>
            </div>
            <button
              type="button"
              aria-label="重新整理策略工作紀錄"
              title="重新整理策略工作紀錄"
              aria-busy={historyRefreshing}
              disabled={historyRefreshing}
              onClick={() => refreshHistory(true)}
              className="flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-stone-100 px-3 py-2 text-sm font-semibold text-maker-blue transition hover:bg-stone-200 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshLabel refreshing={historyRefreshing} />
            </button>
          </div>
          {strategyRuns.length ? (
            <ol className="m-0 grid max-h-[34rem] list-none gap-3 overflow-y-auto pr-2 p-0">
              {strategyRuns.map((run) => (
                <li
                  key={run.run_id}
                  className={`overflow-hidden rounded-xl border ${selected === run.run_id ? "border-[#89a9cc] bg-[#edf3f8]" : "border-maker-line"}`}
                >
                  <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-3 p-4">
                    <button
                      disabled={runOpeningId === run.run_id}
                      onClick={() => openRun(run)}
                      className="col-span-3 min-w-0 flex-1 text-left transition hover:opacity-75 disabled:cursor-wait disabled:opacity-60 sm:col-span-1"
                    >
                      <strong
                        className="block truncate pr-2"
                        title={run.input_payload.goal}
                      >
                        {runOpeningId === run.run_id
                          ? "開啟策略工作中…"
                          : run.input_payload.goal}
                      </strong>
                      <small className="mt-1 hidden font-mono text-xs text-maker-muted sm:block">
                        {new Date(run.created_at).toLocaleString("zh-TW")}
                      </small>
                    </button>
                    <small className="min-w-0 font-mono text-xs text-maker-muted sm:hidden">
                      {new Date(run.created_at).toLocaleString("zh-TW")}
                    </small>
                    <Pill status={run.status} />
                    {!["PENDING", "RUNNING"].includes(run.status) && (
                      <button
                        type="button"
                        disabled={runDeletingId === run.run_id}
                        onClick={() => deleteStrategyRun(run)}
                        className="whitespace-nowrap rounded-lg px-2 py-1 text-xs font-semibold text-red-700 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50 sm:px-3"
                      >
                        {runDeletingId === run.run_id ? "刪除中…" : "刪除紀錄"}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="py-16 text-center text-maker-muted">
              尚無策略工作紀錄
            </p>
          )}
        </section>
      </div>
      <section
        ref={resultRef}
        className="mt-5 scroll-mt-5 rounded-2xl border border-maker-line bg-maker-paper p-6 shadow-panel"
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-maker-blue">
              RESULT
            </p>
            <h2 className="mt-1 text-xl">工作詳情</h2>
          </div>
          {current && <Pill status={current.status} />}
        </div>
        {current ? (
          <div className="mt-5">
            <p className="font-mono text-xs text-maker-muted">
              RUN ID · {current.run_id}
            </p>
            {current.status === "FAILED" && (
              <p className="rounded-xl bg-red-50 p-4 text-red-800">
                {current.error_message || "Worker 無法完成工作。"}
              </p>
            )}
            {current.output_payload?.job_type === "CONTENT_DRAFT" ? (
              <div className="rounded-xl border border-maker-line p-4">
                <p className="m-0 font-mono text-xs text-maker-muted">
                  CONTENT PROPOSAL READY
                </p>
                <p className="mb-0 mt-2 leading-6">
                  已建立 Strategy v{current.output_payload.strategy_version}{" "}
                  的內容提案；請到下方查看、修改素材需求與設定排程。
                </p>
              </div>
            ) : current.output_payload ? (
              <div>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <p className="m-0 text-sm text-maker-muted">
                    Strategy v{current.output_payload.strategy_version}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => startContentProposal(current)}
                      disabled={!canStartContentProposal}
                      className="rounded-lg bg-orange-700 px-3 py-2 text-sm font-semibold text-white transition hover:bg-orange-800 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {current.status === "COMPLETED"
                        ? "建立 Instagram 內容提案"
                        : "等待 Strategy 完成"}
                    </button>
                    <button
                      type="button"
                      onClick={() => regenerateStrategy(current)}
                      className="rounded-lg bg-maker-blue px-3 py-2 text-sm font-semibold text-white"
                    >
                      重新產生 Strategy
                    </button>
                  </div>
                </div>
                {!canStartContentProposal && (
                  <p className="mb-4 text-sm text-maker-muted">
                    Strategy 完成並保存後，才可以建立 Instagram 內容提案。
                  </p>
                )}
                <div className="grid gap-4 md:grid-cols-2">
                  <Card
                    title="目標受眾"
                    value={current.output_payload.target_audience}
                  />
                  <Card
                    title="內容方向"
                    value={current.output_payload.content_direction}
                  />
                  <Card
                    title="建議依據"
                    value={current.output_payload.reason}
                  />
                  <Card
                    title="預期指標"
                    value={(current.output_payload.expected_metrics || []).join(
                      "、",
                    )}
                  />
                </div>
              </div>
            ) : (
              <p className="text-maker-muted">正在等待 worker 處理…</p>
            )}
          </div>
        ) : (
          <p className="py-10 text-center text-maker-muted">
            從歷史紀錄選擇一筆工作查看結果。
          </p>
        )}
      </section>
      <section
        id="content-drafts"
        className="mt-5 scroll-mt-5 rounded-2xl border border-maker-line bg-maker-paper p-6 shadow-panel"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-maker-blue">
              CONTENT DRAFT
            </p>
            <h2 className="mt-1 text-xl">Instagram 內容提案</h2>
            <p className="mb-0 text-sm text-maker-muted">
              發布時間只是規劃；需明確加入排程，尚不會發布到 Instagram。
            </p>
          </div>
          <label className="min-w-56 text-sm font-semibold">
            選擇 Strategy
            <select
              className="input mt-1.5"
              value={selectedStrategy ? latestStrategyId(selectedStrategy) : ""}
              onChange={async (event) => {
                const value = event.target.value;
                if (!value) {
                  setSelectedStrategy(null);
                  return;
                }
                if (value.startsWith("legacy:")) {
                  const run = legacyStrategyRuns.find(
                    (item) => item.run_id === value.slice("legacy:".length),
                  );
                  if (!run) return;
                  setError("");
                  const strategyId = await ensureStrategyForRun(run);
                  if (strategyId) setSelectedStrategy(strategyId);
                  return;
                }
                setSelectedStrategy(latestStrategyId(Number(value)));
              }}
            >
              {!selectableStrategies.length && !legacyStrategyRuns.length && (
                <option value="">尚無可用 Strategy</option>
              )}
              {selectableStrategies.map((strategy) => (
                <option key={strategy.id} value={strategy.id}>
                  {goals.find((goal) => goal.id === strategy.goal_id)?.title ||
                    `Goal ${strategy.goal_id}`}
                </option>
              ))}
              {legacyStrategyRuns.map((run) => (
                <option key={run.run_id} value={`legacy:${run.run_id}`}>
                  {run.input_payload.goal || "未命名策略工作"} · 待保存
                </option>
              ))}
            </select>
          </label>
        </div>
        {selectedStrategy ? (
          <>
            <section
              aria-labelledby="strategy-drafts-heading"
              className="mt-6 rounded-xl border border-maker-line p-5"
            >
              <div className="flex items-center justify-between gap-3">
                <h3 id="strategy-drafts-heading" className="m-0 text-lg">
                  此 Strategy 的內容提案
                </h3>
                <button
                  type="button"
                  aria-label="重新整理內容提案"
                  title="重新整理內容提案"
                  aria-busy={draftRefreshing}
                  disabled={draftRefreshing}
                  onClick={() => refreshDrafts(true)}
                  className="flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-stone-100 px-3 py-2 text-sm font-semibold text-maker-blue transition hover:bg-stone-200 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RefreshLabel refreshing={draftRefreshing} />
                </button>
              </div>
              {activeDrafts.length ? (
                <ol className="mt-4 grid max-h-[34rem] list-none gap-3 overflow-y-auto p-0 pr-2">
                  {activeDrafts.map((draft) => (
                    <li
                      key={draft.id}
                      className="rounded-xl border border-maker-line p-4"
                    >
                      <button
                        type="button"
                        onClick={() => beginRevision(draft)}
                        className="w-full text-left"
                      >
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <strong>提案 {proposalVersion(draft)}</strong>
                          <Pill status={draft.status} />
                        </span>
                        <span className="mt-2 block truncate text-sm text-maker-muted">
                          {draft.payload.title ||
                            draft.payload.caption ||
                            "尚無提案內容"}
                        </span>
                        <span className="mt-2 block text-sm font-semibold text-maker-blue">
                          點擊查看與修改 →
                        </span>
                      </button>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {draft.status === "DRAFT" &&
                          (() => {
                            const missing = reviewRequirements(draft);
                            return (
                              <>
                                <button
                                  type="button"
                                  disabled={
                                    missing.length > 0 ||
                                    reviewSubmittingId === draft.id
                                  }
                                  onClick={() => submitForReview(draft.id)}
                                  className="rounded-lg bg-maker-blue px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#244e83] disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {reviewSubmittingId === draft.id
                                    ? "送審中…"
                                    : "送交人工審核"}
                                </button>
                                {missing.length > 0 && (
                                  <span className="text-xs text-maker-muted">
                                    送交人工審核前需要完成：
                                    {missing.join("、")}
                                  </span>
                                )}
                              </>
                            );
                          })()}
                        {draft.status === "SUCCEEDED" && (
                          <span className="font-mono text-xs font-semibold text-emerald-700">
                            ✓ 已成功發布 (ID: {draft.external_id})
                          </span>
                        )}
                        {draft.status === "FAILED" && (
                          <>
                            <span className="text-xs font-semibold text-red-700">
                              原因：{draft.payload.publish_result?.message || "此舊紀錄尚未保存失敗原因。"}
                            </span>
                            <button
                              type="button"
                              onClick={() => beginRevision(draft)}
                              className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50"
                            >
                              以此失敗版本建立新版本
                            </button>
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="py-12 text-center text-maker-muted">
                  尚未建立內容提案。
                </p>
              )}
            </section>
            <FormBindingPanel key={selectedStrategy} strategyId={selectedStrategy} goalId={selectedStrategyRecord?.goal_id || 0} apiBase={normal()} apiKey={key}
              onInsertFormLink={(url) => setDraftForm((current) => ({
                ...current,
                caption: current.caption.includes(url)
                  ? current.caption
                  : [current.caption.trim(), `報名連結：${url}`].filter(Boolean).join("\n\n"),
              }))}
              executionLabels={Object.fromEntries(drafts.map((draft) => [draft.execution_id, draft.payload.title || `內容提案 #${draft.id}`]))} />
            <div className="mt-6 grid gap-6 lg:grid-cols-[1.05fr_.95fr]">
              <form
                id="draft-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  saveDraft();
                }}
                className="space-y-4 rounded-xl border border-maker-line p-5"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-maker-blue">
                      CONTENT EDITOR
                    </p>
                    <h3 className="mb-0 mt-1 text-lg">
                      {isViewingPublishedDraft
                        ? `查看已發布提案 ${proposalVersion(editingDraft!)}`
                        : editingDraft
                        ? `修改內容提案 ${proposalVersion(editingDraft)}`
                        : "新增內容提案"}
                    </h3>
                  </div>
                  {editingDraft && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingDraft(null);
                        setDraftForm(blankDraft);
                      }}
                      className="rounded-lg bg-stone-100 px-3 py-2 text-sm font-semibold text-maker-blue"
                    >
                      取消修改
                    </button>
                  )}
                </div>
                {isEditingApprovedSchedule && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
                    <p className="m-0 font-semibold">此提案已核准並加入排程</p>
                    <p className="mb-0 mt-1">
                      只調整發布時間可直接儲存、不必重新送審；若修改文案或素材，請建立新版本後重新送審。
                    </p>
                  </div>
                )}
                {editingDraft && revisionHistory.length > 1 && (
                  <Field label="版本歷史">
                    <select
                      className="input"
                      value={editingDraft.id}
                      onChange={(event) => {
                        const version = drafts.find(
                          (draft) => draft.id === Number(event.target.value),
                        );
                        if (version) beginRevision(version);
                      }}
                    >
                      {revisionHistory.map((draft) => (
                        <option key={draft.id} value={draft.id}>
                          {proposalVersion(draft)}
                          {draft.id === editingDraft.id ? "（目前檢視）" : ""}
                        </option>
                      ))}
                    </select>
                    <small className="mt-1 block text-maker-muted">
                      選擇舊版本後儲存，會建立一個新的最新版本，不會覆寫歷史。
                    </small>
                  </Field>
                )}
                <Field label="貼文形式">
                  <select
                    className="input"
                    value={draftForm.postFormat}
                    onChange={(event) =>
                      setDraftForm({
                        ...draftForm,
                        postFormat: event.target.value,
                      })
                    }
                  >
                    <option value="image">單張圖片貼文</option>
                    <option value="image_carousel">多張圖片貼文</option>
                    <option value="reel">單支影片貼文（Reel）</option>
                    <option value="mixed_carousel">圖片＋影片貼文</option>
                  </select>
                  <small className="mt-1 block text-maker-muted">
                    選擇後只需填寫對應素材；只有圖片＋影片需要同時填寫兩種素材。
                  </small>
                  <small className="mt-1 block font-semibold text-maker-blue">
                    {draftForm.postFormat === "image"
                      ? "送審需填寫：一張公開 HTTPS 圖片網址。"
                      : draftForm.postFormat === "image_carousel"
                        ? "送審需填寫：至少兩張公開 HTTPS 圖片網址。"
                        : draftForm.postFormat === "reel"
                          ? "送審需填寫：一支公開 HTTPS Reel 影片網址。"
                          : "送審需填寫：至少一張公開 HTTPS 圖片網址與一支公開 HTTPS 影片網址；可加入多張圖片或多支影片。"}
                  </small>
                </Field>
                <Field label="預計發布時間（選填）">
                  <input
                    type="datetime-local"
                    className="input"
                    min={new Date(
                      Date.now() - new Date().getTimezoneOffset() * 60_000,
                    )
                      .toISOString()
                      .slice(0, 16)}
                    value={draftForm.scheduledAt}
                    onChange={(event) =>
                      setDraftForm({
                        ...draftForm,
                        scheduledAt: event.target.value,
                      })
                    }
                  />
                  <small className="mt-1 block text-maker-muted">
                    可先保存發布規劃；送交人工審核時必須選擇未來時間。
                  </small>
                  {draftForm.scheduledAt && !hasFutureScheduleTime && (
                    <small className="mt-1 block font-semibold text-red-700">
                      排程時間必須晚於目前時間。
                    </small>
                  )}
                </Field>
                {!editingDraft && (
                  <div className="rounded-xl bg-[#edf3f8] p-4">
                    <p className="m-0 text-sm font-semibold text-maker-blue">
                      由 Agent 自動產生內容提案
                    </p>
                    <p className="mb-3 mt-1 text-sm text-maker-muted">
                      會依上方貼文形式與發布規劃建立文案、hashtags
                      與素材需求；不會虛構圖片網址或直接發布。
                    </p>
                    <button
                      type="button"
                      disabled={draftGenerating}
                      onClick={generateDraft}
                      className="rounded-lg bg-maker-blue px-3 py-2 text-sm font-semibold text-white transition hover:bg-[#244e83] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {draftGenerating
                        ? "Agent 提案產生中…"
                        : draftForm.postFormat === "reel"
                          ? "由 Agent 產生 Reel 提案"
                          : draftForm.postFormat === "image_carousel"
                            ? "由 Agent 產生多張圖片貼文提案"
                            : draftForm.postFormat === "mixed_carousel"
                              ? "由 Agent 產生圖片＋影片貼文提案"
                              : "由 Agent 產生單張圖片貼文提案"}
                    </button>
                  </div>
                )}
                <Field label="提案名稱 *">
                  <input
                    className="input"
                    value={draftForm.title}
                    onChange={(event) =>
                      setDraftForm({ ...draftForm, title: event.target.value })
                    }
                    placeholder="例如：新手零基礎體驗提案"
                  />
                </Field>
                <Field label="Instagram 文案 *">
                  <textarea
                    className="input min-h-32 resize-y"
                    value={draftForm.caption}
                    onChange={(event) =>
                      setDraftForm({
                        ...draftForm,
                        caption: event.target.value,
                      })
                    }
                    placeholder="輸入貼文主文，不必先加上 hashtag。"
                  />
                </Field>
                <Field label="Hashtags">
                  <input
                    className="input"
                    value={draftForm.hashtags}
                    onChange={(event) =>
                      setDraftForm({
                        ...draftForm,
                        hashtags: event.target.value,
                      })
                    }
                    placeholder="NTUMaker, Arduino, 創客"
                  />
                </Field>
                {draftForm.postFormat !== "reel" && (
                <Field label="圖片素材需求（選填，每行一項）">
                    <textarea
                      className="input min-h-24 resize-y"
                      value={draftForm.imageRequirement}
                      onChange={(event) =>
                        setDraftForm({
                          ...draftForm,
                          imageRequirement: event.target.value,
                        })
                      }
                      placeholder="學生展示實作成品"
                    />
                  </Field>
                )}
                {draftForm.postFormat !== "reel" && (
                  <section className="rounded-xl border border-maker-line bg-blue-50 p-4" aria-label="AI 生成圖片">
                    <h4 className="m-0 font-semibold">AI 生成圖片</h4>
                    <p className="my-2 text-sm text-maker-muted">會參考目前的活動、文案與圖片素材需求。生成後請先預覽，再選擇使用。</p>
                    <label className="text-sm font-semibold">圖片方向
                      <textarea className="input mt-1 min-h-20" value={imagePrompt} maxLength={2000} onChange={(event) => setImagePrompt(event.target.value)} placeholder="例如：明亮的工作坊，學生一起製作循線車" />
                    </label>
                    <button type="button" className="mt-2 rounded-lg bg-maker-blue px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" onClick={generateImage} disabled={imageSubmitting || !!imageRun || !selectedStrategy || isViewingPublishedDraft || editingDraft?.status === "EXECUTING"}>
                      {imageRun || imageSubmitting ? "圖片生成中，等待背景工作…" : imageCandidate ? "重新生成" : "生成圖片"}
                    </button>
                    {imageError && <p role="alert" className="text-sm text-red-700">{imageError}</p>}
                    {imageCandidate && <div className="mt-3"><img src={imageCandidate} alt="AI 生成的候選圖片" className="max-h-80 rounded-lg object-contain" /><button type="button" className="mt-2 rounded-lg bg-maker-blue px-3 py-2 text-sm font-semibold text-white" onClick={useGeneratedImage}>使用這張</button></div>}
                  </section>
                )}
                {draftForm.postFormat !== "image" && (
                  <Field label="影音素材需求（選填，每行一項）">
                    <textarea
                      className="input min-h-24 resize-y"
                      value={draftForm.videoRequirement}
                      onChange={(event) =>
                        setDraftForm({
                          ...draftForm,
                          videoRequirement: event.target.value,
                        })
                      }
                      placeholder="15 秒短影音，拍攝學員完成作品的過程與成果"
                    />
                  </Field>
                )}
                {draftForm.postFormat !== "reel" && (
                  <Field label="公開圖片網址（每行一個）">
                    <textarea
                      className="input min-h-20 resize-y"
                      value={draftForm.imageUrls}
                      onChange={(event) =>
                        setDraftForm({
                          ...draftForm,
                          imageUrls: event.target.value,
                        })
                      }
                      placeholder="https://example.com/image.jpg"
                    />
                    <input
                      className="mt-2 block w-full cursor-pointer text-sm text-maker-muted file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-maker-blue file:px-3 file:py-2 file:font-semibold file:text-white hover:file:bg-[#244e83] disabled:cursor-not-allowed disabled:file:cursor-not-allowed disabled:opacity-50"
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={mediaUploading !== null}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) uploadMedia("image", file);
                      }}
                    />
                    <small className="mt-1 block text-maker-muted">
                      {mediaUploading === "image" ? "圖片上傳至 Cloudflare R2 中…" : "或選擇 JPG、PNG、WebP 圖片上傳；成功後會自動帶入公開網址。"}
                    </small>
                    {mediaUploadError?.mediaType === "image" && (
                      <p role="alert" className="mb-0 mt-1 text-sm font-medium text-red-700">
                        {mediaUploadError.message}
                      </p>
                    )}
                  </Field>
                )}
                {draftForm.postFormat !== "image" && (
                  <Field label="公開影片網址（每行一個）">
                    <textarea
                      className="input min-h-20 resize-y"
                      value={draftForm.videoUrls}
                      onChange={(event) =>
                        setDraftForm({
                          ...draftForm,
                          videoUrls: event.target.value,
                        })
                      }
                      placeholder="https://example.com/reel.mp4"
                    />
                    <input
                      className="mt-2 block w-full cursor-pointer text-sm text-maker-muted file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-maker-blue file:px-3 file:py-2 file:font-semibold file:text-white hover:file:bg-[#244e83] disabled:cursor-not-allowed disabled:file:cursor-not-allowed disabled:opacity-50"
                      type="file"
                      accept="video/mp4,video/quicktime"
                      disabled={mediaUploading !== null}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) uploadMedia("video", file);
                      }}
                    />
                    <small className="mt-1 block text-maker-muted">
                      {mediaUploading === "video" ? "影片上傳至 Cloudflare R2 中…" : "或選擇 MP4、MOV 影片上傳；成功後會自動帶入公開網址。"}
                    </small>
                    {mediaUploadError?.mediaType === "video" && (
                      <p role="alert" className="mb-0 mt-1 text-sm font-medium text-red-700">
                        {mediaUploadError.message}
                      </p>
                    )}
                  </Field>
                )}
                {isEditingApprovedSchedule ? (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      disabled={scheduleUpdatingId === editingDraft?.id || !hasFutureScheduleTime}
                      onClick={updateApprovedSchedule}
                      className="rounded-xl bg-emerald-700 px-4 py-3 font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {scheduleUpdatingId === editingDraft?.id ? "更新發布時間中…" : "只更新發布時間（免重審）"}
                    </button>
                    <button
                      disabled={draftSaving}
                      className="rounded-xl bg-maker-blue px-4 py-3 font-semibold text-white transition hover:bg-[#244e83] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {draftSaving ? "建立新版本中…" : "修改內容並重新送審"}
                    </button>
                  </div>
                ) : isViewingPublishedDraft ? (
                  <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-900">
                    此提案已成功發布，內容保留供查看；如需發布新貼文，請新增內容提案。
                  </p>
                ) : (
                  <>
                  {error && <p role="alert" className="text-sm leading-6 text-red-700">{error}</p>}
                  <button
                    disabled={draftSaving}
                    className="w-full rounded-xl bg-maker-blue px-4 py-3 font-semibold text-white transition hover:bg-[#244e83] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {draftSaving
                      ? "儲存提案中…"
                      : editingDraft
                        ? "建立新版本"
                        : "儲存內容提案"}
                  </button>
                  </>
                )}
                <InstagramPostPreview
                  accountLabel={accountName || "NTUMaker"}
                  caption={draftForm.caption}
                  hashtags={draftForm.hashtags.split(/[\s,，]+/).filter(Boolean)}
                  imageUrls={draftImageUrls}
                  videoUrls={draftVideoUrls}
                  postFormat={draftForm.postFormat}
                />
              </form>
              <aside aria-label="活動表單草稿工作區">
                <section
                  aria-labelledby="form-draft-heading"
                  className="rounded-xl border border-maker-line bg-[#edf3f8] p-5"
                >
                  <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-maker-blue">
                    FORM DRAFT
                  </p>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                    <h3 id="form-draft-heading" className="m-0 text-lg">
                      活動報名表草稿
                    </h3>
                    <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-maker-muted">
                      即將提供
                    </span>
                  </div>
                  <p className="mb-0 mt-2 text-sm leading-6 text-maker-muted">
                    此區將由 Agent 依 Strategy 建議報名表欄位與問題草稿，供確認後建立活動表單。
                  </p>
                </section>
              </aside>
            </div>
            <section
              aria-labelledby="content-copilot-heading"
              className="mt-6 rounded-xl border border-maker-line p-5"
            >
              <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-maker-blue">
                CONTENT COPILOT
              </p>
              <h3 id="content-copilot-heading" className="mt-2 text-lg">
                與 Agent 編修貼文
              </h3>
              <p className="mb-0 mt-2 text-sm leading-6 text-maker-muted">
                選擇內容提案後，可在這裡與 Agent 討論文案、CTA、hashtags 與素材方向。建議套用後會先回到上方表單與預覽，確認後再建立新版本。
              </p>
              {editingDraft ? (
                <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(280px,.72fr)]">
                  <div className="rounded-lg border border-maker-line bg-stone-50">
                    <div className="flex items-center justify-between gap-3 border-b border-maker-line px-4 py-3">
                      <span className="text-sm font-semibold">{proposalVersion(editingDraft)}：{draftForm.title || "未命名提案"}</span>
                      <Pill status={editingDraft.status} />
                    </div>
                    <div ref={assistantConversationRef} className="max-h-72 space-y-3 overflow-y-auto p-4" aria-live="polite">
                      {assistantMessages.length ? assistantMessages.map((message) => (
                        <div key={message.id} className={message.role === "user" ? "ml-8 rounded-xl bg-maker-blue px-4 py-3 text-sm leading-6 text-white" : "mr-8 rounded-xl border border-maker-line bg-white px-4 py-3 text-sm leading-6 text-maker-ink"}>
                          <p className="m-0 whitespace-pre-wrap">{message.text}</p>
                        </div>
                      )) : (
                        <p className="m-0 py-8 text-center text-sm text-maker-muted">
                          例如：「把開頭改得更吸引零基礎同學，保留原本 CTA。」
                        </p>
                      )}
                    </div>
                    <div className="border-t border-maker-line p-3">
                      <label className="sr-only" htmlFor="draft-assistant-input">請 Agent 修改貼文</label>
                      <textarea
                        id="draft-assistant-input"
                        value={assistantInput}
                        onChange={(event) => setAssistantInput(event.target.value)}
                        disabled={assistantSending || isViewingPublishedDraft || editingDraft.status === "EXECUTING"}
                        rows={3}
                        placeholder="告訴 Agent 想怎麼改，例如：語氣更活潑，但不要新增沒有提供的活動資訊。"
                        className="w-full resize-y rounded-lg border border-maker-line bg-white px-3 py-2 text-sm outline-none transition focus:border-maker-blue focus:ring-2 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-stone-100"
                      />
                      {assistantError && <p className="mb-0 mt-2 text-sm text-red-700">{assistantError}</p>}
                      <div className="mt-3 flex justify-end">
                        <button
                          type="button"
                          onClick={askDraftAssistant}
                          disabled={assistantSending || isViewingPublishedDraft || editingDraft.status === "EXECUTING"}
                          className="rounded-lg bg-maker-blue px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#244e83] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {assistantSending ? "Agent 編修中…" : "請 Agent 提出修改"}
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="rounded-lg border border-maker-line bg-[#edf3f8] p-4">
                    <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-maker-blue">SUGGESTED CHANGES</p>
                    <h4 className="mt-2 text-base">本次建議會怎麼改</h4>
                    {latestAssistantSuggestion ? (
                      suggestionChanges.length ? (
                        <>
                          <p className="mb-0 mt-2 text-sm leading-6 text-maker-muted">
                            以下是尚未套用的差異。素材網址、發布時間與報名連結不會被 Agent 修改。
                          </p>
                          <p className="mb-0 mt-2 text-xs text-maker-muted">
                            <del className="bg-red-100 text-red-800 decoration-red-600">刪除文字</del>
                            <span className="mx-2">／</span>
                            <ins className="bg-emerald-100 text-emerald-800 no-underline">新增文字</ins>
                          </p>
                          <div ref={suggestionChangesRef} className="mt-3 max-h-64 space-y-3 overflow-y-auto pr-1">
                            {suggestionChanges.map((change) => (
                              <div key={change.label} className="rounded-lg border border-maker-line bg-white p-3 text-sm">
                                <p className="m-0 font-semibold text-maker-ink">{change.label}</p>
                                <InlineTextDiff before={change.before} after={change.after} />
                              </div>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={() => applyAssistantSuggestion(latestAssistantSuggestion)}
                            className="mt-4 w-full rounded-lg bg-maker-blue px-3 py-2 text-sm font-semibold text-white transition hover:bg-[#244e83]"
                          >
                            套用建議，繼續修改
                          </button>
                        </>
                      ) : (
                        <>
                          <p className="mb-0 mt-3 rounded-lg bg-white p-3 text-sm leading-6 text-maker-muted">
                            這份建議已套用，或 Agent 判斷不需要更動內容。你仍可繼續對話提出新的修改方向。
                          </p>
                          {assistantUndoForms.length > 0 && (
                            <button
                              type="button"
                              onClick={undoLastAssistantSuggestion}
                              className="mt-3 w-full rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-semibold text-red-700 transition hover:bg-red-50"
                            >
                              不要這次修改，還原內容提案
                            </button>
                          )}
                        </>
                      )
                    ) : (
                      <p className="mb-0 mt-3 rounded-lg bg-white p-3 text-sm leading-6 text-maker-muted">
                        Agent 回覆後，這裡會顯示目前內容與建議版本的差異，供你決定是否接受。
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="mt-4 grid min-h-40 place-items-center rounded-lg border border-dashed border-maker-line bg-stone-50 p-4 text-center text-sm text-maker-muted">
                  請先在上方「此 Strategy 的內容提案」選擇一則貼文，或先建立一則內容提案。
                </div>
              )}
            </section>
          </>
        ) : (
          <p className="mt-8 rounded-xl bg-stone-50 p-6 text-center text-maker-muted">
            尚無可用 Strategy，請先完成 Agent 策略工作後再重新整理。
          </p>
        )}
      </section>

      {/* ======= 加入審核專區控制台 ======= */}
      <section id="approval" className="mt-5 scroll-mt-6 rounded-2xl border border-amber-200 bg-amber-50/50 p-6 shadow-panel">
        <div className="flex items-center justify-between">
          <div>
            <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-amber-800">
              HUMAN-IN-THE-LOOP APPROVAL
            </p>
            <h2 className="mt-1 text-xl">待審核貼文佇列</h2>
            <p className="mb-0 text-sm text-maker-muted">
              發布高風險操作防線：核准前絕對禁止發布，經人工審查無誤後方可放行。
            </p>
          </div>
          <span className="rounded-full bg-white px-3 py-1 text-sm font-semibold text-amber-800 shadow-sm">
            {approvals.length} 則
          </span>
        </div>

        {approvals.length ? (
          <div className="mt-4 grid items-start gap-4 md:grid-cols-2">
            {approvals.map((req) => (
              <div
                key={req.id}
                className="rounded-xl border border-stone-200 bg-white p-5 shadow-sm"
              >
                <ApprovalPostDetails request={req} accountLabel={accountName || "NTUMaker"} />
                <div className="mt-4 flex gap-2">
                  <button
                    type="button"
                    disabled={approvalProcessingId === req.id}
                    onClick={() => handleApprovalDecision(req.id, "approved")}
                    className="flex-1 rounded-lg bg-emerald-700 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {approvalProcessingId === req.id ? "處理中…" : "核准"}
                  </button>
                  <button
                    type="button"
                    disabled={approvalProcessingId === req.id}
                    onClick={() =>
                      handleApprovalDecision(req.id, "needs_revision")
                    }
                    className="flex-1 rounded-lg bg-amber-600 py-2 text-sm font-semibold text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {approvalProcessingId === req.id ? "處理中…" : "退回修改"}
                  </button>
                  <button
                    type="button"
                    disabled={approvalProcessingId === req.id}
                    onClick={() => handleApprovalDecision(req.id, "rejected")}
                    className="flex-1 rounded-lg border border-red-300 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {approvalProcessingId === req.id ? "處理中…" : "拒絕"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="mb-0 mt-4 rounded-xl border border-dashed border-stone-200 bg-white/70 p-5 text-center text-sm text-maker-muted">
            目前沒有等待審核的提案。
          </p>
        )}
      </section>
      {/* ================================= */}
      <section
        id="schedule"
        className="mt-5 rounded-2xl border border-orange-200 bg-orange-50 p-6 shadow-panel"
        aria-labelledby="schedule-heading"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-orange-800">
              SCHEDULE
            </p>
            <h2 id="schedule-heading" className="mt-1 text-xl">
              已加入排程
            </h2>
            <p className="mb-0 text-sm text-maker-muted">
              人工審核完成的內容會集中顯示在這裡。
            </p>
          </div>
          <span className="rounded-full bg-white px-3 py-1 text-sm font-semibold text-orange-800">
            {scheduledDrafts.length} 則
          </span>
        </div>
        {scheduledDrafts.length ? (
          <ul
            className="mt-4 grid max-h-[28rem] list-none gap-3 overflow-y-auto pr-2 [scrollbar-gutter:stable] md:grid-cols-2"
            aria-label="所有發布紀錄"
          >
            {scheduledDrafts.map((draft) => (
              <li
                key={draft.id}
                className="rounded-xl border border-orange-200 bg-white p-4"
              >
                <strong className="block">
                  {draft.payload.title || `提案 ${proposalVersion(draft)}`}
                </strong>
                <p className="mb-0 mt-2 text-sm text-maker-muted">
                  預計發布：
                  {draft.payload.scheduled_at
                    ? new Date(draft.payload.scheduled_at).toLocaleString(
                        "zh-TW",
                      )
                    : "未設定時間"}
                </p>
                <button
                  type="button"
                  onClick={() => openScheduledDraft(draft)}
                  className="mt-4 rounded-lg bg-orange-700 px-3 py-2 text-sm font-semibold text-white transition hover:bg-orange-800"
                >
                  查看提案
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mb-0 mt-4 rounded-xl border border-dashed border-orange-200 bg-white/70 p-5 text-center text-sm text-maker-muted">
            尚未有審核完成的內容加入排程。
          </p>
        )}
      </section>
      <section
        id="publication"
        className="mt-5 rounded-2xl border border-maker-line bg-white p-6 shadow-panel"
        aria-labelledby="publication-heading"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-maker-blue">
              PUBLISHING
            </p>
            <h2 id="publication-heading" className="mt-1 text-xl">
              發布紀錄
            </h2>
            <p className="mb-0 text-sm text-maker-muted">
              顯示此工作區所有 Strategy 的已發布、發布中與發布失敗提案。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="rounded-full bg-stone-100 px-3 py-1 text-sm font-semibold text-maker-blue">
              {publicationHistory.length} 則
            </span>
            <button type="button" aria-label="重新整理發布紀錄" title="重新整理發布紀錄" aria-busy={publicationRefreshing}
              disabled={publicationRefreshing || !key} onClick={refreshPublicationHistory}
              className="flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-stone-100 px-3 py-2 text-sm font-semibold text-maker-blue transition hover:bg-stone-200 disabled:cursor-not-allowed disabled:opacity-50">
              <RefreshLabel refreshing={publicationRefreshing} />
            </button>
          </div>
        </div>
        {publicationHistory.length ? (
          <ul
            className="mt-4 grid h-[31.5rem] grid-auto-rows-[10rem] list-none gap-3 overflow-y-auto pr-2 [scrollbar-gutter:stable] md:grid-cols-2"
            aria-label="所有發布紀錄"
          >
            {publicationHistory.map((draft) => {
              const result = draft.payload.publish_result;
              const publishedAt = result?.published_at || null;
              const failedAt = result?.failed_at || null;
              return (
                <li key={draft.id} className="flex h-full flex-col rounded-xl border border-maker-line p-3">
                  <button
                    type="button"
                    onClick={() => beginRevision(draft)}
                    className="w-full text-left"
                  >
                    <span className="flex min-w-0 items-center justify-between gap-2">
                      <strong className="truncate">
                        {draft.payload.title || `提案 ${proposalVersion(draft)}`}
                      </strong>
                      <Pill status={draft.status} />
                    </span>
                    <p className="mb-0 mt-1 line-clamp-2 text-xs text-maker-muted">
                      {draft.payload.caption || "尚無貼文內容"}
                    </p>
                  </button>
                  <div className="mt-2 border-t border-stone-200 pt-2 text-xs">
                    {draft.status === "SUCCEEDED" && (
                      <>
                        <p className="m-0 text-maker-muted">
                          發布時間：{formatTaipeiTime(publishedAt)}
                        </p>
                        <p className="mb-0 mt-1 truncate font-mono text-xs text-emerald-700">
                          Meta 貼文 ID：{draft.external_id || result?.external_id || "尚未回傳"}
                        </p>
                      </>
                    )}
                    {draft.status === "EXECUTING" && (
                      <p className="m-0 text-maker-muted">Meta 正在處理素材與發布貼文。</p>
                    )}
                    {draft.status === "FAILED" && (
                      <>
                        <p className="m-0 text-maker-muted">
                          失敗時間：{formatTaipeiTime(failedAt)}
                        </p>
                        <p className="mb-0 mt-1 line-clamp-1 text-red-700">
                          原因：{result?.message || "此舊紀錄尚未保存失敗原因；可建立新版本後重新送審。"}
                        </p>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mb-0 mt-4 rounded-xl border border-dashed border-stone-200 bg-stone-50 p-5 text-center text-sm text-maker-muted">
            目前尚無發布紀錄。
          </p>
        )}
      </section>
      </div>
      {accountAccessOpen && <AccountAccess base={normal()} onClose={() => setAccountAccessOpen(false)} onLogin={(token, username) => {
        sessionStorage.setItem("agentApiBase", normal()); sessionStorage.setItem("agentApiKey", token); sessionStorage.setItem("agentAccountName", username);
        window.location.reload();
      }} />}
      {accountSettingsOpen && accountName && <AccountSettings base={normal()} token={key} onClose={() => setAccountSettingsOpen(false)} />}
      {settings && (
        <div className="fixed inset-0 grid place-items-center bg-maker-ink/40 p-4" onClick={(event) => { if (event.target === event.currentTarget) setSettings(false); }}>
          <form
            onSubmit={save}
            className="w-full max-w-lg rounded-2xl bg-maker-paper p-6 shadow-2xl"
          >
            <p className="m-0 font-mono text-xs font-semibold tracking-[.12em] text-maker-blue">
              CONNECTION SETTINGS
            </p>
            <h2 className="mt-1 text-2xl pb-4">後端連線設定</h2>
            <div className="space-y-4">
              <Field label="FastAPI URL">
                <input
                  className="input"
                  value={base}
                  onChange={(e) => setBase(e.target.value)}
                />
              </Field>
              <Field label="Development API key">
                <input
                  type="password"
                  className="input"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                />
              </Field>
            </div>
            {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setSettings(false)}
                className="rounded-xl bg-stone-100 px-4 py-3 font-semibold"
              >
                取消
              </button>
              <button className="rounded-xl bg-maker-blue px-4 py-3 font-semibold text-white">
                儲存設定
              </button>
            </div>
          </form>
        </div>
      )}
      </div>
      </div>
    </main>
  );
}

function Card({ title, value }) {
  return (
    <article className="min-w-0 rounded-xl border border-maker-line p-4">
      <p className="m-0 font-mono text-xs text-maker-muted">{title}</p>
      <p className="mb-0 mt-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-6">{value || "—"}</p>
    </article>
  );
}
