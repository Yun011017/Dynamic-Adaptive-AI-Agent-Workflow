"""Roster contracts against disposable PostgreSQL fixtures; never read real attendees."""
import csv
import io
import unittest
from unittest.mock import patch

from pydantic import ValidationError
from sqlalchemy import select

from app.config import settings
from app.models import Execution, FormExecutionBinding, FormSource, Goal, Strategy, Workspace
from app.form_sync import parse_responses, save_responses
from app.registrations import RegistrationFilters, csv_safe
if __package__:
    from . import test_platform as fixture
else:
    # unittest discover -s tests imports modules without the tests prefix.
    import test_platform as fixture


def setUpModule():
    fixture.setUpModule()


def tearDownModule():
    fixture.tearDownModule()


class RegistrationFilterTests(unittest.TestCase):
    def test_invalid_filters_are_rejected(self):
        for changes in [dict(page=0), dict(page_size=101), dict(issue='unsafe'),
                        dict(from_date='2026-12-07', to_date='2026-12-06'), dict(q='x' * 101)]:
            with self.subTest(changes=changes), self.assertRaises(ValidationError):
                RegistrationFilters(**changes)

    def test_csv_formula_neutralization(self):
        for value in ['=SUM(1,2)', '+123', '-123', '@SUM(1)', '\t=1', '  =1', '\n=1']:
            self.assertTrue(csv_safe(value).startswith("'"))
        self.assertEqual(csv_safe('正常姓名'), '正常姓名')
        self.assertEqual(csv_safe(None), '')


class RegistrationManagementTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixture.PlatformTests.setUpClass()
        cls.client = fixture.PlatformTests.client
        cls.headers = fixture.PlatformTests.headers

    def test_legacy_responses_require_execution_attribution(self):
        with fixture.SessionLocal.begin() as db:
            tenant = db.scalar(select(Workspace.id).where(Workspace.slug == 'development'))
            goal = Goal(workspace_id=tenant, title='Legacy roster')
            db.add(goal)
            db.flush()
            strategy = Strategy(workspace_id=tenant, goal_id=goal.id, version=1, content='Legacy roster test')
            db.add(strategy)
            db.flush()
            execution = Execution(workspace_id=tenant, strategy_id=strategy.id)
            db.add(execution)
            db.flush()
            db.add(FormExecutionBinding(workspace_id=tenant, source_id='legacy-roster-bound',
                                         copy_source='general', execution_id=execution.id))
            goal_id = goal.id
        answers = [['姓名', '是否是社員', '時間戳記'], ['Legacy test', '是', '2026-12-06T00:00:00Z']]
        with patch.multiple(settings, google_forms_member_column='是否是社員', google_forms_name_column='姓名',
                            google_forms_submitted_at_column='時間戳記'):
            for source in ['legacy-roster-bound', 'legacy-roster-unbound']:
                with fixture.SessionLocal.begin() as db:
                    save_responses(db, parse_responses(answers), workspace_slug='development', source_id=source, use_legacy_mapping=False)
        result = self.client.get(f'/goals/{goal_id}/registrations', headers=self.headers)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()['total'], 1)
        self.assertEqual(result.json()['items'][0]['source_id'], 'legacy-roster-bound')

    def test_roster_filters_duplicates_details_export_and_tenant_isolation(self):
        with fixture.SessionLocal.begin() as db:
            tenant = db.scalar(select(Workspace.id).where(Workspace.slug == 'development'))
            goals = [Goal(workspace_id=tenant, title='Roster activity A'), Goal(workspace_id=tenant, title='Roster activity B')]
            db.add_all(goals)
            other = Workspace(slug='roster-private', name='Other roster workspace')
            db.add(other)
            db.flush()
            foreign = Goal(workspace_id=other.id, title='Private activity')
            db.add(foreign)
            db.flush()
            goal_a, goal_b, foreign_goal = goals[0].id, goals[1].id, foreign.id
            for identity, goal in [('roster-a', goal_a), ('roster-b', goal_a), ('roster-c', goal_b)]:
                db.add(FormSource(workspace_id=tenant, goal_id=goal, source_id=identity, name=identity,
                    apps_script_url=f'https://script.google.com/macros/s/{identity}/exec', timezone='Asia/Taipei', enabled=True))
            db.add(FormSource(workspace_id=other.id, goal_id=foreign_goal, source_id='roster-private', name='Private source',
                apps_script_url='https://script.google.com/macros/s/private/exec', timezone='Asia/Taipei', enabled=True))

        def answer(name, email='', member='是', attend='是', submitted='2026-12-06T04:00:00Z'):
            return {'姓名': name, '電子郵件地址': email, '是否是社員': member, '是否要參加': attend,
                    '時間戳記': submitted, '學校': 'Test school', '系級': 'Test department', '學習期待': '測試答案'}
        clean = [answer(f'Person {index}', submitted='2026-12-06T16:00:00Z' if index == 24 else '2026-12-06T04:00:00Z') for index in range(25)]
        clean[0]['姓名'] = '=SUM(1,2)'
        clean[1]['姓名'] = '% literal'
        rows_a = [answer('Shared', 'Case@EXAMPLE.test', submitted='2026-12-05T16:00:00Z'),
                  answer('', member='', submitted=''), answer('Not attending', attend='否'),
                  answer('Invalid member', member='unknown-value'), answer('Unknown attendance', attend='不確定'), *clean]
        def ingest(source, rows, workspace='development'):
            headers = list(rows[0])
            table = [headers] + [[row[key] for key in headers] for row in rows]
            with fixture.SessionLocal.begin() as db:
                save_responses(db, parse_responses(table), workspace_slug=workspace, source_id=source, use_legacy_mapping=False)
        with patch.multiple(settings, google_forms_member_column='是否是社員', google_forms_attendance_column='是否要參加',
                            google_forms_email_column='電子郵件地址', google_forms_name_column='姓名',
                            google_forms_submitted_at_column='時間戳記', google_forms_execution_map={}):
            ingest('roster-a', rows_a)
            ingest('roster-b', [answer('Shared', ' case@example.test ', submitted='2026-12-06T15:59:59Z')])
            ingest('roster-c', [answer('Other activity', 'Case@EXAMPLE.test')])
            ingest('roster-private', [answer('Private attendee')], workspace='roster-private')

        path = f'/goals/{goal_a}/registrations'
        self.assertEqual(self.client.get(path).status_code, 401)
        self.assertEqual(self.client.get(f'/goals/{foreign_goal}/registrations', headers=self.headers).status_code, 404)
        self.assertEqual(self.client.get(path + '?page=0', headers=self.headers).status_code, 422)
        self.assertEqual(self.client.get(path + '?from_date=2026-12-07&to_date=2026-12-06', headers=self.headers).status_code, 422)
        response = self.client.get(path, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn('no-store', response.headers['cache-control'])
        result = response.json()
        self.assertEqual(result['total'], 31)
        self.assertEqual(len(result['items']), 25)
        self.assertEqual(result['summary']['duplicate'], 2)
        self.assertEqual(result['summary']['missing'], 2)
        self.assertEqual(result['summary']['invalid'], 2)
        self.assertEqual(result['summary']['ready'], 25)
        self.assertEqual(result['summary']['review'], 5)
        self.assertEqual(result['summary']['not_attending'], 1)
        self.assertNotIn('script.google.com', response.text)
        self.assertNotIn('Private attendee', response.text)
        self.assertEqual(len(self.client.get(path + '?page=2', headers=self.headers).json()['items']), 6)
        duplicates = self.client.get(path + '?issue=duplicate&source_id=roster-b', headers=self.headers).json()
        self.assertEqual(duplicates['total'], 1)
        self.assertTrue(duplicates['items'][0]['suspected_duplicate'])
        self.assertIn('相同 Email', duplicates['items'][0]['duplicate_reasons'])
        self.assertEqual(self.client.get(path + '?q=%25', headers=self.headers).json()['total'], 1)
        self.assertEqual(self.client.get(path + '?membership=unknown', headers=self.headers).json()['total'], 2)
        self.assertEqual(self.client.get(path + '?attendance=no', headers=self.headers).json()['total'], 1)
        self.assertEqual(self.client.get(path + '?from_date=2026-12-06&to_date=2026-12-06', headers=self.headers).json()['total'], 29)
        self.assertEqual(self.client.get(path + '?q=not-present', headers=self.headers).json()['summary']['total'], 31)

        row_id = result['items'][0]['id']
        detail = self.client.get(f'{path}/{row_id}', headers=self.headers)
        self.assertEqual(detail.status_code, 200, detail.text)
        self.assertEqual(detail.json()['answers']['學習期待'], '測試答案')
        self.assertNotIn('fetched_at', detail.json()['answers'])
        self.assertEqual(self.client.get(f'/goals/{goal_b}/registrations/{row_id}', headers=self.headers).status_code, 404)
        self.assertEqual(self.client.get(f'/goals/{foreign_goal}/registrations/export', headers=self.headers).status_code, 404)
        exported = self.client.get(path + '/export?page_size=1', headers=self.headers)
        self.assertEqual(exported.status_code, 200, exported.text)
        self.assertTrue(exported.content.startswith(b'\xef\xbb\xbf'))
        csv_rows = list(csv.reader(io.StringIO(exported.content.decode('utf-8-sig'))))
        self.assertEqual(len(csv_rows), 32)
        self.assertIn("'=SUM(1,2)", [row[1] for row in csv_rows[1:]])
        ready = self.client.get(path + '/export?issue=ready', headers=self.headers)
        self.assertEqual(len(list(csv.reader(io.StringIO(ready.content.decode('utf-8-sig'))))), 26)
        filtered = self.client.get(path + '/export?issue=duplicate&source_id=roster-b', headers=self.headers)
        self.assertEqual(len(list(csv.reader(io.StringIO(filtered.content.decode('utf-8-sig'))))), 2)

        empty = self.client.get(f'/goals/{goal_b}/registrations?issue=duplicate', headers=self.headers).json()
        self.assertEqual(empty['total'], 0)  # Matching email in another activity is not a duplicate here.
