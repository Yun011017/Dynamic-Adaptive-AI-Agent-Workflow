import base64
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from pydantic import SecretStr
from app.config import settings
from app.image_generation import generate_image_for_run

class ImageGenerationTests(unittest.TestCase):
    def setUp(self):
        # Legacy shared-workspace tests must not depend on a local .env enabling accounts.
        patcher = patch.object(settings, "personal_accounts_enabled", False)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.db = MagicMock()
        self.db.scalar.side_effect = [SimpleNamespace(id=9, goal_id=4), SimpleNamespace(title='活動', description='背景')]
        self.row = SimpleNamespace(workspace_id=7, agent_model='image-model', input_payload={'strategy_id': 9, 'prompt': '明亮插畫', 'caption': '活動文案', 'image_requirements': '展示作品'})
        self.png = b'\x89PNG\r\n\x1a\n' + b'data'

    @patch('app.image_generation._r2_client')
    @patch('app.image_generation.httpx.post')
    def test_openai_image_uses_selected_provider_and_model(self, post, r2):
        self.row.agent_provider = 'openai'
        post.return_value.json.return_value = {'data': [{'b64_json': base64.b64encode(self.png).decode()}]}
        with patch.object(settings, 'openai_api_key', SecretStr('openai-test')), patch.object(type(settings), 'r2_enabled', True):
            generate_image_for_run(self.db, self.row)
        self.assertEqual(post.call_args.args[0], 'https://api.openai.com/v1/images/generations')
        self.assertEqual(post.call_args.kwargs['json']['model'], self.row.agent_model)
        self.assertEqual(post.call_args.kwargs['headers']['Authorization'], 'Bearer openai-test')
        self.assertEqual(r2.return_value.put_object.call_args.kwargs['Body'], self.png)

    @patch('app.image_generation._r2_client')
    @patch('app.image_generation.httpx.post')
    def test_generated_image_is_stored_as_temporary_asset(self, post, r2):
        post.return_value.json.return_value = {'candidates': [{'content': {'parts': [{'inlineData': {'mimeType': 'image/png', 'data': base64.b64encode(self.png).decode()}}]}}]}
        with patch.object(settings, 'google_api_key', SecretStr('test')), patch.object(type(settings), 'r2_enabled', True), patch.object(settings, 'r2_bucket_name', 'bucket'), patch.object(settings, 'r2_public_base_url', 'https://media.example.test'):
            result = generate_image_for_run(self.db, self.row)
        self.assertTrue(result['image_url'].startswith('https://media.example.test/workspaces/7/instagram/images/'))
        self.assertEqual(self.db.add.call_args.args[0].status, 'READY')
        self.assertEqual(r2.return_value.put_object.call_args.kwargs['Body'], self.png)
        self.assertIn('活動文案', post.call_args.kwargs['json']['contents'][0]['parts'][0]['text'])

    @patch('app.image_generation._r2_client')
    @patch('app.image_generation.httpx.post')
    def test_rejects_non_image_response_without_upload(self, post, r2):
        post.return_value.json.return_value = {'candidates': [{'content': {'parts': [{'inlineData': {'mimeType': 'image/png', 'data': base64.b64encode(b'not an image').decode()}}]}}]}
        with patch.object(settings, 'google_api_key', SecretStr('test')), patch.object(type(settings), 'r2_enabled', True):
            with self.assertRaises(ValueError):
                generate_image_for_run(self.db, self.row)
        r2.assert_not_called()
        self.db.add.assert_not_called()
