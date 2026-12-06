import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.agent_worker import process_due_insights_observations
from app.models import Base, Execution, ExecutionAction, Goal, Observation, Strategy, Workspace
from app.services.insights_service import InstagramInsightsService

import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

from sqlalchemy import BigInteger, create_engine, select
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker

from app.agent_worker import process_due_insights_observations
from app.models import Base, Execution, ExecutionAction, Goal, Observation, Strategy, Workspace
from app.services.insights_service import InstagramInsightsService

@compiles(BigInteger, "sqlite")
@compiles(BigInteger, "sqlite")
def _bi_to_int(element, compiler, **kw):
    return "INTEGER"

class InsightsServiceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.db = self.Session()

        ws = Workspace(id=1, name="NTUMaker", slug="ntumaker", status="active")
        goal = Goal(id=1, workspace_id=1, title="Test Goal", kpi_definition={"reach": 500})
        strategy = Strategy(id=1, workspace_id=1, goal_id=1, version=1, content="{}")
        execution = Execution(id=1, workspace_id=1, strategy_id=1, status="SUCCEEDED")
        self.action = ExecutionAction(
            id=1,
            workspace_id=1,
            execution_id=1,
            tool="meta_api",
            operation="instagram_publish",
            status="SUCCEEDED",
            content_hash="test_hash_123",
            idempotency_key="test_idem_key_1",
            external_id="17994322088859427",
            published_at=datetime.now(timezone.utc) - timedelta(hours=25),
            payload={},
        )
        self.db.add_all([ws, goal, strategy, execution, self.action])
        self.db.commit()

    def tearDown(self):
        self.db.close()

    @patch("app.services.insights_service.InstagramInsightsService.fetch_media_insights", new_callable=AsyncMock)
    async def test_collect_success_records_observations(self, mock_fetch):
        mock_fetch.return_value = {
            "media_id": "17994322088859427",
            "reach": 320,
            "likes": 25,
            "comments": 3,
            "shares": 4,
            "saved": 10,
            "total_interactions": 42,
            "fetched_at": datetime.now(timezone.utc).isoformat(),
        }

        rows = await InstagramInsightsService.collect_and_record_for_action(
            db=self.db, action=self.action, window="24h"
        )

        metrics_map = {r.metric: int(r.value) for r in rows}
        self.assertEqual(metrics_map["reach"], 320)
        self.assertEqual(metrics_map["saved"], 10)
        self.assertIsNone(self.action.insights_last_error)

    @patch("app.services.insights_service.InstagramInsightsService.fetch_media_insights", new_callable=AsyncMock)
    async def test_collect_failure_records_error_without_zero_observation(self, mock_fetch):
        mock_fetch.side_effect = RuntimeError("Meta API rate limit")

        with self.assertRaises(RuntimeError):
            await InstagramInsightsService.collect_and_record_for_action(
                db=self.db, action=self.action, window="24h"

            )


        self.assertIn("Meta API rate limit", self.action.insights_last_error)
        obs_count = len(self.db.scalars(select(Observation)).all())
        self.assertEqual(obs_count, 0)

    @patch("app.services.insights_service.InstagramInsightsService.fetch_media_insights", new_callable=AsyncMock)
    async def test_worker_24h_and_48h_windows(self, mock_fetch):
        mock_fetch.return_value = {"reach": 100, "fetched_at": datetime.now(timezone.utc).isoformat()}

        count1 = await process_due_insights_observations(self.db)
        self.assertEqual(count1, 1)
        self.assertIsNone(self.action.insights_last_error)

        count2 = await process_due_insights_observations(self.db)
        self.assertEqual(count2, 0)

        self.action.published_at = datetime.now(timezone.utc) - timedelta(hours=49)
        self.db.commit()
        count3 = await process_due_insights_observations(self.db)
        self.assertEqual(count3, 1)