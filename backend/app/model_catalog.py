"""Read model IDs from provider APIs using only the account's own key."""
import httpx
from fastapi import HTTPException


def list_models(provider, key, purpose):
    urls = {"gemini": "https://generativelanguage.googleapis.com/v1beta/models", "openai": "https://api.openai.com/v1/models", "claude": "https://api.anthropic.com/v1/models"}
    headers = {"x-goog-api-key": key} if provider == "gemini" else ({"Authorization": f"Bearer {key}"} if provider == "openai" else {"x-api-key": key, "anthropic-version": "2023-06-01"})
    params = {"pageSize": 1000} if provider == "gemini" else ({"limit": 1000} if provider == "claude" else {})
    found = set()
    try:
        with httpx.Client(timeout=20) as client:
            for _ in range(10):
                response = client.get(urls[provider], headers=headers, params=params)
                response.raise_for_status()
                payload = response.json()
                for item in payload.get("models" if provider == "gemini" else "data", []):
                    name = item.get("name" if provider == "gemini" else "id", "").removeprefix("models/")
                    image = ("image" in name.lower()) if provider != "claude" else False
                    if provider == "gemini" and "generateContent" not in item.get("supportedGenerationMethods", []):
                        continue
                    if name and (image if purpose == "image" else not image):
                        found.add(name)
                if provider == "gemini" and payload.get("nextPageToken"):
                    params["pageToken"] = payload["nextPageToken"]
                elif provider == "claude" and payload.get("has_more") and payload.get("last_id"):
                    params["after_id"] = payload["last_id"]
                else:
                    return sorted(found)
        raise HTTPException(502, "模型清單過長，請稍後再試")
    except httpx.HTTPStatusError as exc:
        raise HTTPException(502, f"無法載入模型清單（供應商回應 {exc.response.status_code}），請確認 key 與權限") from None
    except (httpx.RequestError, ValueError):
        raise HTTPException(502, "無法連線供應商取得模型清單，請稍後重試") from None
