from datetime import datetime, timezone
import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings

from app.models import Execution, ExecutionAction, ExternalEvent, Observation

class InstagramInsightsService:
    @staticmethod
    async def fetch_media_insights(media_id: str) -> dict:
        token = settings.meta_access_token.get_secret_value() if settings.meta_access_token else ""
        if not token:
            raise RuntimeError("META_ACCESS_TOKEN 尚未設定，無法取得 Instagram Insights")

        api_ver = settings.graph_api_version

        async with httpx.AsyncClient(timeout=30.0) as client:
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

            media_type = media_data.get("media_type", "IMAGE")
            likes = media_data.get("like_count")
            comments = media_data.get("comments_count")

            if media_type == "VIDEO":
                candidate_metrics = [
                    "reach,views,saved,shares,total_interactions",
                    "reach,saved,shares,total_interactions",
                ]
            else:
                candidate_metrics = [
                    "reach,views,saved,shares,total_interactions",
                    "reach,saved,shares,total_interactions",
                    "reach,saved",
                ]

            ins_data = {}
            last_err = None
            for metric_str in candidate_metrics:
                ins_resp = await client.get(
                    f"https://graph.facebook.com/{api_ver}/{media_id}/insights",
                    params={"metric": metric_str, "access_token": token},
                )
                ins_data = ins_resp.json()
                if ins_resp.status_code == 200 and "data" in ins_data:
                    last_err = None
                    break
                last_err = ins_data

            if last_err is not None:
                raise RuntimeError(f"取得 Insights 指標失敗 ({media_type}): {last_err}")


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
    ) -> list[Observation]:
        if action.status != "SUCCEEDED" or not action.external_id:
            raise ValueError("僅有已成功發布且具備 external_id 的貼文可抓取 Insights")



        execution = db.scalar(
            select(Execution).where(
                Execution.id == action.execution_id,
                Execution.workspace_id == action.workspace_id,
            )
        )
        if not execution:
            raise ValueError("找不到對應的 Execution 紀錄")

        try:
            data = await InstagramInsightsService.fetch_media_insights(action.external_id)
            if action.published_at is None and data.get("published_timestamp"):
                action.published_at = datetime.fromisoformat(
                    data["published_timestamp"].replace("+0000", "+00:00")
                )
            observed_at = datetime.now(timezone.utc)
            data["window"] = window
            data["action_id"] = action.id

            # 1. 建立 ExternalEvent 取得 BIGINT 主鍵，並保存完整觀測快照
            event = ExternalEvent(
                workspace_id=action.workspace_id,
                provider="instagram",
                source_account=settings.meta_ig_user_id or "default",
                source_object_id=f"{action.id}:{action.external_id}",
                source_version=f"{window}:{int(observed_at.timestamp())}",
                event_type="instagram_insights",
                raw_payload=data,
                processing_status="PROCESSED",
            )
            db.add(event)
            db.flush()  # 取得 event.id (BIGINT)

            # 2. 將各項指標寫入 Observation，關聯 event.id
            metric_keys = ["reach", "views", "likes", "comments", "saved", "shares", "total_interactions"]
            created_rows: list[Observation] = []

            for key in metric_keys:
                val = data.get(key)
                if val is None:
                    continue
                obs = Observation(
                    workspace_id=action.workspace_id,
                    strategy_id=execution.strategy_id,
                    execution_id=action.execution_id,
                    metric=key,
                    value=val,
                    external_event_id=event.id,
                    observed_at=observed_at,
                    attribution_status="ATTRIBUTED",
                )
                db.add(obs)
                created_rows.append(obs)

            action.insights_last_error = None
            db.commit()
            for row in created_rows:
                db.refresh(row)
            return created_rows

        except Exception as e:
            db.rollback()
            action.insights_last_error = str(e)
            db.commit()
            raise