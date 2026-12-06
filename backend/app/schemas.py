from datetime import datetime, timezone
from typing import Annotated, Literal
from urllib.parse import urlparse
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator


def _validate_video_url(value: str) -> str:
    url = value.strip()
    parsed = urlparse(url)
    if not url.startswith("https://") or not parsed.hostname or parsed.username is not None:
        raise ValueError("Video URLs must use public HTTPS without credentials")
    return url


VideoUrl = Annotated[str, AfterValidator(_validate_video_url)]


def _normalize_constraints(value: dict) -> dict:
    """Keep optional public links safe and consistent across Goal and Agent input."""
    normalized = dict(value)
    signup_url = normalized.get("signup_url")
    if signup_url is None:
        return normalized
    if not isinstance(signup_url, str):
        raise ValueError("報名入口必須是公開 HTTPS 網址")
    signup_url = signup_url.strip()
    parsed = urlparse(signup_url)
    if parsed.scheme != "https" or not parsed.netloc:
        raise ValueError("報名入口必須是公開 HTTPS 網址")
    normalized["signup_url"] = signup_url
    return normalized

class GoalCreate(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    description: str | None = None
    kpi_definition: dict = Field(default_factory=dict)
    constraints: dict = Field(default_factory=dict)

    @field_validator("constraints")
    @classmethod
    def normalize_constraints(cls, value: dict) -> dict:
        return _normalize_constraints(value)

class GoalRead(GoalCreate):
    model_config = ConfigDict(from_attributes=True)
    id: int
    workspace_id: int
    status: str
    created_at: datetime

class StrategyCreate(BaseModel):
    version: int = Field(gt=0)
    content: str = Field(min_length=1)
    rationale: str | None = None

class StrategyRead(StrategyCreate):
    model_config = ConfigDict(from_attributes=True)
    id: int
    workspace_id: int
    goal_id: int
    created_at: datetime

class FormSourceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    goal_id: int = Field(gt=0)
    apps_script_url: str = Field(min_length=1, max_length=2048)
    timezone: str = Field(default='Asia/Taipei', min_length=1, max_length=64)

    @field_validator('name')
    @classmethod
    def clean_name(cls, value):
        if not value.strip():
            raise ValueError('請輸入表單名稱')
        return value.strip()

    @field_validator('apps_script_url')
    @classmethod
    def valid_endpoint(cls, value):
        from .form_sync import validate_url
        validate_url(value.strip())
        return value.strip()

    @field_validator('timezone')
    @classmethod
    def valid_timezone(cls, value):
        from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
        try:
            ZoneInfo(value)
        except (ValueError, ZoneInfoNotFoundError):
            raise ValueError('請輸入有效時區，例如 Asia/Taipei') from None
        return value


class FormGenerateRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=255)
    goal_id: int = Field(gt=0)
    strategy_id: int | None = Field(default=None, gt=0)
    request_id: str

    _clean_name = field_validator('name')(FormSourceCreate.clean_name.__func__)

    @field_validator('request_id')
    @classmethod
    def valid_request_id(cls, value):
        from uuid import UUID
        return str(UUID(value))



class FormSourceUpdate(BaseModel):
    enabled: bool


class FormBindingCreate(BaseModel):
    source_id: str = Field(min_length=1, max_length=255)
    copy_source: Literal['人工', 'ai', 'general'] = 'general'

    @field_validator('source_id')
    @classmethod
    def normalize_source_id(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError('請選擇表單來源')
        return value


class ExecutionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    workspace_id: int
    strategy_id: int
    status: str
    result_summary: str | None
    evaluation_result: dict | None = None
    created_at: datetime


class ContentDraftCreate(BaseModel):
    """Platform-owned content draft. Provider credentials never appear here."""

    channel: Literal["instagram"] = "instagram"
    post_format: Literal["image", "reel", "mixed_carousel"] = "image"
    title: str = Field(default="未命名內容提案", min_length=1, max_length=160)
    caption: str = Field(min_length=1, max_length=2_200)
    hashtags: list[str] = Field(default_factory=list, max_length=30)
    image_requirements: list[str] = Field(default_factory=list, max_length=12)
    video_requirements: list[str] = Field(default_factory=list, max_length=12)
    image_urls: list[str] = Field(default_factory=list, max_length=10)
    video_urls: list[str] = Field(default_factory=list, max_length=10)
    video_url: VideoUrl | None = None
    signup_url: str | None = None
    carousel: bool = False
    scheduled_at: datetime | None = None
    schedule_requested: bool = False

    @field_validator("hashtags")
    @classmethod
    def normalize_hashtags(cls, values: list[str]) -> list[str]:
        cleaned: list[str] = []
        for value in values:
            tag = value.strip().lstrip("#").replace(" ", "")
            if not tag or len(tag) > 100:
                raise ValueError("Each hashtag must contain 1 to 100 non-space characters")
            if tag not in cleaned:
                cleaned.append(tag)
        return cleaned

    @field_validator("image_requirements")
    @classmethod
    def clean_image_requirements(cls, values: list[str]) -> list[str]:
        cleaned = [value.strip() for value in values if value.strip()]
        if any(len(value) > 500 for value in cleaned):
            raise ValueError("An image requirement must not exceed 500 characters")
        return cleaned

    @field_validator("video_requirements")
    @classmethod
    def clean_video_requirements(cls, values: list[str]) -> list[str]:
        cleaned = [value.strip() for value in values if value.strip()]
        if any(len(value) > 500 for value in cleaned):
            raise ValueError("A video requirement must not exceed 500 characters")
        return cleaned

    @field_validator("image_urls")
    @classmethod
    def validate_image_urls(cls, values: list[str]) -> list[str]:
        cleaned: list[str] = []
        for value in values:
            url = value.strip()
            if not url.startswith("https://"):
                raise ValueError("Image URLs must use public HTTPS")
            if url not in cleaned:
                cleaned.append(url)
        return cleaned

    @field_validator("video_urls")
    @classmethod
    def validate_video_urls(cls, values: list[str]) -> list[str]:
        cleaned: list[str] = []
        for value in values:
            url = value.strip()
            if not url.startswith("https://"):
                raise ValueError("Video URLs must use public HTTPS")
            if url not in cleaned:
                cleaned.append(url)
        return cleaned

    @field_validator("signup_url")
    @classmethod
    def validate_signup_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return _normalize_constraints({"signup_url": value})["signup_url"]

    @field_validator("scheduled_at")
    @classmethod
    def require_timezone_for_schedule(cls, value: datetime | None) -> datetime | None:
        if value is not None and value.tzinfo is None:
            raise ValueError("A scheduled time must include a timezone")
        if value is not None and value <= datetime.now(timezone.utc):
            raise ValueError("A scheduled time must be in the future")
        return value

    @model_validator(mode="after")
    def validate_carousel_assets(self):
        if self.video_url is not None:
            if "post_format" not in self.model_fields_set:
                self.post_format = "reel"
            if self.post_format == "image":
                raise ValueError("video_url requires a Reel or a mixed carousel")
            if self.video_urls and self.video_urls != [self.video_url]:
                raise ValueError("video_url and video_urls describe different media")
            self.video_urls = [self.video_url]
        if self.schedule_requested and self.scheduled_at is None:
            raise ValueError("A scheduled draft needs a scheduled time")
        if self.post_format == "image" and self.carousel and len(self.image_requirements) < 2:
            raise ValueError("A carousel needs at least two image requirements")
        if self.post_format == "image" and self.carousel and self.image_urls and len(self.image_urls) < 2:
            raise ValueError("A carousel needs at least two public image URLs when URLs are supplied")
        if self.post_format == "reel" and self.image_urls:
            raise ValueError("A Reel cannot include image URLs")
        if self.post_format == "mixed_carousel" and not self.carousel:
            raise ValueError("A mixed carousel must set carousel to true")
        if self.schedule_requested:
            if self.post_format == "reel" and len(self.video_urls) != 1:
                raise ValueError("Reel 排程需要一個公開 HTTPS 影片網址")
            if self.post_format == "mixed_carousel" and (not self.image_urls or not self.video_urls):
                raise ValueError("圖片＋影片排程需要至少一張公開圖片與一支公開影片")
            required_images = 2 if self.carousel and self.post_format == "image" else 1
            if self.post_format == "image" and len(self.image_urls) < required_images:
                if self.carousel:
                    raise ValueError("多張圖片排程需要至少兩張不同的公開 HTTPS 圖片網址")
                raise ValueError("排程需要至少一張公開 HTTPS 圖片網址")
        return self


class ContentDraftRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    workspace_id: int
    execution_id: int
    tool: str
    operation: str
    status: str
    draft_version: int
    content_hash: str
    payload: dict
    idempotency_key: str
    external_id: str | None
    created_at: datetime


class ContentDraftGenerateRequest(BaseModel):
    """Request a worker-owned draft generation; the HTTP request never invokes a model."""

    channel: Literal["instagram"] = "instagram"
    content_format: Literal["carousel", "single", "reel", "mixed_carousel"] = "carousel"
    scheduled_at: datetime | None = None
    schedule_requested: bool = False

    @field_validator("scheduled_at")
    @classmethod
    def require_timezone_for_schedule(cls, value: datetime | None) -> datetime | None:
        if value is not None and value.tzinfo is None:
            raise ValueError("A scheduled time must include a timezone")
        if value is not None and value <= datetime.now(timezone.utc):
            raise ValueError("A scheduled time must be in the future")
        return value

    @model_validator(mode="after")
    def require_time_when_scheduling(self):
        if self.schedule_requested and self.scheduled_at is None:
            raise ValueError("A scheduled draft needs a scheduled time")
        return self


class ContentDraftAssistantSuggestion(BaseModel):
    """Only the editable copy and production-direction fields may be suggested."""

    title: str = Field(min_length=1, max_length=160)
    caption: str = Field(min_length=1, max_length=2_200)
    hashtags: list[str] = Field(default_factory=list, max_length=30)
    image_requirements: list[str] = Field(default_factory=list, max_length=12)
    video_requirements: list[str] = Field(default_factory=list, max_length=12)

    @field_validator("hashtags")
    @classmethod
    def normalize_hashtags(cls, values: list[str]) -> list[str]:
        return ContentDraftCreate.normalize_hashtags(values)

    @field_validator("image_requirements")
    @classmethod
    def clean_image_requirements(cls, values: list[str]) -> list[str]:
        return ContentDraftCreate.clean_image_requirements(values)

    @field_validator("video_requirements")
    @classmethod
    def clean_video_requirements(cls, values: list[str]) -> list[str]:
        return ContentDraftCreate.clean_video_requirements(values)


class ContentDraftAssistantRequest(BaseModel):
    """A focused instruction plus the user's latest, not-yet-saved proposal."""

    message: str = Field(min_length=1, max_length=1_000)
    current_content: ContentDraftAssistantSuggestion | None = None

    @field_validator("message")
    @classmethod
    def clean_message(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("請輸入想請 Agent 協助修改的內容")
        return cleaned


class ContentDraftAssistantResponse(BaseModel):
    reply: str = Field(min_length=1, max_length=2_000)
    suggestion: ContentDraftAssistantSuggestion


class ApprovedScheduleUpdate(BaseModel):
    """Change only the release time of already-approved, unchanged content."""

    scheduled_at: datetime

    @field_validator("scheduled_at")
    @classmethod
    def require_future_timezone(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            raise ValueError("A scheduled time must include a timezone")
        if value <= datetime.now(timezone.utc):
            raise ValueError("A scheduled time must be in the future")
        return value


class UploadedMediaRead(BaseModel):
    url: str
    media_type: Literal["image", "video"]
    size_bytes: int


class MediaUploadPresignRequest(BaseModel):
    media_type: Literal["image", "video"]
    filename: str = Field(min_length=1, max_length=255)
    content_type: str = Field(min_length=1, max_length=128)
    size_bytes: int = Field(gt=0)


class MediaUploadPresignRead(BaseModel):
    asset_id: int
    url: str
    upload_url: str
    fields: dict[str, str]
    expires_in_seconds: int


class AgentRunCreate(BaseModel):
    goal_id: int = Field(gt=0)
    goal: str = Field(min_length=1, max_length=500)
    context: str = Field(default="", max_length=4_000)
    data_source: Literal["neon_form_summary"] = "neon_form_summary"
    constraints: dict = Field(default_factory=dict)

    @field_validator("constraints")
    @classmethod
    def normalize_constraints(cls, value: dict) -> dict:
        return _normalize_constraints(value)


class ImageGenerationRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=2000)
    caption: str = Field(default="", max_length=5000)
    image_requirements: str = Field(default="", max_length=2000)


class AgentRunRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    run_id: str
    goal_id: int | None
    status: str
    input_payload: dict
    output_payload: dict | None
    error_code: str | None
    error_message: str | None
    agent_provider: str
    agent_model: str
    started_at: datetime | None
    finished_at: datetime | None
    created_at: datetime

class ApprovalDecisionRequest(BaseModel):
    decision: Literal["approved", "rejected", "needs_revision"]
    reason: str | None = None
    expected_version: int | None = None


class PublishActionRequest(BaseModel):
    video_url: VideoUrl | None = None

class ApprovalRequestRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    workspace_id: int
    action_id: int
    draft_version: int
    content_hash: str
    status: str
    decision_reason: str | None
    requested_by: str
    reviewed_by: str | None
    requested_at: datetime
    decided_at: datetime | None
    expires_at: datetime | None
    campaign_name: str | None = None
    action_payload: dict | None = None
