import unittest
from http.client import HTTPMessage

from backend.local_server import _api_gateway_event


class LocalServerEventTests(unittest.TestCase):
    def test_api_gateway_event_preserves_auth_and_conditional_headers(self):
        headers = HTTPMessage()
        headers["Authorization"] = "Bearer organizer.token"
        headers["If-None-Match"] = '"schedule-revision"'

        event = _api_gateway_event(
            "PUT",
            "/api/me?include=location",
            '{"floorId":"floor_1"}',
            headers,
        )

        self.assertEqual(event["httpMethod"], "PUT")
        self.assertEqual(event["path"], "/api/me")
        self.assertEqual(event["queryStringParameters"], {"include": "location"})
        self.assertEqual(event["headers"]["Authorization"], "Bearer organizer.token")
        self.assertEqual(event["headers"]["If-None-Match"], '"schedule-revision"')
        self.assertEqual(event["body"], '{"floorId":"floor_1"}')


if __name__ == "__main__":
    unittest.main()
