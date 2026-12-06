import json
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

from app.form_generator import FormQuestion, FormSpec, generate_form_spec


class FormGeneratorTests(unittest.TestCase):
    def generate(self, content):
        with patch('app.form_generator._model_for') as factory:
            factory.return_value.invoke.return_value = SimpleNamespace(content=json.dumps(content, ensure_ascii=False))
            result = generate_form_spec(name='工作坊報名', goal=dict(title='物聯網工作坊', description='動手實作'),
                                        strategy=dict(content='介紹感測器應用'))
            messages = factory.return_value.invoke.call_args.args[0]
            prompt = json.loads(messages[1].content)
            self.assertEqual(set(prompt), {'form_name', 'goal', 'strategy'})
            self.assertNotIn('responses', prompt)
            return result

    def test_llm_generates_description_and_extra_questions_with_required_defaults(self):
        spec = self.generate(dict(description='歡迎參加實作工作坊。', questions=[
            dict(title='想學習的主題', type='checkbox', options=['感測器', '程式設計'], required=False),
            dict(title='對活動的期待', type='paragraph', required=False, options=[])]))
        self.assertEqual([q['title'] for q in spec['questions'][:2]], ['姓名', '是否為社員'])
        self.assertTrue(all(q['required'] for q in spec['questions'][:2]))
        self.assertEqual(len(spec['questions']), 4)
        self.assertEqual(spec['description'], '歡迎參加實作工作坊。')

    def test_rejects_invalid_llm_output_before_creating_google_form(self):
        for question in [dict(title='文案來源', type='text'),
                         dict(title='偏好', type='multiple_choice', options=['單一選項']),
                         dict(title='偏好', type='multiple_choice', options=['一', '一']),
                         dict(title='喜好', type='unsupported')]:
            with self.subTest(question=question), self.assertRaises(HTTPException) as context:
                self.generate(dict(description='說明', questions=[question]))
            self.assertEqual(context.exception.status_code, 502)

    def test_empty_questions_after_one_retry_fail_explicitly(self):
        with self.assertRaises(HTTPException) as context:
            self.generate(dict(description='活動說明', questions=[]))
        self.assertIn('兩次', context.exception.detail)

    def test_empty_first_reply_is_repaired_by_a_bounded_llm_retry(self):
        with patch('app.form_generator._model_for') as factory:
            factory.return_value.invoke.side_effect = [
                SimpleNamespace(content=json.dumps(dict(description='活動說明', questions=[]))),
                SimpleNamespace(content=json.dumps(dict(description='活動說明', questions=[
                    dict(title='你希望學到什麼？', type='paragraph', required=False, options=[])])))]
            spec = generate_form_spec(name='活動', goal=dict(title='感測器實作'))
            self.assertEqual(factory.return_value.invoke.call_count, 2)
            self.assertEqual(len(spec['questions']), 3)

    def test_repeated_default_questions_are_replaced_by_required_defaults(self):
        spec = self.generate(dict(description='活動說明', questions=[
            dict(title='姓名', type='text', required=False),
            dict(title='是否是社員', type='text', required=False),
            dict(title='你的學習期待', type='paragraph', required=False)]))
        self.assertEqual(len(spec['questions']), 3)
        self.assertTrue(all(q['required'] for q in spec['questions'][:2]))

    def test_quota_and_invalid_json_are_distinguished(self):
        error = RuntimeError('private provider request')
        error.code = 429
        with patch('app.form_generator._model_for', side_effect=error), self.assertRaises(HTTPException) as context:
            generate_form_spec(name='活動', goal={})
        self.assertIn('配額', context.exception.detail)
        self.assertNotIn('private', context.exception.detail)
        with patch('app.form_generator._model_for') as factory, self.assertRaises(HTTPException) as context:
            factory.return_value.invoke.return_value = SimpleNamespace(content='not-json')
            generate_form_spec(name='活動', goal={})
        self.assertIn('JSON', context.exception.detail)

    def test_provider_errors_do_not_expose_secrets(self):
        with patch('app.form_generator._model_for', side_effect=RuntimeError('private-key')), \
             self.assertRaises(HTTPException) as context:
            generate_form_spec(name='測試', goal={})
        self.assertNotIn('private-key', context.exception.detail)

    def test_spec_size_is_bounded_for_apps_script_properties(self):
        with self.assertRaises(ValidationError):
            FormSpec(description='字' * 2000, questions=[
                FormQuestion(title='姓名', type='text', required=True),
                FormQuestion(title='是否為社員', type='multiple_choice', required=True, options=['是', '否'])])
