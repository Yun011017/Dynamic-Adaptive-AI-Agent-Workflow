import asyncio
import httpx
from app.config import settings


async def verify_insights(media_id: str | None = None) -> None:
    token = settings.meta_access_token.get_secret_value() if settings.meta_access_token else ""
    ig_user_id = settings.meta_ig_user_id
    api_ver = settings.graph_api_version

    if not token or not ig_user_id:
        print("請先確認 backend/.env 已設定 META_ACCESS_TOKEN 與 META_IG_USER_ID")
        return

    async with httpx.AsyncClient(timeout=30.0) as client:
        # 1. 若未指定 media_id，先抓取帳號最近 3 篇貼文
        if not media_id:
            media_resp = await client.get(
                f"https://graph.facebook.com/{api_ver}/{ig_user_id}/media",
                params={
                    "fields": "id,caption,media_type,timestamp,like_count,comments_count",
                    "limit": 3,
                    "access_token": token,
                },
            )
            media_data = media_resp.json()
            if media_resp.status_code != 200 or not media_data.get("data"):
                print(f"取得貼文列表失敗: {media_data}")
                return
            print("最近貼文列表：", media_data["data"])
            target = media_data["data"][0]
            media_id = target["id"]
            media_type = target.get("media_type")
        else:
            info_resp = await client.get(
                f"https://graph.facebook.com/{api_ver}/{media_id}",
                params={"fields": "id,media_type,timestamp,like_count,comments_count", "access_token": token},
            )
            target = info_resp.json()
            media_type = target.get("media_type")

        print(f"\n準備測試 Media ID: {media_id} (類型: {media_type})")

        # 2. 依貼文類型查詢支援的 Insights 指標 (v21+ 常用指標)
        metrics = "reach,saved,shares,total_interactions"
        if media_type == "REELS":
            metrics = "reach,plays,saved,shares,total_interactions"

        ins_resp = await client.get(
            f"https://graph.facebook.com/{api_ver}/{media_id}/insights",
            params={"metric": metrics, "access_token": token},
        )
        print(f"HTTP {ins_resp.status_code} 回應：")
        print(ins_resp.json())


if __name__ == "__main__":
    asyncio.run(verify_insights())