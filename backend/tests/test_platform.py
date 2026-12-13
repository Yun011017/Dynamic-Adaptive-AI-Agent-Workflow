"""Real PostgreSQL integration tests in a disposable schema; never drops public tables."""
import os
import secrets
import unittest
from pathlib import Path
from unittest.mock import patch

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.pool import NullPool

from app.config import settings

ROOT = Path(__file__).resolve().parents[1]
original = settings.migration_database_url or settings.database_url
# Isolated schemas require startup search_path, which Neon's pooler rejects.
original_url = make_url(original)
if original_url.host and original_url.host.endswith('.neon.tech') and '-pooler.' in original_url.host:
    original = original_url.set(host=original_url.host.replace('-pooler.', '.')).render_as_string(hide_password=False)
SCHEMA = "platform_test_" + secrets.token_hex(8)
test_url = make_url(original).update_query_dict({"options": "-csearch_path=" + SCHEMA}).render_as_string(hide_password=False)
settings.database_url = test_url
settings.migration_database_url = test_url
settings.platform_api_key = "integration-test-key"
settings.platform_workspace_slug = "development"
settings.agent_provider = "local"
settings.agent_model = "deterministic-langgraph"

# Test discovery imports other modules first, so their app.db engine may already
# point at the default database. Rebind it before importing app modules below;
# this suite must always use its own generated PostgreSQL schema.
import app.db as db
db.engine.dispose()
db.engine = db.build_engine(test_url)
db.SessionLocal.configure(bind=db.engine)
from app.db import engine, SessionLocal
from app.agent_worker import process_one_run
from app.main import app
from app.models import AgentRun, AgentRunCheckpoint, ExecutionAction, Workspace, Goal, Strategy, Execution, ExternalEvent, Observation, Member
from app.retry import read_with_retry


def setUpModule():
    # Both test classes share this module's engine and schema. Own their
    # lifecycle here, independent of unittest's alphabetical class order.
    admin = create_engine(original, poolclass=NullPool, hide_parameters=True)
    try:
        with admin.begin() as c:
            c.execute(text(f'CREATE SCHEMA "{SCHEMA}"'))
        settings.database_url = test_url
        settings.migration_database_url = test_url
        command.upgrade(Config(str(ROOT / "alembic.ini")), "head")
    except Exception:
        engine.dispose()
        with admin.begin() as c:
            c.execute(text(f'DROP SCHEMA IF EXISTS "{SCHEMA}" CASCADE'))
        raise
    finally:
        admin.dispose()


def tearDownModule():
    engine.dispose()
    assert SCHEMA.startswith("platform_test_") and len(SCHEMA) == 30
    admin = create_engine(original, poolclass=NullPool, hide_parameters=True)
    try:
        with admin.begin() as c:
            c.execute(text(f'DROP SCHEMA "{SCHEMA}" CASCADE'))
    finally:
        admin.dispose()


class PlatformTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.config = Config(str(ROOT / "alembic.ini"))
        cls.seed()
        cls.client = TestClient(app)
        cls.headers = {"Authorization": "Bearer integration-test-key"}

    @classmethod
    def seed(cls):
        with engine.begin() as c:
            c.connection.driver_connection.execute((ROOT / "seed.sql").read_text(), prepare=False)

    def test_01_health_and_auth(self):
        self.assertEqual(self.client.get("/health").json()["database"], "connected")
        self.assertEqual(self.client.get("/goals").status_code, 401)
        self.assertEqual(self.client.get("/goals", headers={"Authorization":"Bearer wrong"}).status_code, 401)
        self.assertEqual(self.client.get("/goals", headers=self.headers).status_code, 200)

    def test_image_generation_queue_and_worker(self):
        import base64
        from unittest.mock import MagicMock
        from pydantic import SecretStr
        from app.models import MediaAsset

        with SessionLocal() as session:
            tenant = session.query(Workspace).filter_by(slug="development").one().id
            goal = Goal(workspace_id=tenant, title="圖片流程測試", kpi_definition={}, constraints={})
            session.add(goal)
            session.flush()
            strategy = Strategy(workspace_id=tenant, goal_id=goal.id, version=1, content="測試策略")
            session.add(strategy)
            session.commit()
            strategy_id = strategy.id

        response = self.client.post(f"/strategies/{strategy_id}/image-generation-runs", headers=self.headers,
            json={"prompt": "電子零件插畫", "caption": "工作坊", "image_requirements": "明亮"})
        self.assertEqual(response.status_code, 202)
        run_id = response.json()["run_id"]
        image = b"\x89PNG\r\n\x1a\nsynthetic-image"
        provider_response = MagicMock()
        provider_response.json.return_value = {"candidates": [{"content": {"parts": [{"inlineData": {
            "mimeType": "image/png", "data": base64.b64encode(image).decode()}}]}}]}
        with patch("app.image_generation.httpx.post", return_value=provider_response), \
             patch("app.image_generation._r2_client") as storage, \
             patch.object(settings, "google_api_key", SecretStr("test")), \
             patch.object(type(settings), "r2_enabled", True), \
             patch.object(settings, "r2_bucket_name", "test"), \
             patch.object(settings, "r2_public_base_url", "https://media.example.test"):
            self.assertEqual(process_one_run(run_id), run_id)
            storage.return_value.put_object.assert_called_once()
        result = self.client.get(f"/agent/runs/{run_id}", headers=self.headers).json()
        self.assertEqual(result["status"], "COMPLETED")
        with SessionLocal() as session:
            asset = session.query(MediaAsset).filter_by(public_url=result["output_payload"]["image_url"]).one()
            self.assertEqual(asset.status, "READY")
            self.assertEqual(asset.workspace_id, tenant)

    def test_evaluation_followup_retry_and_refresh(self):
        from datetime import datetime, timezone
        from app import agent_worker
        with SessionLocal() as session:
            tenant = session.query(Workspace).filter_by(slug="development").one().id
            goal = Goal(workspace_id=tenant, title="Followup", kpi_definition={"reach": 100}, constraints={})
            session.add(goal); session.flush()
            strategy = Strategy(workspace_id=tenant, goal_id=goal.id, version=1, content="原策略")
            session.add(strategy); session.flush()
            execution = Execution(workspace_id=tenant, strategy_id=strategy.id, status="SUCCEEDED")
            session.add(execution); session.flush()
            event = ExternalEvent(workspace_id=tenant, provider="test", source_account="followup", source_object_id="1", source_version="1", event_type="synthetic", raw_payload={})
            session.add(event); session.flush()
            session.add(Observation(workspace_id=tenant, external_event_id=event.id, strategy_id=strategy.id, execution_id=execution.id, metric="reach", value=50, observed_at=datetime.now(timezone.utc)))
            execution_id, goal_id = execution.id, goal.id
            session.commit()
        url = f"/executions/{execution_id}/evaluation"
        first = self.client.post(url, headers=self.headers).json()
        run_id = first["next_strategy_run_id"]
        self.assertEqual(self.client.post(url, headers=self.headers).json()["next_strategy_run_id"], run_id)
        self.assertEqual(self.client.post(url + "?refresh=true", headers=self.headers).status_code, 409)
        with patch.object(agent_worker, "refresh_form_data", return_value={"status": "succeeded"}), patch.object(agent_worker, "run_agent", side_effect=RuntimeError("failed")):
            process_one_run(run_id)
        self.assertEqual(self.client.post(f"/agent/runs/{run_id}/retry", headers=self.headers).status_code, 202)
        with patch.object(agent_worker, "refresh_form_data", return_value={"status": "succeeded"}), patch.object(agent_worker, "run_agent", return_value={"reason": "ok", "content_direction": "測試建議", "form_summary": {"response_count": 0}}) as agent:
            process_one_run(run_id)
        self.assertIn("下一輪先測試", agent.call_args.kwargs["context"])
        with SessionLocal() as session:
            created = session.query(Strategy).filter_by(goal_id=goal_id, version=2).one()
            self.assertIn('source_execution_id', created.content)
        refreshed = self.client.post(url + "?refresh=true", headers=self.headers)
        self.assertNotEqual(refreshed.json()["next_strategy_run_id"], run_id)

    @unittest.skipUnless(os.environ.get("RUN_REAL_GEMINI") == "1", "requires explicit real Gemini validation")
    def test_real_gemini_evaluation_followup(self):
        import json
        from datetime import datetime, timezone
        from app import agent_worker
        with SessionLocal() as session:
            tenant = session.query(Workspace).filter_by(slug="development").one().id
            goal = Goal(workspace_id=tenant, title="測試活動宣傳", kpi_definition={"reach": 100}, constraints={})
            session.add(goal); session.flush()
            strategy = Strategy(workspace_id=tenant, goal_id=goal.id, version=1, content="以 Instagram 宣傳活動")
            session.add(strategy); session.flush()
            execution = Execution(workspace_id=tenant, strategy_id=strategy.id, status="SUCCEEDED")
            session.add(execution); session.flush()
            event = ExternalEvent(workspace_id=tenant, provider="test", source_account="gemini", source_object_id="1", source_version="1", event_type="synthetic", raw_payload={})
            session.add(event); session.flush()
            session.add(Observation(workspace_id=tenant, external_event_id=event.id, strategy_id=strategy.id, execution_id=execution.id, metric="reach", value=50, observed_at=datetime.now(timezone.utc)))
            execution_id, goal_id = execution.id, goal.id
            session.commit()
        with patch.object(settings, "agent_provider", "gemini"), patch.object(settings, "agent_model", "gemini-3.5-flash-lite"), patch.object(agent_worker, "refresh_form_data", return_value={"status": "succeeded"}):
            response = self.client.post(f"/executions/{execution_id}/evaluation", headers=self.headers)
            self.assertEqual(response.status_code, 200, response.text)
            result = response.json()
            self.assertEqual(result["recommendation_source"], "llm")
            run_id = result["next_strategy_run_id"]
            process_one_run(run_id)
            run = self.client.get(f"/agent/runs/{run_id}", headers=self.headers).json()
            self.assertEqual(run["status"], "COMPLETED", run.get("error_message"))
            self.assertTrue(run["output_payload"]["tool_called"])
            self.assertIn(result["recommendations"][0], run["input_payload"]["context"])
            with SessionLocal() as session:
                created = session.query(Strategy).filter_by(goal_id=goal_id, version=2).one()
                content = json.loads(created.content)
                self.assertTrue(content["content_direction"])
                self.assertEqual(content["source_execution_id"], execution_id)

    def test_02_api_chain_and_duplicate_version(self):
        g = self.client.post("/goals", headers=self.headers, json={"title":"Integration goal"})
        self.assertEqual(g.status_code, 201, g.text)
        s = self.client.post(f"/goals/{g.json()['id']}/strategies", headers=self.headers, json={"version":1,"content":"Draft only"})
        self.assertEqual(s.status_code, 201, s.text)
        e = self.client.post(f"/strategies/{s.json()['id']}/executions", headers=self.headers)
        self.assertEqual(e.status_code, 201, e.text)
        self.assertEqual(e.json()["status"], "QUEUED")
        duplicate = self.client.post(f"/goals/{g.json()['id']}/strategies", headers=self.headers, json={"version":1,"content":"duplicate"})
        self.assertEqual(duplicate.status_code, 409)
        self.assertNotIn("INSERT", duplicate.text)
        self.assertEqual(self.client.get(f"/executions/{e.json()['id']}",headers=self.headers).status_code,200)

    def test_03_tenant_fk_and_role_constraints(self):
        with SessionLocal() as db:
            other = Workspace(slug="other",name="Other")
            db.add(other); db.commit(); db.refresh(other)
            goal = db.query(Goal).first()
            foreign_goal_id = goal.id
            other_id = other.id
            db.add(Strategy(workspace_id=other_id,goal_id=foreign_goal_id,version=1,content="bad"))
            with self.assertRaises(IntegrityError): db.commit()
            db.rollback()
            db.add(Member(workspace_id=other_id,subject_id="bad",role="reviewer"))
            with self.assertRaises(IntegrityError): db.commit()
            db.rollback()
            own_goal=Goal(workspace_id=other_id,title="Other private goal")
            db.add(own_goal);db.commit();db.refresh(own_goal)
            self.assertEqual(self.client.get(f"/goals/{own_goal.id}",headers=self.headers).status_code,404)

    def test_04_seed_is_repeatable(self):
        def counts():
            with engine.connect() as c:
                return [c.execute(text(f"SELECT count(*) FROM {t}")).scalar_one() for t in ("workspaces","members","goals","strategies","executions")]
        before=counts();self.seed();self.seed();self.assertEqual(before,counts())

    def test_05_schema_matches_models(self):
        from alembic.autogenerate import compare_metadata
        from alembic.migration import MigrationContext
        from app.db import Base
        with engine.connect() as c:
            differences=compare_metadata(MigrationContext.configure(c,opts={"compare_type":True}),Base.metadata)
        self.assertEqual(differences,[])

    def test_06_events_and_observations_deduplicate(self):
        with SessionLocal() as db:
            tenant=db.query(Workspace).filter_by(slug="development").one().id
            values=dict(workspace_id=tenant,provider="test",source_account="account",source_object_id="response-1",source_version="v1",event_type="form_response",raw_payload={"synthetic":True})
            event=ExternalEvent(**values);db.add(event);db.commit();db.refresh(event)
            event_id=event.id
            db.add(ExternalEvent(**values))
            with self.assertRaises(IntegrityError): db.commit()
            db.rollback()
            from datetime import datetime, timezone
            metric=dict(workspace_id=tenant,external_event_id=event_id,metric="registrations",value=1,observed_at=datetime.now(timezone.utc))
            db.add(Observation(**metric));db.commit()
            db.add(Observation(**metric))
            with self.assertRaises(IntegrityError): db.commit()
            db.rollback()

    def test_07_db_outage_is_sanitized(self):
        with patch("app.main.engine.connect", side_effect=OperationalError("secret SQL",{},Exception("private driver text"))):
            result=self.client.get("/health")
        self.assertEqual(result.status_code,503)
        self.assertNotIn("private",result.text)
        self.assertIn("X-Request-ID",result.headers)

    def test_08_retry_only_transient_reads(self):
        calls=[]
        def operation():
            calls.append(1)
            if len(calls)<3: raise OperationalError("",{},Exception())
            return "ok"
        self.assertEqual(read_with_retry(operation,sleep=lambda seconds: None),"ok")
        self.assertEqual(len(calls),3)

    def test_09_repeated_migrate(self):
        command.upgrade(self.config,"head")
        with engine.connect() as c:
            self.assertEqual(c.execute(text("SELECT version_num FROM alembic_version")).scalar_one(), ScriptDirectory.from_config(self.config).get_current_head())

    def test_10_agent_run_is_saved_and_scoped(self):
        goal = self.client.post("/goals", headers=self.headers, json={"title": "Improve workshop registrations"}).json()
        response = self.client.post(
            "/agent/runs",
            headers=self.headers,
            json={
                "goal_id": goal["id"],
                "goal": "Improve workshop registrations",
                "context": "Student club event",
                "constraints": {"channel": "instagram"},
            },
        )
        self.assertEqual(response.status_code, 202, response.text)
        run = response.json()
        self.assertEqual(run["status"], "PENDING")
        self.assertEqual(run["agent_provider"], "local")
        self.assertIsNone(run["output_payload"])
        with patch("app.agent_worker.sync_once", return_value={"read": 0, "inserted": 0, "skipped": 0}):
            self.assertEqual(process_one_run(run["run_id"]), run["run_id"])
        run = self.client.get(f"/agent/runs/{run['run_id']}", headers=self.headers).json()
        self.assertEqual(run["status"], "COMPLETED")
        self.assertEqual(run["output_payload"]["goal_id"], goal["id"])
        self.assertIn("strategy_id", run["output_payload"])
        self.assertIn("form_response_ids", run["output_payload"]["data_source"])
        self.assertEqual(run["output_payload"]["form_sync"]["status"], "succeeded")
        self.assertEqual(
            self.client.get(f"/agent/runs/{run['run_id']}", headers=self.headers).status_code,
            200,
        )
        with SessionLocal() as db:
            self.assertEqual(db.query(AgentRun).filter_by(run_id=run["run_id"]).one().status, "COMPLETED")
            phases = [checkpoint.phase for checkpoint in db.query(AgentRunCheckpoint).order_by(AgentRunCheckpoint.sequence).all()]
            self.assertEqual(phases, ["RUNNING", "COMPLETED"])

    def test_10b_completed_legacy_run_can_be_saved_as_strategy(self):
        legacy_run_id = "legacy-" + secrets.token_hex(12)
        with SessionLocal.begin() as db:
            workspace_id = db.query(Workspace).filter_by(slug="development").one().id
            db.add(AgentRun(
                workspace_id=workspace_id,
                run_id=legacy_run_id,
                status="COMPLETED",
                input_payload={
                    "goal": "Legacy workshop goal",
                    "context": "Saved historical context",
                    "constraints": {"channel": "instagram"},
                },
                output_payload={
                    "target_audience": "students",
                    "content_direction": "workshop invitation",
                    "reason": "historical analysis",
                },
            ))
        response = self.client.post(
            f"/agent/runs/{legacy_run_id}/strategies", headers=self.headers
        )
        self.assertEqual(response.status_code, 200, response.text)
        output = response.json()["output_payload"]
        self.assertIsInstance(output["strategy_id"], int)
        self.assertEqual(output["strategy_version"], 1)
        self.assertEqual(response.json()["input_payload"]["goal_id"], output["goal_id"])
        repeated = self.client.post(
            f"/agent/runs/{legacy_run_id}/strategies", headers=self.headers
        )
        self.assertEqual(repeated.status_code, 200, repeated.text)
        self.assertEqual(repeated.json()["output_payload"]["strategy_id"], output["strategy_id"])


    def test_official_registration_execution_attribution(self):
        from datetime import datetime, timezone
        from app.models import FormResponse
        from app.form_sync import parse_responses, save_responses, FormSyncError
        from tests.test_registration_import import registration_payload

        with SessionLocal.begin() as db:
            tenant = db.query(Workspace).filter_by(slug='development').one().id
            goal = Goal(workspace_id=tenant, title='Synthetic club A/B registration')
            db.add(goal)
            db.flush()
            strategy = Strategy(workspace_id=tenant, goal_id=goal.id, version=1, content='Synthetic test')
            db.add(strategy)
            db.flush()
            human = Execution(workspace_id=tenant, strategy_id=strategy.id)
            ai = Execution(workspace_id=tenant, strategy_id=strategy.id)
            db.add_all([human, ai])
            db.flush()
            mapping = {'人工': human.id, 'ai': ai.id}
            other = Workspace(slug='registration-other', name='Other registration tenant')
            db.add(other)
            db.flush()
            other_id = other.id

        rows = parse_responses(registration_payload())
        with patch.object(settings, 'google_forms_execution_map', mapping):
            with SessionLocal.begin() as db:
                first = save_responses(db, rows, workspace_slug='development', source_id='club-formal')
            with SessionLocal.begin() as db:
                second = save_responses(db, rows[::-1], workspace_slug='development', source_id='club-formal')
        self.assertEqual(first, dict(read=2, inserted=2, skipped=0))
        self.assertEqual(second, dict(read=2, inserted=0, skipped=2))
        with SessionLocal() as db:
            saved = db.query(FormResponse).filter_by(source_id='club-formal').all()
            self.assertEqual(len(saved), 2)
            for response in saved:
                self.assertEqual(response.execution_id, mapping[response.copy_source])
                self.assertEqual(response.email, 'member@example.test')
                self.assertEqual(response.respondent_name, '測試社員')
                self.assertTrue(response.is_member)
                self.assertTrue(response.will_attend)
                self.assertEqual(response.submitted_at, datetime(2026, 11, 21, 2, 30, tzinfo=timezone.utc))
                event = db.get(ExternalEvent, response.external_event_id)
                self.assertEqual(event.raw_payload['answers']['文案來源'], response.copy_source)

        # Removing configuration cannot erase established attribution.
        with patch.object(settings, 'google_forms_execution_map', {}):
            with SessionLocal.begin() as db:
                save_responses(db, rows, workspace_slug='development', source_id='club-formal')
                save_responses(db, rows, workspace_slug='development', source_id='club-backfill')
        with SessionLocal() as db:
            self.assertTrue(all(row.execution_id is None for row in
                                db.query(FormResponse).filter_by(source_id='club-backfill')))
        with patch.object(settings, 'google_forms_execution_map', mapping):
            with SessionLocal.begin() as db:
                backfilled = save_responses(db, rows, workspace_slug='development', source_id='club-backfill')
            self.assertEqual(backfilled, dict(read=2, inserted=0, skipped=2))
        with SessionLocal() as db:
            backfilled_rows = db.query(FormResponse).filter_by(source_id='club-backfill').all()
            self.assertEqual(len(backfilled_rows), 2)
            for row in backfilled_rows:
                self.assertEqual(row.execution_id, mapping[row.copy_source])
        with patch.object(settings, 'google_forms_execution_map', {'人工': mapping['ai']}):
            with self.assertRaises(FormSyncError), SessionLocal.begin() as db:
                save_responses(db, rows, workspace_slug='development', source_id='club-formal')
        with patch.object(settings, 'google_forms_execution_map', mapping):
            with self.assertRaises(FormSyncError), SessionLocal.begin() as db:
                save_responses(db, rows, workspace_slug='registration-other', source_id='club-cross')
        # Database constraint also rejects a cross-tenant link without the importer.
        with self.assertRaises(IntegrityError), SessionLocal.begin() as db:
            event = ExternalEvent(workspace_id=other_id, provider='test', source_account='cross',
                                  source_object_id='cross', source_version='v1', event_type='form_response', raw_payload={})
            db.add(event)
            db.flush()
            db.add(FormResponse(workspace_id=other_id, external_event_id=event.id,
                                source_id='cross', execution_id=mapping['ai']))
            db.flush()
        with SessionLocal() as db:
            self.assertEqual(db.query(FormResponse).filter_by(source_id='club-cross').count(), 0)
            for response in db.query(FormResponse).filter_by(source_id='club-formal'):
                self.assertEqual(response.execution_id, mapping[response.copy_source])

    def test_form_binding_api_backfills_and_controls_future_imports(self):
        from app.models import FormResponse, FormExecutionBinding
        from app.form_sync import parse_responses, save_responses
        from tests.test_registration_import import registration_payload
        with SessionLocal.begin() as db:
            tenant = db.query(Workspace).filter_by(slug='development').one().id
            goal = Goal(workspace_id=tenant, title='UI form binding test')
            db.add(goal)
            db.flush()
            strategy = Strategy(workspace_id=tenant, goal_id=goal.id, version=1, content='UI attribution')
            db.add(strategy)
            db.flush()
            first = Execution(workspace_id=tenant, strategy_id=strategy.id)
            second = Execution(workspace_id=tenant, strategy_id=strategy.id)
            db.add_all([first, second])
            db.flush()
            execution_id, other_id, strategy_id = first.id, second.id, strategy.id
        payload = registration_payload()
        with patch.object(settings, 'google_forms_execution_map', {}):
            with SessionLocal.begin() as db:
                save_responses(db, parse_responses(payload), workspace_slug='development', source_id='ui-form-source')
        self.assertEqual(self.client.get('/form-sources').status_code, 401)
        listed = self.client.get('/form-sources', headers=self.headers)
        self.assertEqual(listed.status_code, 200)
        self.assertNotIn('member@example.test', listed.text)
        self.assertNotIn('測試社員', listed.text)
        executions = self.client.get(f'/strategies/{strategy_id}/executions', headers=self.headers).json()
        self.assertEqual({row['id'] for row in executions}, {execution_id, other_id})
        binding = dict(source_id='ui-form-source', copy_source='人工')
        path = f'/executions/{execution_id}/form-bindings'
        result = self.client.post(path, headers=self.headers, json=binding)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()['backfilled'], 1)
        repeated = self.client.post(path, headers=self.headers, json=binding)
        self.assertEqual(repeated.json()['backfilled'], 0)
        conflict = self.client.post(f'/executions/{other_id}/form-bindings', headers=self.headers, json=binding)
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(self.client.post(path, headers=self.headers, json={**binding, 'source_id': 'missing'}).status_code, 404)
        self.assertEqual(self.client.post(path, headers=self.headers, json={**binding, 'copy_source': 'unknown'}).status_code, 422)
        self.assertEqual(self.client.post(path, headers=self.headers, json={**binding, 'source_id': '  '}).status_code, 422)
        self.assertEqual(self.client.post('/executions/999999999/form-bindings', headers=self.headers, json=binding).status_code, 404)
        # Later responses use DB binding even if the old env mapping differs.
        payload['data']['人工'].append({**payload['data']['人工'][0], '時間戳記': '2026-11-21T11:30:00+08:00'})
        with patch.object(settings, 'google_forms_execution_map', {'人工': other_id}):
            with SessionLocal.begin() as db:
                saved = save_responses(db, parse_responses(payload), workspace_slug='development', source_id='ui-form-source')
        self.assertEqual(saved, dict(read=3, inserted=1, skipped=2))
        with SessionLocal() as db:
            rows = db.query(FormResponse).filter_by(source_id='ui-form-source').all()
            self.assertEqual(len(rows), 3)
            for row in rows:
                self.assertEqual(row.execution_id, execution_id if row.copy_source == '人工' else None)
            self.assertEqual(db.query(FormExecutionBinding).filter_by(source_id='ui-form-source').count(), 1)
        with SessionLocal.begin() as db:
            other = Workspace(slug='ui-binding-other', name='Isolated UI tenant')
            db.add(other)
        with patch.object(settings, 'platform_workspace_slug', 'ui-binding-other'):
            self.assertEqual(self.client.post(path, headers=self.headers, json=binding).status_code, 404)
            self.assertNotIn('ui-form-source', self.client.get('/form-sources', headers=self.headers).text)

    def test_generated_form_creation_binding_and_sync(self):
        from app.models import FormResponse
        with SessionLocal.begin() as db:
            tenant = db.query(Workspace).filter_by(slug='development').one().id
            goal = Goal(workspace_id=tenant, title='Generated form activity')
            db.add(goal)
            db.flush()
            strategy = Strategy(workspace_id=tenant, goal_id=goal.id, version=1, content='Form test')
            db.add(strategy)
            db.flush()
            execution = Execution(workspace_id=tenant, strategy_id=strategy.id)
            db.add(execution)
            db.flush()
            goal_id, execution_id = goal.id, execution.id
        metadata = dict(form_url='https://docs.google.com/forms/d/e/example/viewform',
                        form_edit_url='https://docs.google.com/forms/d/example/edit',
                        spreadsheet_url='https://docs.google.com/spreadsheets/d/' + 'a' * 30 + '/edit',
                        spreadsheet_id='a' * 30)
        payload = dict(name='Generated registration', goal_id=goal_id,
                       request_id='12345678-1234-4234-8234-123456789abc')
        path = '/form-source-configs/generate'
        with patch('app.form_factory.call_factory', return_value=(metadata,
                'https://script.google.com/macros/s/test/exec?token=private-sync-token')) as factory, \
             patch('app.form_factory.generate_form_spec', return_value={}):
            self.assertEqual(self.client.post(path, json=payload).status_code, 401)
            self.assertEqual(self.client.post(path, headers=self.headers,
                                             json={**payload, 'goal_id': 99999999}).status_code, 404)
            factory.assert_not_called()
            created = self.client.post(path, headers=self.headers, json=payload)
            self.assertEqual(created.status_code, 201, created.text)
            source = created.json()
            self.assertEqual(source['generated_form'], metadata)
            self.assertNotIn('private-sync-token', created.text)
            self.assertEqual(self.client.post(path, headers=self.headers, json=payload).json()['id'], source['id'])
            factory.assert_called_once()
            self.assertEqual(self.client.post(path, headers=self.headers,
                                             json={**payload, 'copy_source': '人工'}).status_code, 422)
        listed = self.client.get('/form-sources', headers=self.headers).json()
        self.assertEqual([item['copy_source'] for item in listed if item['source_id'] == source['source_id']], ['general'])
        bind_path = f'/executions/{execution_id}/form-bindings'
        self.assertEqual(self.client.post(bind_path, headers=self.headers,
            json=dict(source_id=source['source_id'], copy_source='人工')).status_code, 409)
        self.assertEqual(self.client.post(bind_path, headers=self.headers,
            json=dict(source_id=source['source_id'])).status_code, 200)
        responses = [['姓名', '是否是社員', '時間戳記'], ['測試', '是', '2026-12-06T10:00:00Z']]
        with patch('app.form_sync.fetch_table', return_value=responses):
            sync_path = f"/form-source-configs/{source['id']}/sync"
            first = self.client.post(sync_path, headers=self.headers)
            self.assertEqual(first.status_code, 200, first.text)
            self.assertEqual(first.json()['inserted'], 1)
            self.assertEqual(self.client.post(sync_path, headers=self.headers).json()['inserted'], 0)
        with SessionLocal() as db:
            row = db.query(FormResponse).filter_by(source_id=source['source_id']).one()
            self.assertEqual(row.execution_id, execution_id)
            self.assertIsNone(row.copy_source)
            self.assertTrue(row.is_member)
            self.assertEqual(row.respondent_name, '測試')

    def test_z_registered_form_sources_are_activity_scoped(self):
        from app.models import FormResponse, FormSource
        from app.form_summary import get_form_summary
        from app.form_sync import FormSyncError, sync_once
        from tests.test_registration_import import registration_payload
        with SessionLocal.begin() as db:
            tenant = db.query(Workspace).filter_by(slug='development').one().id
            goals = [Goal(workspace_id=tenant, title='Source activity A'), Goal(workspace_id=tenant, title='Source activity B')]
            db.add_all(goals)
            db.flush()
            goal_a, goal_b = [goal.id for goal in goals]
            strategies = [Strategy(workspace_id=tenant, goal_id=goal.id, version=1, content='source registry') for goal in goals]
            db.add_all(strategies)
            db.flush()
            executions = [Execution(workspace_id=tenant, strategy_id=strategy.id) for strategy in strategies]
            db.add_all(executions)
            db.flush()
            execution_a, execution_b = [execution.id for execution in executions]
            other = Workspace(slug='source-registry-other', name='Other source workspace')
            db.add(other)
        endpoint_a = 'https://script.google.com/macros/s/source-a/exec?token=private-token'
        endpoint_b = 'https://script.google.com/macros/s/source-b/exec'
        def create(name, goal, url):
            return self.client.post('/form-source-configs', headers=self.headers,
                                    json=dict(name=name, goal_id=goal, apps_script_url=url, timezone='Asia/Taipei'))
        self.assertEqual(self.client.get('/form-source-configs').status_code, 401)
        self.assertEqual(create('bad', goal_a, 'https://forms.gle/test').status_code, 422)
        self.assertEqual(create('missing', 999999999, endpoint_a).status_code, 404)
        created_a = create('Activity A forms', goal_a, endpoint_a)
        self.assertEqual(created_a.status_code, 201, created_a.text)
        created_b = create('Activity B forms', goal_b, endpoint_b)
        self.assertEqual(created_b.status_code, 201, created_b.text)
        a, b = created_a.json(), created_b.json()
        self.assertNotIn('private-token', created_a.text)
        self.assertNotEqual(a['source_id'], b['source_id'])
        self.assertEqual(create('duplicate', goal_b, endpoint_a).status_code, 409)
        listed = self.client.get('/form-sources', headers=self.headers).json()
        self.assertEqual(len([row for row in listed if row.get('source_id') == a['source_id']]), 2)
        # Sources can be bound before any response exists, but only within their activity.
        binding = dict(source_id=a['source_id'], copy_source='人工')
        self.assertEqual(self.client.post(f'/executions/{execution_b}/form-bindings', headers=self.headers, json=binding).status_code, 409)
        self.assertEqual(self.client.post(f'/executions/{execution_a}/form-bindings', headers=self.headers, json=binding).status_code, 200)
        payload = registration_payload()
        for rows in payload['data'].values():
            rows[0]['時間戳記'] = '2026/11/21 上午 10:30:00'
        path_a, path_b = f"/form-source-configs/{a['id']}", f"/form-source-configs/{b['id']}"
        with patch('app.form_sync.fetch_table', return_value=payload) as fetch:
            result = self.client.post(path_a + '/sync', headers=self.headers)
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(result.json(), dict(read=2, inserted=2, skipped=0))
            fetch.assert_called_once_with(endpoint_a)
            self.assertEqual(self.client.post(path_a + '/sync', headers=self.headers).json()['inserted'], 0)
            self.assertEqual(self.client.post(path_b + '/sync', headers=self.headers).json()['inserted'], 2)
        with SessionLocal() as db:
            saved = db.query(FormResponse).filter_by(source_id=a['source_id']).all()
            self.assertEqual(len(saved), 2)
            for row in saved:
                self.assertEqual(row.submitted_at.hour, 2)
                self.assertEqual(row.execution_id, execution_a if row.copy_source == '人工' else None)
        self.assertEqual(get_form_summary(workspace_id=tenant, goal_id=goal_a)['response_count'], 2)
        self.assertEqual(get_form_summary(workspace_id=tenant, goal_id=goal_b)['response_count'], 2)
        self.assertEqual(get_form_summary(workspace_id=tenant, goal_id=999999999)['response_count'], 0)
        from app.agent_worker import load_strategy_context
        with SessionLocal() as db:
            _, refs = load_strategy_context(db, workspace_id=tenant, goal_id=goal_a)
            self.assertEqual(len(refs['form_response_ids']), 2)
        # Legacy imports that already point at another activity cannot be adopted.
        with patch.object(settings, 'google_forms_apps_script_url', 'https://script.google.com/macros/s/legacy-linked/exec'), \
             patch.object(settings, 'google_forms_source_id', a['source_id']):
            self.assertEqual(create('Wrong activity', goal_b, settings.google_forms_apps_script_url).status_code, 409)
        # Google failures are sanitized and leave previously saved responses intact.
        with patch('app.form_sync.fetch_table', side_effect=FormSyncError('Cannot read Apps Script')):
            self.assertEqual(self.client.post(path_a + '/sync', headers=self.headers).status_code, 502)
        self.assertEqual(get_form_summary(workspace_id=tenant, goal_id=goal_a)['response_count'], 2)
        self.assertEqual(self.client.patch(path_b, headers=self.headers, json={'enabled': False}).status_code, 200)
        self.assertEqual(self.client.post(path_b + '/sync', headers=self.headers).status_code, 409)
        with patch('app.form_sources.sync_registered_source', return_value=dict(read=2, inserted=0, skipped=2)) as sync:
            self.assertEqual(sync_once(workspace_id=tenant, goal_id=goal_a)['read'], 2)
            sync.assert_called_once_with(a['id'], tenant)
            sync.reset_mock()
            self.assertEqual(sync_once(workspace_id=tenant, goal_id=goal_b)['read'], 0)
            sync.assert_not_called()
        self.assertEqual(self.client.patch(path_b, headers=self.headers, json={'enabled': True}).status_code, 200)
        # Adopting the original .env URL retains its identity instead of importing duplicates.
        with patch.object(settings, 'google_forms_apps_script_url', 'https://script.google.com/macros/s/adopt/exec'), \
             patch.object(settings, 'google_forms_source_id', 'adopt-existing'):
            adopted = create('Adopt legacy', goal_a, settings.google_forms_apps_script_url)
            self.assertEqual(adopted.status_code, 201, adopted.text)
            self.assertEqual(adopted.json()['source_id'], 'adopt-existing')
        with patch.object(settings, 'platform_workspace_slug', 'source-registry-other'):
            self.assertEqual(self.client.get('/form-source-configs', headers=self.headers).json(), [])
            self.assertEqual(self.client.post(path_a + '/sync', headers=self.headers).status_code, 404)
            self.assertEqual(self.client.patch(path_a, headers=self.headers, json={'enabled': False}).status_code, 404)
            self.assertEqual(create('foreign activity', goal_a, endpoint_a).status_code, 404)

    def test_11_form_ingestion_is_idempotent(self):
        from app.form_sync import parse_responses, save_responses, PROVIDER
        rows = parse_responses([['時間戳記', 'test', 'temp'], ['2026-10-31T00:00:00Z', 1, 2], ['2026-10-31T01:00:00Z', 3, 4]])
        with SessionLocal.begin() as db:
            first = save_responses(db, rows, workspace_slug='development', source_id='integration-form')
        with SessionLocal.begin() as db:
            second = save_responses(db, rows[::-1], workspace_slug='development', source_id='integration-form')
        self.assertEqual(first, dict(read=2, inserted=2, skipped=0))
        self.assertEqual(second, dict(read=2, inserted=0, skipped=2))
        with SessionLocal() as db:
            self.assertEqual(db.query(ExternalEvent).filter_by(provider=PROVIDER, source_account='integration-form').count(), 2)

    def test_12_form_summary_is_scoped_and_used_by_agent(self):
        from app.form_summary import get_form_summary
        from app.form_sync import parse_responses, save_responses
        from app.agent_runner import run_agent
        rows = parse_responses([['test', 'temp', 'Email'], [1, 2, 'private@example.test'], [3, 4, 'other@example.test']])
        with SessionLocal.begin() as db:
            save_responses(db, rows, workspace_slug='development', source_id='summary-integration')
            save_responses(db, rows, workspace_slug='development', source_id='other-form')
            other = Workspace(slug='summary-empty', name='Other workspace')
            db.add(other)
            db.flush()
            other_id = other.id
        with patch.object(settings, 'google_forms_source_id', 'summary-integration'):
            summary = get_form_summary()
            self.assertEqual(summary['response_count'], 2)
            self.assertEqual(summary['storage_table'], 'form_responses')
            self.assertEqual(summary['membership'], dict(yes=0, no=0, unknown=2))
            self.assertNotIn('Email', str(summary))
            self.assertEqual(get_form_summary(workspace_id=other_id)['response_count'], 0)
            self.assertEqual(run_agent(goal='test', context='', constraints={})['form_summary'], summary)


    def test_13_structured_fields_are_saved_and_remapped(self):
        from app.form_sync import parse_responses, save_responses
        from app.models import FormResponse
        rows = parse_responses([['是否是社員', '是否要參加', '學校', '系級', '參加的活動', '時間戳記'],
                                ['是', '不參加', '臺大', '資工二', '物聯網工作坊', '2026-10-31T00:00:00Z']])
        with SessionLocal.begin() as db:
            first = save_responses(db, rows, workspace_slug='development', source_id='structured-test')
        with SessionLocal.begin() as db:
            second = save_responses(db, rows, workspace_slug='development', source_id='structured-test')
        self.assertEqual(first['inserted'], 1)
        self.assertEqual(second['inserted'], 0)
        with SessionLocal() as db:
            result = db.query(FormResponse).filter_by(source_id='structured-test').one()
            self.assertTrue(result.is_member)
            self.assertFalse(result.will_attend)
            self.assertEqual(result.school, '臺大')
            self.assertEqual(result.department_grade, '資工二')
            self.assertEqual(result.activity_name, '物聯網工作坊')
            self.assertIsNotNone(result.submitted_at)
        from app.form_summary import get_form_summary
        with patch.object(settings, 'google_forms_source_id', 'structured-test'):
            summary = get_form_summary()
            self.assertEqual(summary['membership']['yes'], 1)
            self.assertEqual(summary['attendance']['no'], 1)
            self.assertEqual(summary['activities'], {'物聯網工作坊': 1})
            self.assertEqual(summary['schools'], {'臺大': 1})
            self.assertEqual(summary['department_grades'], {'資工二': 1})
        # A remapping of existing source data refreshes typed fields without duplicating raw events.
        with patch.object(settings, 'google_forms_member_column', 'missing'):
            with SessionLocal.begin() as db:
                save_responses(db, rows, workspace_slug='development', source_id='structured-test')
        with SessionLocal() as db:
            self.assertIsNone(db.query(FormResponse).filter_by(source_id='structured-test').one().is_member)


    def test_14_sync_write_failure_rolls_back_and_agent_uses_saved_data(self):
        from app.form_sync import parse_responses, save_responses, PROVIDER
        from app.models import FormResponse
        original_save = save_responses
        rows = parse_responses([['test'], [1], [2]])
        with SessionLocal.begin() as db:
            save_responses(db, rows, workspace_slug='development', source_id='fallback-integration')
        def fail_after_writes(db, responses, **kwargs):
            original_save(db, responses, **kwargs)
            raise RuntimeError('SECRET simulated DB failure')
        with patch.object(settings, 'google_forms_source_id', 'fallback-integration'):
            goal = self.client.post('/goals', headers=self.headers, json={'title': 'Verify sync fallback'}).json()
            response = self.client.post('/agent/runs', headers=self.headers, json={'goal_id': goal['id'], 'goal': 'Verify sync fallback'})
            self.assertEqual(response.status_code, 202)
            run_id = response.json()['run_id']
            with patch('app.form_sync.fetch_table', return_value=[['test'], [1], [2], [3]]), patch('app.form_sync.save_responses', side_effect=fail_after_writes):
                self.assertEqual(process_one_run(run_id), run_id)
            result = self.client.get(f'/agent/runs/{run_id}', headers=self.headers).json()
        self.assertEqual(result['status'], 'COMPLETED')
        self.assertEqual(result['output_payload']['form_summary']['response_count'], 2)
        self.assertTrue(result['output_payload']['form_sync']['fallback_used'])
        self.assertNotIn('SECRET', str(result['output_payload']))
        with SessionLocal() as db:
            self.assertEqual(db.query(ExternalEvent).filter_by(provider=PROVIDER, source_account='fallback-integration').count(), 2)
            self.assertEqual(db.query(FormResponse).filter_by(source_id='fallback-integration').count(), 2)

    def test_15_content_drafts_are_versioned_scheduled_and_idempotent(self):
        goal = self.client.post("/goals", headers=self.headers, json={"title": "Draft integration goal"}).json()
        strategy = self.client.post(
            f"/goals/{goal['id']}/strategies",
            headers=self.headers,
            json={"version": 1, "content": "Show hands-on projects"},
        ).json()
        payload = {
            "channel": "instagram",
            "caption": "Build your first project with us",
            "hashtags": ["NTUMaker", "Arduino", "NTUMaker"],
            "image_requirements": ["1080 by 1080 cover showing a student project"],
            "image_urls": ["https://images.example.test/cover.jpg"],
            "scheduled_at": "2030-01-02T18:30:00+08:00",
            "schedule_requested": True,
        }
        created = self.client.post(
            f"/strategies/{strategy['id']}/content-drafts", headers=self.headers, json=payload
        )
        self.assertEqual(created.status_code, 201, created.text)
        draft = created.json()
        self.assertEqual(draft["status"], "SCHEDULED")
        self.assertEqual(draft["draft_version"], 1)
        self.assertEqual(draft["payload"]["hashtags"], ["NTUMaker", "Arduino"])
        self.assertEqual(draft["payload"]["meta_adapter_payload"]["caption"], "Build your first project with us\n\n#NTUMaker #Arduino")
        duplicate = self.client.post(
            f"/strategies/{strategy['id']}/content-drafts", headers=self.headers, json=payload
        )
        self.assertEqual(duplicate.status_code, 201, duplicate.text)
        self.assertEqual(duplicate.json()["id"], draft["id"])
        revised = self.client.post(
            f"/content-drafts/{draft['id']}/versions",
            headers=self.headers,
            json={**payload, "caption": "Build something real with us", "scheduled_at": None, "schedule_requested": False},
        )
        self.assertEqual(revised.status_code, 201, revised.text)
        self.assertEqual(revised.json()["draft_version"], 2)
        self.assertEqual(revised.json()["status"], "DRAFT")
        with SessionLocal() as db:
            previous = db.get(ExecutionAction, draft["id"])
            self.assertEqual(previous.status, "SUPERSEDED")
            self.assertEqual(db.query(Execution).filter_by(strategy_id=strategy["id"]).count(), 1)

    def test_16_latest_strategy_includes_same_goal_draft_history(self):
        goal = self.client.post(
            "/goals", headers=self.headers, json={"title": "Shared draft history goal"}
        ).json()
        first_strategy = self.client.post(
            f"/goals/{goal['id']}/strategies",
            headers=self.headers,
            json={"version": 1, "content": "First direction"},
        ).json()
        draft = self.client.post(
            f"/strategies/{first_strategy['id']}/content-drafts",
            headers=self.headers,
            json={
                "channel": "instagram",
                "caption": "A saved proposal from the first strategy version",
                "image_requirements": ["cover"],
                "image_urls": ["https://images.example.test/cover.jpg"],
            },
        )
        self.assertEqual(draft.status_code, 201, draft.text)
        latest_strategy = self.client.post(
            f"/goals/{goal['id']}/strategies",
            headers=self.headers,
            json={"version": 2, "content": "Second direction"},
        ).json()

        listed = self.client.get(
            f"/strategies/{latest_strategy['id']}/content-drafts",
            headers=self.headers,
        )
        self.assertEqual(listed.status_code, 200, listed.text)
        self.assertEqual([item["id"] for item in listed.json()], [draft.json()["id"]])

    def test_16b_publication_history_is_workspace_wide(self):
        # Other integration tests publish into development. Use an independent
        # workspace so this test can assert the complete history exactly.
        slug = "publication-history-" + secrets.token_hex(8)
        with SessionLocal.begin() as db:
            db.add(Workspace(slug=slug, name="Publication history test", status="active"))
        workspace_patch = patch.object(settings, "platform_workspace_slug", slug)
        workspace_patch.start()
        self.addCleanup(workspace_patch.stop)
        first_goal = self.client.post(
            "/goals", headers=self.headers, json={"title": "Published one"}
        ).json()
        second_goal = self.client.post(
            "/goals", headers=self.headers, json={"title": "Published two"}
        ).json()
        first_strategy = self.client.post(
            f"/goals/{first_goal['id']}/strategies",
            headers=self.headers,
            json={"version": 1, "content": "First strategy"},
        ).json()
        second_strategy = self.client.post(
            f"/goals/{second_goal['id']}/strategies",
            headers=self.headers,
            json={"version": 1, "content": "Second strategy"},
        ).json()

        def create_draft(strategy_id, caption):
            response = self.client.post(
                f"/strategies/{strategy_id}/content-drafts",
                headers=self.headers,
                json={
                    "channel": "instagram",
                    "caption": caption,
                    "image_requirements": ["cover"],
                    "image_urls": ["https://images.example.test/cover.jpg"],
                },
            )
            self.assertEqual(response.status_code, 201, response.text)
            return response.json()

        first_draft = create_draft(first_strategy["id"], "Published draft")
        second_draft = create_draft(second_strategy["id"], "Failed draft")
        with SessionLocal() as db:
            first_action = db.get(ExecutionAction, first_draft["id"])
            second_action = db.get(ExecutionAction, second_draft["id"])
            first_action.status = "SUCCEEDED"
            second_action.status = "FAILED"
            db.commit()

        history = self.client.get(
            "/content-drafts/publication-history", headers=self.headers
        )
        self.assertEqual(history.status_code, 200, history.text)
        self.assertEqual(
            {item["id"] for item in history.json()},
            {first_draft["id"], second_draft["id"]},
        )

    def test_17_strategy_regeneration_versions_and_draft_links(self):
        goal = self.client.post(
            "/goals", headers=self.headers, json={"title": "Versioned strategy goal"}
        ).json()

        def create_run():
            return self.client.post(
                "/agent/runs",
                headers=self.headers,
                json={
                    "goal_id": goal["id"],
                    "goal": goal["title"],
                    "context": "Keep the same campaign context",
                    "constraints": {"channel": "instagram"},
                },
            ).json()

        first_run = create_run()
        self.assertEqual(process_one_run(first_run["run_id"]), first_run["run_id"])
        first = self.client.get(
            f"/agent/runs/{first_run['run_id']}", headers=self.headers
        ).json()
        first_strategy_id = first["output_payload"]["strategy_id"]
        first_content_run_id = self.client.post(
            f"/strategies/{first_strategy_id}/content-draft-runs",
            headers=self.headers,
            json={"channel": "instagram", "content_format": "carousel"},
        ).json()["run_id"]
        self.assertEqual(process_one_run(first_content_run_id), first_content_run_id)

        second_run = create_run()
        self.assertEqual(process_one_run(second_run["run_id"]), second_run["run_id"])
        second = self.client.get(
            f"/agent/runs/{second_run['run_id']}", headers=self.headers
        ).json()
        second_strategy_id = second["output_payload"]["strategy_id"]
        second_content_run_id = self.client.post(
            f"/strategies/{second_strategy_id}/content-draft-runs",
            headers=self.headers,
            json={"channel": "instagram", "content_format": "carousel"},
        ).json()["run_id"]
        self.assertEqual(process_one_run(second_content_run_id), second_content_run_id)

        self.assertNotEqual(first_strategy_id, second_strategy_id)
        self.assertEqual(first["output_payload"]["strategy_version"], 1)
        self.assertEqual(second["output_payload"]["strategy_version"], 2)
        with SessionLocal() as db:
            actions = (
                db.query(ExecutionAction)
                .join(Execution, Execution.id == ExecutionAction.execution_id)
                .filter(Execution.strategy_id.in_([first_strategy_id, second_strategy_id]))
                .all()
            )
            self.assertEqual(
                {action.payload["strategy_id"] for action in actions},
                {first_strategy_id, second_strategy_id},
            )


if __name__ == "__main__":
    unittest.main()


class PersonalAccountPublishFlowTests(unittest.TestCase):
    """Register -> login -> save keys -> draft -> approve -> publish, in both auth modes."""

    @classmethod
    def setUpClass(cls):
        from cryptography.fernet import Fernet
        from pydantic import SecretStr
        from app.accounts import router as accounts_router
        PlatformTests.setUpClass()
        cls.patches = [
            patch.object(settings, "personal_accounts_enabled", True),
            patch.object(settings, "account_settings_encryption_key", SecretStr(Fernet.generate_key().decode())),
            patch.object(settings, "meta_access_token", SecretStr("SHARED_TOKEN")),
            patch.object(settings, "meta_ig_user_id", "SHARED_IG"),
            patch("app.services.approval_service.validate_action_media", lambda action: None),
        ]
        for item in cls.patches:
            item.start()
            cls.addClassCleanup(item.stop)
        if not any(getattr(route, "path", "") == "/accounts/register" for route in app.routes):
            app.include_router(accounts_router)
        cls.client = TestClient(app)

    def publish(self, headers, *, via_worker, expect_success=True):
        import asyncio
        from datetime import datetime, timedelta, timezone
        import httpx
        from app.agent_worker import process_scheduled_publishing

        goal = self.client.post("/goals", headers=headers, json={"title": "發文流程"})
        self.assertEqual(goal.status_code, 201, goal.text)
        strategy = self.client.post(f"/goals/{goal.json()['id']}/strategies", headers=headers,
                                    json={"version": 1, "content": "策略"})
        self.assertEqual(strategy.status_code, 201, strategy.text)
        later = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
        draft = self.client.post(f"/strategies/{strategy.json()['id']}/content-drafts", headers=headers, json={
            "caption": "測試貼文", "image_urls": ["https://media.example.test/a.jpg"], "scheduled_at": later})
        self.assertEqual(draft.status_code, 201, draft.text)
        action_id = draft.json()["id"]
        approval = self.client.post(f"/actions/{action_id}/approval-requests", headers=headers)
        self.assertEqual(approval.status_code, 201, approval.text)
        decided = self.client.post(f"/approval-requests/{approval.json()['id']}/decision", headers=headers,
                                   json={"decision": "approved"})
        self.assertEqual(decided.status_code, 200, decided.text)
        with SessionLocal() as session:
            action = session.get(ExecutionAction, action_id)
            self.assertEqual(action.status, "SCHEDULED")
            payload = dict(action.payload)
            payload["scheduled_at"] = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
            action.payload = payload
            session.commit()

        calls = []
        async def fake_post(client, url, data=None, **kwargs):
            calls.append((url.rsplit("/", 2)[-2], (data or {}).get("access_token")))
            return httpx.Response(200, json={"id": "meta-1"}, request=httpx.Request("POST", url))
        async def fake_get(client, url, params=None, **kwargs):
            return httpx.Response(200, json={"status_code": "FINISHED"}, request=httpx.Request("GET", url))
        async def no_sleep(_seconds):
            return None
        with patch.object(httpx.AsyncClient, "post", fake_post), patch.object(httpx.AsyncClient, "get", fake_get), \
             patch.object(asyncio, "sleep", no_sleep):
            if via_worker:
                with SessionLocal() as session:
                    result = process_scheduled_publishing(session) or ""
                self.assertIn(f"Action {action_id} ", result)
                if not expect_success:
                    with SessionLocal() as session:
                        action = session.get(ExecutionAction, action_id)
                        self.assertEqual(action.status, "FAILED")
                        return action.payload["publish_result"]["message"]
            else:
                response = self.client.post(f"/actions/{action_id}/execute", headers=headers)
                self.assertEqual(response.status_code, 200, response.text)
        with SessionLocal() as session:
            self.assertEqual(session.get(ExecutionAction, action_id).status, "SUCCEEDED")
        return set(calls)

    def test_platform_key_mode_publishes_with_shared_credentials(self):
        headers = {"Authorization": "Bearer integration-test-key"}
        self.assertEqual(self.publish(headers, via_worker=False), {("SHARED_IG", "SHARED_TOKEN")})
        self.assertEqual(self.publish(headers, via_worker=True), {("SHARED_IG", "SHARED_TOKEN")})

    def test_personal_account_publishes_with_its_own_credentials(self):
        username = "flow" + secrets.token_hex(4)
        registered = self.client.post("/accounts/register", json={"username": username, "password": "password123"})
        self.assertEqual(registered.status_code, 201, registered.text)
        login = self.client.post("/accounts/login", json={"username": username, "password": "password123"})
        self.assertEqual(login.status_code, 200, login.text)
        headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
        for name, value in {"meta_access_token": "PERSONAL_TOKEN", "meta_ig_user_id": "PERSONAL_IG"}.items():
            saved = self.client.put(f"/accounts/me/settings/{name}", headers=headers, json={"value": value})
            self.assertEqual(saved.status_code, 204, saved.text)
        status = self.client.get("/accounts/me/settings", headers=headers).json()
        self.assertTrue(status["meta_access_token"] and status["meta_ig_user_id"])
        self.assertEqual(self.publish(headers, via_worker=False), {("PERSONAL_IG", "PERSONAL_TOKEN")})
        self.assertEqual(self.publish(headers, via_worker=True), {("PERSONAL_IG", "PERSONAL_TOKEN")})

    def test_personal_post_without_saved_meta_keys_fails_with_clear_reason(self):
        username = "nokey" + secrets.token_hex(4)
        token = self.client.post("/accounts/register", json={"username": username, "password": "password123"}).json()["access_token"]
        message = self.publish({"Authorization": f"Bearer {token}"}, via_worker=True, expect_success=False)
        self.assertIn("Instagram 帳號 ID 或 Meta 存取權杖", message)
