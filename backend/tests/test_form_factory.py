import io
import json
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from urllib.error import URLError

from fastapi import HTTPException
from pydantic import SecretStr, ValidationError

from app.config import settings
from app.form_factory import call_factory, generate_form
from app.form_sources import source_read
from app.schemas import FormGenerateRequest


class FormFactoryTests(unittest.TestCase):
    def setUp(self):
        # Legacy shared-workspace tests must not depend on a local .env enabling accounts.
        patcher = patch.object(settings, "personal_accounts_enabled", False)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.payload = dict(name='活動', goal_id=12,
                            request_id='12345678-1234-4234-8234-123456789abc')
        self.url = 'https://script.google.com/macros/s/test/exec'
        self.result = dict(success=True, data=dict(
            form_url='https://docs.google.com/forms/d/e/test/viewform',
            form_edit_url='https://docs.google.com/forms/d/test/edit',
            spreadsheet_url='https://docs.google.com/spreadsheets/d/' + 'a' * 30 + '/edit',
            spreadsheet_id='a' * 30, read_token='private-read-token' * 3))

    def test_rejects_client_sheet_settings_and_invalid_identity(self):
        FormGenerateRequest(**self.payload)
        for changes in ({'spreadsheet_id': 'a' * 30}, {'request_id': 'bad'},
                        {'copy_source': '人工'}, {'name': ' '}):
            with self.subTest(changes=changes), self.assertRaises(ValidationError):
                FormGenerateRequest(**{**self.payload, **changes})

    def invoke(self, result=None, failure=None):
        opener = MagicMock()
        opener.open.return_value = io.BytesIO(json.dumps(result or self.result).encode())
        if failure:
            opener.open.side_effect = failure
        payload = {key: self.payload[key] for key in ('name',)}
        payload['source_id'] = 'generated-1-' + self.payload['request_id']
        with patch.object(settings, 'google_forms_factory_url', self.url), \
             patch.object(settings, 'google_forms_factory_secret', SecretStr('s' * 32)), \
             patch('app.form_factory.build_opener', return_value=opener):
            metadata, url = call_factory(payload)
        request = opener.open.call_args.args[0]
        self.assertEqual(json.loads(request.data)['secret'], 's' * 32)
        self.assertNotIn('s' * 32, request.full_url)
        return metadata, url

    def test_links_return_without_sync_token(self):
        metadata, url = self.invoke()
        self.assertNotIn('read_token', metadata)
        self.assertNotIn('copy_source', metadata)
        self.assertIn('token=', url)
        row = SimpleNamespace(id=1, source_id='s', name='活動', goal_id=12, timezone='Asia/Taipei',
                              enabled=True, generated_form=metadata, apps_script_url=url)
        self.assertNotIn('token', json.dumps(source_read(row)))

    def test_rejects_remote_failure_mismatched_sheet_and_unsafe_links(self):
        for field, value in [('spreadsheet_id', 'other'),
                             ('form_url', 'https://evil.test/forms/x'), ('read_token', '')]:
            result = dict(success=True, data={**self.result['data'], field: value})
            with self.subTest(field=field), self.assertRaises(HTTPException) as context:
                self.invoke(result)
            self.assertEqual(context.exception.status_code, 502)
        with self.assertRaises(HTTPException) as context:
            self.invoke(failure=URLError('secret-private-url'))
        self.assertNotIn('secret-private-url', context.exception.detail)

    def test_missing_factory_configuration_is_actionable(self):
        with patch.object(settings, 'google_forms_factory_url', ''), self.assertRaises(HTTPException) as context:
            call_factory({})
        self.assertEqual(context.exception.status_code, 503)

    def test_known_remote_errors_are_actionable_and_unknown_errors_are_hidden(self):
        with self.assertRaises(HTTPException) as context:
            self.invoke(dict(success=False, error='SPREADSHEET_NOT_CONFIGURED'))
        self.assertIn('SPREADSHEET_ID', context.exception.detail)
        with self.assertRaises(HTTPException) as context:
            self.invoke(dict(success=False, error='private-exception-with-secret'))
        self.assertNotIn('private-exception-with-secret', context.exception.detail)

    def test_retries_use_saved_source_and_wrong_activity_never_calls_google(self):
        data = FormGenerateRequest(**self.payload)
        row = SimpleNamespace(id=1, source_id='s', name=data.name, goal_id=data.goal_id, timezone='Asia/Taipei',
                              enabled=True, generated_form=self.result['data'])
        db = MagicMock()
        db.scalar.return_value = row
        with patch('app.form_factory.call_factory') as remote:
            self.assertEqual(generate_form(db, 1, data)['id'], 1)
            row.goal_id = 999
            with self.assertRaises(HTTPException):
                generate_form(db, 1, data)
            remote.assert_not_called()
        db.scalar.side_effect = [None, None]
        with patch('app.form_factory.call_factory') as remote, self.assertRaises(HTTPException) as context:
            generate_form(db, 1, data)
        self.assertEqual(context.exception.status_code, 404)
        remote.assert_not_called()

    def test_new_source_keeps_network_outside_transaction(self):
        data = FormGenerateRequest(**self.payload)
        db = MagicMock()
        db.scalar.side_effect = [None, SimpleNamespace(title='活動', description='說明', constraints={}), 1, None]
        metadata = {key: value for key, value in self.result['data'].items() if key != 'read_token'}
        def remote(payload):
            db.rollback.assert_called_once()
            self.assertEqual(payload['source_id'], 'generated-7-' + data.request_id)
            return metadata, self.url + '?token=hidden'
        with patch('app.form_factory.call_factory', side_effect=remote), patch('app.form_factory.generate_form_spec', return_value={}):
            generate_form(db, 7, data)
        row = db.add.call_args.args[0]
        self.assertEqual(row.workspace_id, 7)
        self.assertEqual(row.goal_id, data.goal_id)
        self.assertEqual(row.generated_form, metadata)
        db.flush.assert_called_once()
