"""Generate a candidate image and track it as a temporary R2 asset."""
import base64
import uuid
from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy import select

from .config import settings
from .models import Goal, MediaAsset, Strategy
from .services.media_storage import _detect_content_type, _MEDIA_TYPES, _r2_client


def generate_image_for_run(db, row):
    from .workspace_credentials import personal_secret, workspace_is_personal
    provider = getattr(row, "agent_provider", "gemini")
    if provider not in ("gemini", "openai"):
        raise ValueError("Unsupported image provider")
    if settings.personal_accounts_enabled and workspace_is_personal(db, row.workspace_id):
        google_api_key = personal_secret(db, row.workspace_id, "google_api_key" if provider == "gemini" else "openai_api_key")
    else:
        secret = settings.google_api_key if provider == "gemini" else settings.openai_api_key
        google_api_key = secret.get_secret_value() if secret else ""
    if not google_api_key or not settings.r2_enabled:
        raise RuntimeError("Image generation or R2 is not configured")
    strategy = db.scalar(select(Strategy).where(Strategy.id == row.input_payload["strategy_id"], Strategy.workspace_id == row.workspace_id))
    if strategy is None:
        raise ValueError("Strategy not found")
    goal = db.scalar(select(Goal).where(Goal.id == strategy.goal_id, Goal.workspace_id == row.workspace_id))
    if goal is None:
        raise ValueError("Goal not found")
    prompt = ("Create one Instagram post image. Use the following activity and creative direction as context. "
              "Avoid inventing event dates, locations, logos, or text.\n"
              f"Activity: {goal.title}\nBackground: {goal.description or ''}\n"
              f"Caption: {row.input_payload.get('caption', '')}\n"
              f"Visual requirements: {row.input_payload.get('image_requirements', '')}\n"
              f"Creative direction: {row.input_payload['prompt']}")
    if provider == "openai":
        response = httpx.post("https://api.openai.com/v1/images/generations",
            headers={"Authorization": f"Bearer {google_api_key}"},
            json={"model": row.agent_model, "prompt": prompt, "n": 1}, timeout=180.0)
        response.raise_for_status()
        images = response.json().get("data", [])
        if not images or not images[0].get("b64_json"):
            raise RuntimeError("Image provider did not return an image")
        inline = {"data": images[0]["b64_json"]}
    else:
        endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{row.agent_model}:generateContent"
        response = httpx.post(endpoint, headers={"x-goog-api-key": google_api_key},
            json={"contents": [{"parts": [{"text": prompt}]}], "generationConfig": {"responseModalities": ["IMAGE"], "imageConfig": {"aspectRatio": "4:5"}}}, timeout=180.0)
        response.raise_for_status()
        candidates = response.json().get("candidates", [])
        parts = candidates[0].get("content", {}).get("parts", []) if candidates else []
        inline = next((p.get("inlineData") for p in parts if p.get("inlineData")), None)
        if not inline:
            raise RuntimeError("Image provider did not return an image")
    data = base64.b64decode(inline["data"], validate=True)
    media_type = _detect_content_type(data[:32], "image")
    if not media_type or (inline.get("mimeType") and media_type != inline["mimeType"]) or not data or len(data) > settings.r2_max_upload_bytes:
        raise ValueError("Invalid generated image")
    key = f"workspaces/{row.workspace_id}/instagram/images/{uuid.uuid4().hex}{_MEDIA_TYPES['image'][media_type]}"
    client = _r2_client()
    client.put_object(Bucket=settings.r2_bucket_name, Key=key, Body=data, ContentType=media_type)
    url = f"{settings.r2_public_base_url.rstrip('/')}/{key}"
    db.add(MediaAsset(workspace_id=row.workspace_id, object_key=key, public_url=url, media_type="image",
        content_type=media_type, size_bytes=len(data), status="READY",
        expires_at=datetime.now(timezone.utc) + timedelta(hours=settings.media_upload_ttl_hours)))
    db.flush()
    return {"job_type": "IMAGE_GENERATION", "strategy_id": strategy.id, "image_url": url}
