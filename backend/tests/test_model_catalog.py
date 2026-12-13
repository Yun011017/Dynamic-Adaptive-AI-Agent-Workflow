import unittest
from unittest.mock import patch
from app.model_catalog import list_models


class ModelCatalogTests(unittest.TestCase):
    @patch("app.model_catalog.httpx.Client")
    def test_gemini_pagination_and_image_filter(self, client):
        client.return_value.__enter__.return_value.get.return_value.json.side_effect = [
            {"models": [{"name": "models/new-text", "supportedGenerationMethods": ["generateContent"]}], "nextPageToken": "next"},
            {"models": [{"name": "models/new-image", "supportedGenerationMethods": ["generateContent"]}]},
        ]
        self.assertEqual(list_models("gemini", "private", "image"), ["new-image"])

    @patch("app.model_catalog.httpx.Client")
    def test_openai_models_come_from_api(self, client):
        client.return_value.__enter__.return_value.get.return_value.json.return_value = {"data": [{"id": "gpt-image-future"}, {"id": "gpt-future"}]}
        self.assertEqual(list_models("openai", "private", "image"), ["gpt-image-future"])
