from datetime import datetime, timezone
import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.models import Execution, ExecutionAction, Observation
from app.evaluation import evaluate_execution


class InstagramInsightsService:
    @staticmethod
    async def fetch_media_insights(media_id: str) -> dict:
        token = settings.meta_access_token.get_secret_value() if settings.meta_access_token else ""
        if not token:
            raise RuntimeError("META_ACCESS_TOKEN 尚未設定，無法取得 Instagram Insights")

        api_ver = settings.graph_api_version

        async with httpx.AsyncClient(timeout=30.0) as client:
            # 1. 取得貼文基本互動數據與類型
            media_resp = await client.get(
                f"https://graph.facebook.com/{api_ver}/{media_id}",
                params={
                    "fields": "id,media_type,timestamp,like_count,comments_count",
                    "access_token": token,
                },
            )
            media_data = media_resp.json()
            if media_resp.status_code != 200 or "id" not in media_data:
                raise RuntimeError(f"取得貼文基本資訊失敗: {media_data}")

            media_type = media_data.get("media_type", "IMAGE")
            likes = media_data.get("like_count")
            comments = media_data.get("comments_count")

            # 2. 依貼文類型向 Insights API 查詢指標
            metrics = "reach,saved,shares,total_interactions"
            if media_type == "VIDEO":
                metrics = "reach,views,saved,shares,total_interactions"

            ins_resp = await client.get(
                f"https://graph.facebook.com/{api_ver}/{media_id}/insights",
                params={"metric": metrics, "access_token": token},
            )
            ins_data = ins_resp.json()
            if ins_resp.status_code != 200 or "data" not in ins_data:
                raise RuntimeError(f"取得 Insights 指標失敗: {ins_data}")

            parsed_metrics: dict[str, int] = {}
            for item in ins_data.get("data", []):
                name = item.get("name")
                values = item.get("values") or []
                if name and values and "value" in values[0]:
                    parsed_metrics[name] = values[0]["value"]

            if "reach" not in parsed_metrics:
                raise RuntimeError(f"Meta 尚未產出 reach 指標資料: {ins_data}")

            return {
                "media_id": media_id,
                "media_type": media_type,
                "published_timestamp": media_data.get("timestamp"),
                "reach": parsed_metrics["reach"],
                "views": parsed_metrics.get("views"),
                "likes": likes,
                "comments": comments,
                "saved": parsed_metrics.get("saved"),
                "shares": parsed_metrics.get("shares"),
                "total_interactions": parsed_metrics.get("total_interactions"),
                "fetched_at": datetime.now(timezone.utc).isoformat(),
            }

    @staticmethod
    async def collect_and_record_for_action(
        db: Session,
        action: ExecutionAction,
        window: str = "manual",
        trigger_evaluation: bool = True,
    ) -> Observation:
        if action.status != "SUCCEEDED" or not action.external_id:
            raise ValueError("僅有已成功發布且具備 external_id 的貼文可抓取 Insights")

        try:
            metrics = await InstagramInsightsService.fetch_media_insights(action.external_id)
            metrics["window"] = window
            metrics["action_id"] = action.id

            # 建立新的觀測快照存入 observations
            obs = Observation(
                workspace_id=action.workspace_id,
                execution_id=action.execution_id,
                source="instagram_insights",
                metrics=metrics,
            )
            db.add(obs)

            # 清除先前的錯誤狀態
            action.insights_last_error = None
            db.commit()
            db.refresh(obs)

            # 觸發 KPI 評估重算（對齊現有 evaluation.py 流程）
            if trigger_evaluation:
                execution = db.scalar(
                    select(Execution).where(
                        Execution.id == action.execution_id,
                        Execution.workspace_id == action.workspace_id,
                    )
                )
                if execution:
                    evaluate_execution(db, execution)

            return obs

        except Exception as e:
            action.insights_last_error = str(e)
            db.commit()
            raise