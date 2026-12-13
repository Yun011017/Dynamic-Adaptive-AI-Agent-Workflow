"""Generate a safe, structured content draft from a persisted Strategy."""

from __future__ import annotations

import json
from datetime import datetime

from .agent_runner import _model_for
from .config import settings
from .models import Goal, Strategy
from .schemas import ContentDraftAssistantResponse, ContentDraftAssistantSuggestion, ContentDraftCreate


CONTENT_SYSTEM_PROMPT = """你是 NTUMaker（臺大自造者社）的資深社群行銷幹部兼首席文案。

品牌核心是「Build. Learn. Share.」：NTUMaker 是以實作會友的交流聚落與創意實驗所；歡迎零基礎、也歡迎自帶點子的同學。社群常見的真實場景包含 3D 列印、雷射切割、Arduino、ESP32、CAD、PCB、感測器與 Web 開發。

文案要親民、專業、具體而有溫度：可使用工程開發中的除錯、卡關、零件裝反或非預期狀況作為幽默，但不得空泛裝熟或過度自嘲。優先寫出實體物件、技術名詞、操作動作、觸感或現場畫面，不要用空洞的行銷形容詞。以短句、適當斷行與少量 Emoji 作為視覺引導；排版清楚好讀。

一則貼文只能有一個明確 CTA。不可為了湊文案編造日期、地點、價格、報名連結、成果數字或活動細節；只可使用提供的 Goal 與 Strategy。只有 Goal constraints 提供 signup_url 時才可使用報名 CTA；沒有時，應依策略改用追蹤、認識社群或查看活動資訊等不假設報名存在的 CTA。若資料不足，維持泛用但具體的行動呼籲，不可補造事實。"""


class ContentDraftGenerationError(RuntimeError):
    """A provider reply did not satisfy the platform's draft contract."""


def _text_content(content: object) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(
            block.get("text", "")
            for block in content
            if isinstance(block, dict) and isinstance(block.get("text"), str)
        )
    return str(content)


def _json_object(text: str) -> dict:
    candidate = text.strip()
    if candidate.startswith("```"):
        candidate = candidate.split("\n", 1)[-1]
        candidate = candidate.rsplit("```", 1)[0].strip()
    try:
        value = json.loads(candidate)
    except json.JSONDecodeError as exc:
        raise ContentDraftGenerationError("Content model did not return valid JSON") from exc
    if not isinstance(value, dict):
        raise ContentDraftGenerationError("Content model did not return an object")
    return value


def _local_draft(
    *, goal: Goal, strategy: Strategy, content_format: str, scheduled_at: datetime | None,
    schedule_requested: bool = False,
) -> ContentDraftCreate:
    direction = strategy.content.strip()
    excerpt = direction[:1_600] if direction else "以活動特色與參與者可獲得的成果為主軸。"
    signup_url = goal.constraints.get("signup_url") if isinstance(goal.constraints, dict) else None
    cta = f"報名入口：{signup_url}" if signup_url else "追蹤 NTUMaker，持續關注下一次動手實作。"
    return ContentDraftCreate(
        post_format="reel" if content_format == "reel" else "mixed_carousel" if content_format == "mixed_carousel" else "image",
        title=f"{goal.title}：{('多張圖片' if content_format == 'carousel' else '圖片＋影片' if content_format == 'mixed_carousel' else 'Reel' if content_format == 'reel' else '圖片')}內容提案",
        caption=(
            f"想更了解「{goal.title}」嗎？\n\n"
            f"{excerpt}\n\n"
            f"{cta}"
        )[:2_200],
        hashtags=["NTUMaker", "創客"],
        image_requirements=( [] if content_format == "reel" else [
            "第 1 張：4:5 直式（例如 1080×1350）封面，呈現活動主題與清楚的行動呼籲。",
            "第 2 張：4:5 直式（例如 1080×1350）學生或參與者的實作成果，呼應 Strategy 的內容方向。",
            "第 3 張：4:5 直式（例如 1080×1350）活動流程、可獲得的體驗或報名方式。",
        ] if content_format == "carousel" else [
            "單張：4:5 直式（例如 1080×1350）主視覺，呈現活動主題、實作成果與清楚的行動呼籲。"
        ] ),
        video_requirements=(
            ["一支 9:16 直式短影音，呈現活動亮點與行動呼籲。"]
            if content_format == "reel" else
            ["一支短影音，呈現學生實作過程或活動現場互動。"]
            if content_format == "mixed_carousel" else []
        ),
        image_urls=[],
        video_urls=[],
        signup_url=signup_url,
        carousel=content_format in {"carousel", "mixed_carousel"},
        scheduled_at=scheduled_at,
        schedule_requested=schedule_requested,
    )


def generate_content_draft(
    *,
    goal: Goal,
    strategy: Strategy,
    provider: str,
    model_name: str,
    content_format: str = "carousel",
    scheduled_at: datetime | None = None,
    schedule_requested: bool = False,
) -> ContentDraftCreate:
    """Return validated platform data; image URLs are never invented by a model."""
    if provider == "local":
        return _local_draft(
            goal=goal,
            strategy=strategy,
            content_format=content_format,
            scheduled_at=scheduled_at,
            schedule_requested=schedule_requested,
        )

    model = _model_for(provider, model_name, goal.workspace_id) if settings.personal_accounts_enabled else _model_for(provider, model_name)
    prompt = {
        "goal": {"title": goal.title, "description": goal.description, "constraints": goal.constraints},
        "strategy": {"id": strategy.id, "version": strategy.version, "content": strategy.content, "rationale": strategy.rationale},
        "task": "產生一份 Instagram 內容草稿。",
        "rules": [
            "只使用提供的 Goal 與 Strategy，不可編造活動日期、地點、價格、成果或數字。",
            "以繁體中文輸出。",
            "只輸出 JSON object，欄位必須是 title、caption、hashtags、image_requirements、video_requirements、carousel。",
            "title 是 8 至 60 字的繁體中文提案名稱，用來區分不同內容提案。",
            "caption 不含 hashtag；hashtags 是不含 # 的字串陣列；image_requirements 與 video_requirements 都是素材需求字串陣列。",
            "caption 請使用五段式骨架：有辨識度的標題、2 至 3 行內的開頭、約 3 個具體亮點、降低門檻的社群互動段、最後的活動資訊或 CTA。沒有提供的時間、地點、連結不得自行補上。",
            "caption 使用短句、適當斷行與少量 Emoji。開頭應從本次活動的具體物件、技術操作、現場情境或受眾痛點切入；避免『精彩』『豐富』『不容錯過』等空洞形容詞。",
            "每個亮點都需包含具體名詞或動作，例如機具、零件、程式、實作步驟、作品觸感或現場互動；工程幽默必須源自真實的除錯、卡關或物理限制。",
            "只保留一個 CTA，不要同時要求報名、追蹤、私訊、來現場等多個動作。hashtags 建議 3 至 8 個，需與本次活動直接相關且不含 #。",
            "若 Goal constraints 提供 signup_url，該網址是已提供的報名入口；CTA 應明確引導至它，且不可改寫、縮寫或自行替換網址。若未提供，禁止假設有報名入口，請依策略選擇非報名 CTA。",
            "每一項圖片素材需求都必須標示 4:5 直式比例（例如 1080×1350），並描述畫面主體、現場細節與該張圖的目的。",
            "影音素材需求需說明畫面內容、建議節奏或鏡頭重點；Reel 優先規劃 9:16 直式畫面。不要假設或輸出實際拍攝檔案網址。",
            "不可輸出 image_urls、token、帳號資訊或發布指令。",
            (
                "這是多張圖片貼文，carousel 必須為 true，且 image_requirements 必須列出至少兩張圖片的分頁需求。"
                if content_format == "carousel"
                else "這是圖片＋影片貼文，carousel 必須為 true；image_requirements 與 video_requirements 都要列出需求。"
                if content_format == "mixed_carousel"
                else "這是 Reel，carousel 必須為 false；video_requirements 必須列出單一影片需求。"
                if content_format == "reel"
                else "這是單張貼文，carousel 必須為 false，且 image_requirements 只能描述一張主視覺。"
            ),
        ],
    }
    from langchain_core.messages import HumanMessage, SystemMessage

    response = model.invoke([
        SystemMessage(content=CONTENT_SYSTEM_PROMPT),
        HumanMessage(content=json.dumps(prompt, ensure_ascii=False)),
    ])
    generated = _json_object(_text_content(response.content))
    generated.pop("image_urls", None)
    generated.pop("video_urls", None)
    generated["channel"] = "instagram"
    generated["post_format"] = "reel" if content_format == "reel" else "mixed_carousel" if content_format == "mixed_carousel" else "image"
    generated.setdefault(
        "title",
        f"{goal.title}：{('多張圖片' if content_format == 'carousel' else '圖片＋影片' if content_format == 'mixed_carousel' else 'Reel' if content_format == 'reel' else '圖片')}內容提案",
    )
    generated["carousel"] = content_format in {"carousel", "mixed_carousel"}
    generated["signup_url"] = (
        goal.constraints.get("signup_url") if isinstance(goal.constraints, dict) else None
    )
    generated["scheduled_at"] = scheduled_at
    generated["schedule_requested"] = schedule_requested
    try:
        return ContentDraftCreate.model_validate(generated)
    except Exception as exc:
        raise ContentDraftGenerationError("Content model output did not match the draft contract") from exc


def revise_content_draft_with_agent(
    *,
    goal: Goal,
    strategy: Strategy,
    current_draft: ContentDraftCreate,
    message: str,
    provider: str,
    model_name: str,
) -> ContentDraftAssistantResponse:
    """Return a suggested revision without changing the persisted proposal."""
    current = ContentDraftAssistantSuggestion(
        title=current_draft.title,
        caption=current_draft.caption,
        hashtags=current_draft.hashtags,
        image_requirements=current_draft.image_requirements,
        video_requirements=current_draft.video_requirements,
    )
    if provider == "local":
        return ContentDraftAssistantResponse(
            reply="目前使用本機模式，因此先保留原提案。連上 Gemini、OpenAI 或 Anthropic 後，Agent 就能依你的指示產生改寫建議。",
            suggestion=current,
        )

    prompt = {
        "goal": {"title": goal.title, "description": goal.description, "constraints": goal.constraints},
        "strategy": {"id": strategy.id, "version": strategy.version, "content": strategy.content, "rationale": strategy.rationale},
        "current_draft": current.model_dump(),
        "user_request": message,
        "task": "依使用者要求修訂 Instagram 內容提案，但不要直接發布或儲存。",
        "rules": [
            "以繁體中文回覆，只輸出 JSON object，欄位必須是 reply 與 suggestion。",
            "reply 為 1 至 3 句，清楚說明這次調整；suggestion 必須包含完整的 title、caption、hashtags、image_requirements、video_requirements。",
            "只能使用提供的 Goal、Strategy 與現有草稿；不得編造日期、地點、價格、活動成果、帳號或網址。",
            "不可新增、刪除、改寫或重複補回報名連結；如現有 caption 有網址，必須原樣保留。",
            "不要輸出素材網址、發布指令、token 或帳號資訊。貼文格式、排程與現有上傳素材由使用者在表單另外管理。",
            "hashtags 不含 #；若使用者的要求與既有事實衝突，保留事實並在 reply 簡短說明。",
        ],
    }
    from langchain_core.messages import HumanMessage, SystemMessage

    model = _model_for(provider, model_name, goal.workspace_id) if settings.personal_accounts_enabled else _model_for(provider, model_name)
    response = model.invoke([
        SystemMessage(content=CONTENT_SYSTEM_PROMPT),
        HumanMessage(content=json.dumps(prompt, ensure_ascii=False)),
    ])
    generated = _json_object(_text_content(response.content))
    raw_suggestion = generated.get("suggestion")
    if not isinstance(raw_suggestion, dict):
        raise ContentDraftGenerationError("Content model did not return a revision suggestion")
    merged = {**current.model_dump(), **raw_suggestion}
    try:
        suggestion = ContentDraftAssistantSuggestion.model_validate(merged)
        reply = str(generated.get("reply") or "已依你的需求整理一份可套用的修改建議。").strip()
        return ContentDraftAssistantResponse(reply=reply, suggestion=suggestion)
    except Exception as exc:
        raise ContentDraftGenerationError("Content model revision did not match the draft contract") from exc


def assistant_model_error(exc: Exception) -> tuple[int, str]:
    """Map a Content Copilot model failure to a status and a safe, actionable message."""
    seen = set()
    current = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        text = str(current)
        lowered = text.lower()
        if isinstance(current, RuntimeError):
            if text.startswith("尚未設定個人服務設定"):
                return 400, "尚未在個人 API 設定填入所選模型供應商的 API key，請先設定後再試。"
            if text == "個人設定加密尚未設定":
                return 503, "後端尚未設定 ACCOUNT_SETTINGS_ENCRYPTION_KEY，無法讀取個人 API key，請聯絡管理員。"
            if text.startswith("無法讀取個人服務設定"):
                return 503, "無法解開你儲存的 API key：目前連線的後端加密金鑰與儲存時不同。請確認連線設定的後端網址，或重新儲存 API key。"
            if text.endswith("_API_KEY is not configured for the worker"):
                return 503, "後端尚未設定所選模型供應商的 API key，請聯絡管理員。"
        if any(marker in lowered for marker in ("api key not valid", "api_key_invalid", "invalid x-api-key",
                                                    "incorrect api key", "invalid api key", "authentication_error")):
            return 400, "模型 API key 無效，請到個人 API 設定確認或重新儲存 key。"
        if isinstance(current, TimeoutError) or "timeout" in type(current).__name__.lower() \
                or "timed out" in lowered or "deadline exceeded" in lowered:
            return 504, "模型回應逾時（超過 30 秒），請稍後再試，或把要求拆小一點。"
        status = getattr(current, "status_code", None) or getattr(current, "code", None) \
            or getattr(getattr(current, "response", None), "status_code", None)
        try:
            status = int(status)
        except (TypeError, ValueError):
            status = None
        if status in (401, 403) or "permission_denied" in lowered:
            return 403, "模型 API key 沒有權限使用這個模型，請確認 key 的權限或更換模型。"
        if status == 404 or "not_found" in lowered or "is not found" in lowered:
            return 400, "找不到設定的模型，請到個人 API 設定確認模型名稱。"
        if status == 429 or "resource_exhausted" in lowered or "quota" in lowered or "rate limit" in lowered:
            return 429, "模型請求已達額度或速率限制，請稍後再試或確認帳戶額度。"
        if status in (500, 502, 503, 504):
            return 503, "模型服務暫時無法使用，請稍後再試。"
        current = current.__cause__ or current.__context__
    return 503, "Agent 無法連線至模型服務，請確認網路與模型設定後再試。"
