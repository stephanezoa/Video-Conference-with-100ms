import unittest
from unittest.mock import patch

from backend import app as app_module


class AppTestCase(unittest.TestCase):
    def setUp(self):
        app_module.app.config.update(TESTING=True)
        app_module.SESSIONS.clear()
        self.client = app_module.app.test_client()

    def tearDown(self):
        app_module.SESSIONS.clear()

    def test_health(self):
        response = self.client.get('/health')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {'ok': True})

    def test_extract_role_codes(self):
        payload = {
            'data': [
                {'role': 'host', 'code': 'HOST123'},
                {'role': 'guest', 'code': 'GUEST456'},
                {'role': '', 'code': 'EMPTY'},
            ]
        }

        result = app_module._extract_role_codes(payload)

        self.assertEqual(result, {'host': 'HOST123', 'guest': 'GUEST456'})

    def test_extract_role_codes_non_list_data(self):
        result = app_module._extract_role_codes({'data': {'role': 'host', 'code': 'X'}})
        self.assertEqual(result, {})

    def test_create_session_success(self):
        with patch.object(app_module, 'HMS_TEMPLATE_ID', 'template-test'), patch.object(
            app_module,
            'create_room',
            return_value={'id': 'room_001', 'name': 'standup', 'description': 'daily sync'},
        ), patch.object(
            app_module,
            'create_room_codes',
            return_value={'data': [{'role': 'host', 'code': 'H1'}, {'role': 'guest', 'code': 'G1'}]},
        ), patch.object(app_module, '_schedule_auto_disable', return_value=None):
            response = self.client.post(
                '/api/create_session',
                json={'room_name': 'standup', 'description': 'daily sync', 'duration_minutes': 10},
            )

        self.assertEqual(response.status_code, 200)
        body = response.get_json()
        self.assertEqual(body['room']['id'], 'room_001')
        self.assertEqual(body['role_codes'], {'host': 'H1', 'guest': 'G1'})
        self.assertEqual(body['session']['duration_seconds'], 600)

    def test_create_session_invalid_duration_falls_back_default(self):
        with patch.object(app_module, 'HMS_TEMPLATE_ID', 'template-test'), patch.object(
            app_module,
            'DEFAULT_DURATION_MINUTES',
            5,
        ), patch.object(
            app_module,
            'create_room',
            return_value={'id': 'room_010', 'name': 'demo', 'description': ''},
        ), patch.object(
            app_module,
            'create_room_codes',
            return_value={'data': []},
        ), patch.object(app_module, '_schedule_auto_disable', return_value=None) as schedule_mock:
            response = self.client.post('/api/create_session', json={'duration_minutes': 999})

        self.assertEqual(response.status_code, 200)
        body = response.get_json()
        self.assertEqual(body['session']['duration_seconds'], 300)
        schedule_mock.assert_called_once_with('room_010', 300)

    def test_create_session_generates_default_room_name(self):
        captured = {}

        def fake_create_room(name, description):
            captured['name'] = name
            return {'id': 'room_011', 'name': name, 'description': description}

        with patch.object(app_module, 'HMS_TEMPLATE_ID', 'template-test'), patch(
            'backend.app.time.time',
            return_value=1700000000,
        ), patch.object(
            app_module,
            'create_room',
            side_effect=fake_create_room,
        ), patch.object(
            app_module,
            'create_room_codes',
            return_value={'data': []},
        ), patch.object(app_module, '_schedule_auto_disable', return_value=None):
            response = self.client.post('/api/create_session', json={'room_name': '  '})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(captured['name'], 'video-room-1700000000')

    def test_create_session_missing_template_id(self):
        with patch.object(app_module, 'HMS_TEMPLATE_ID', ''):
            response = self.client.post('/api/create_session', json={})

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.get_json()['error'], 'missing_template_id')

    def test_create_session_value_error_returns_payload_status(self):
        with patch.object(app_module, 'HMS_TEMPLATE_ID', 'template-test'), patch.object(
            app_module,
            'create_room',
            side_effect=ValueError({'error': '100ms_create_room_failed', 'status': 403, 'body': {'msg': 'forbidden'}}),
        ):
            response = self.client.post('/api/create_session', json={'room_name': 'demo'})

        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.get_json()['error'], '100ms_create_room_failed')

    def test_create_session_unexpected_exception_returns_500(self):
        with patch.object(app_module, 'HMS_TEMPLATE_ID', 'template-test'), patch.object(
            app_module,
            'create_room',
            side_effect=RuntimeError('boom'),
        ):
            response = self.client.post('/api/create_session', json={'room_name': 'demo'})

        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.get_json()['error'], 'server_error')

    def test_end_room_requires_room_id(self):
        response = self.client.post('/api/end', json={})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.get_json(), {'error': 'room_id_required'})

    def test_end_room_already_ended(self):
        app_module.SESSIONS['room_002'] = {'room_id': 'room_002', 'ended': True}

        response = self.client.post('/api/end', json={'room_id': 'room_002'})

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.get_json()['already_ended'])

    def test_end_room_success_marks_session_as_ended(self):
        app_module.SESSIONS['room_003'] = {'room_id': 'room_003', 'ended': False}

        with patch.object(app_module, 'disable_room', return_value={'id': 'room_003', 'enabled': False}), patch(
            'backend.app.time.time',
            return_value=1700000100,
        ):
            response = self.client.post('/api/end', json={'room_id': 'room_003'})

        self.assertEqual(response.status_code, 200)
        self.assertTrue(app_module.SESSIONS['room_003']['ended'])
        self.assertEqual(app_module.SESSIONS['room_003']['ended_at'], 1700000100)

    def test_end_room_value_error_returns_payload_status(self):
        with patch.object(
            app_module,
            'disable_room',
            side_effect=ValueError({'error': '100ms_disable_room_failed', 'status': 404}),
        ):
            response = self.client.post('/api/end', json={'room_id': 'unknown-room'})

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.get_json()['error'], '100ms_disable_room_failed')

    def test_end_room_unexpected_exception_returns_500(self):
        with patch.object(app_module, 'disable_room', side_effect=RuntimeError('network down')):
            response = self.client.post('/api/end', json={'room_id': 'room_004'})

        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.get_json()['error'], 'server_error')

    def test_room_codes_success(self):
        with patch.object(
            app_module,
            'get_room_codes',
            return_value={'data': [{'role': 'host', 'code': 'H1'}, {'role': 'guest', 'code': 'G1'}]},
        ):
            response = self.client.get('/api/room_codes/room_005')

        self.assertEqual(response.status_code, 200)
        body = response.get_json()
        self.assertEqual(body['room_id'], 'room_005')
        self.assertEqual(body['role_codes'], {'host': 'H1', 'guest': 'G1'})

    def test_room_codes_value_error_returns_payload_status(self):
        with patch.object(
            app_module,
            'get_room_codes',
            side_effect=ValueError({'error': '100ms_get_room_codes_failed', 'status': 502}),
        ):
            response = self.client.get('/api/room_codes/room_006')

        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.get_json()['error'], '100ms_get_room_codes_failed')

    def test_room_codes_unexpected_exception_returns_500(self):
        with patch.object(app_module, 'get_room_codes', side_effect=RuntimeError('oops')):
            response = self.client.get('/api/room_codes/room_007')

        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.get_json()['error'], 'server_error')

    def test_favicon_returns_204(self):
        response = self.client.get('/favicon.ico')
        self.assertEqual(response.status_code, 204)

    def test_sessions_list_empty(self):
        response = self.client.get('/api/sessions')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {'count': 0, 'sessions': []})

    def test_sessions_list_with_remaining_seconds(self):
        app_module.SESSIONS['room_a'] = {
            'room_id': 'room_a',
            'room_name': 'A',
            'created_at': 1700000000,
            'ends_at': 1700000300,
            'duration_seconds': 300,
            'warning_last_seconds': 120,
            'ended': False,
        }
        app_module.SESSIONS['room_b'] = {
            'room_id': 'room_b',
            'room_name': 'B',
            'created_at': 1700000100,
            'ends_at': 1700000400,
            'duration_seconds': 300,
            'warning_last_seconds': 120,
            'ended': False,
        }

        with patch('backend.app.time.time', return_value=1700000200):
            response = self.client.get('/api/sessions')

        self.assertEqual(response.status_code, 200)
        body = response.get_json()
        self.assertEqual(body['count'], 2)
        self.assertEqual(body['sessions'][0]['room_id'], 'room_b')
        self.assertEqual(body['sessions'][0]['remaining_seconds'], 200)
        self.assertEqual(body['sessions'][0]['status'], 'running')
        self.assertEqual(body['sessions'][1]['room_id'], 'room_a')
        self.assertEqual(body['sessions'][1]['remaining_seconds'], 100)

    def test_sessions_list_ended_status(self):
        app_module.SESSIONS['room_c'] = {
            'room_id': 'room_c',
            'ended': True,
            'created_at': 1700000000,
            'ends_at': 1700000100,
        }

        response = self.client.get('/api/sessions')
        self.assertEqual(response.status_code, 200)
        session = response.get_json()['sessions'][0]
        self.assertEqual(session['status'], 'ended')
        self.assertEqual(session['remaining_seconds'], 0)

    def test_session_detail_success(self):
        app_module.SESSIONS['room_detail'] = {
            'room_id': 'room_detail',
            'room_name': 'Detail',
            'created_at': 1700000000,
            'ends_at': 1700000500,
            'duration_seconds': 500,
            'warning_last_seconds': 120,
            'ended': False,
        }

        with patch('backend.app.time.time', return_value=1700000200):
            response = self.client.get('/api/session/room_detail')

        self.assertEqual(response.status_code, 200)
        session = response.get_json()['session']
        self.assertEqual(session['room_id'], 'room_detail')
        self.assertEqual(session['remaining_seconds'], 300)
        self.assertEqual(session['status'], 'running')

    def test_session_detail_not_found(self):
        response = self.client.get('/api/session/does-not-exist')
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.get_json()['error'], 'session_not_found')


if __name__ == '__main__':
    unittest.main()
