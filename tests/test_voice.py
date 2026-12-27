"""Tests for the Wispr-Flow-style voice transcription API (/api/voice/transcribe).

Covers auth requirement (401), per-user rate limiting (429 + Retry-After),
MIME normalization, size/empty/format checks, [EMPTY] marker, and clean error handling.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.api.voice import (
    MAX_AUDIO_BYTES,
    VOICE_RATE_LIMIT_PER_MIN,
    normalize_audio_mime,
    reset_voice_rate_limiter,
)
from app.main import app


@pytest.fixture(autouse=True)
def _clean_rate_limiter():
    reset_voice_rate_limiter()
    yield
    reset_voice_rate_limiter()


def _fake_settings(api_key: str = "test-key", model: str = "gemini-3.5-flash-lite"):
    return SimpleNamespace(gemini_api_key=api_key, gemini_model=model)


def _auth_headers(client: TestClient, city: str = "Bengaluru") -> dict[str, str]:
    resp = client.post(
        "/api/eval/token",
        json={"diet": "veg", "allergens": [], "city": city, "budget": 500},
    )
    assert resp.status_code == 200
    token = resp.json()["token"]
    return {"Authorization": f"Bearer {token}"}


def test_normalize_audio_mime():
    assert normalize_audio_mime("audio/webm;codecs=opus", "clip.webm") == "audio/webm"
    assert normalize_audio_mime("video/webm;codecs=vp8,opus", "clip.webm") == "audio/webm"
    assert normalize_audio_mime("audio/x-m4a", "voice.m4a") == "audio/mp4"
    assert normalize_audio_mime("audio/ogg; codecs=opus", "voice.ogg") == "audio/ogg"
    assert normalize_audio_mime("application/octet-stream", "voice.wav") == "audio/wav"
    assert normalize_audio_mime("text/plain", "notes.txt") is None


def test_transcribe_requires_auth_returns_401():
    client = TestClient(app)
    res = client.post(
        "/api/voice/transcribe",
        files={"audio": ("voice.webm", b"fake-audio", "audio/webm")},
    )
    assert res.status_code == 401


def test_transcribe_rate_limit_per_user_returns_429():
    client = TestClient(app)
    headers_u1 = _auth_headers(client, city="Bengaluru")
    headers_u2 = _auth_headers(client, city="Mumbai")
    mock_client = MagicMock()
    mock_client.aio.models.generate_content = AsyncMock(
        return_value=SimpleNamespace(text="masala dosa")
    )
    with patch("app.api.voice.get_settings", return_value=_fake_settings()), \
         patch("app.api.voice.genai.Client", return_value=mock_client):
        for _ in range(VOICE_RATE_LIMIT_PER_MIN):
            ok = client.post(
                "/api/voice/transcribe",
                headers=headers_u1,
                files={"audio": ("voice.webm", b"fake-audio", "audio/webm")},
            )
            assert ok.status_code == 200

        blocked = client.post(
            "/api/voice/transcribe",
            headers=headers_u1,
            files={"audio": ("voice.webm", b"fake-audio", "audio/webm")},
        )
        assert blocked.status_code == 429
        assert "Retry-After" in blocked.headers
        assert blocked.json()["ok"] is False

        # Independent user is NOT blocked by user 1's rate limit
        other_ok = client.post(
            "/api/voice/transcribe",
            headers=headers_u2,
            files={"audio": ("voice.webm", b"fake-audio", "audio/webm")},
        )
        assert other_ok.status_code == 200


def test_transcribe_empty_audio_returns_400():
    client = TestClient(app)
    headers = _auth_headers(client)
    res = client.post(
        "/api/voice/transcribe",
        headers=headers,
        files={"audio": ("empty.webm", b"", "audio/webm")},
    )
    assert res.status_code == 400
    assert res.json()["ok"] is False


def test_transcribe_oversized_audio_returns_413():
    client = TestClient(app)
    headers = _auth_headers(client)
    big = b"0" * (MAX_AUDIO_BYTES + 1)
    res = client.post(
        "/api/voice/transcribe",
        headers=headers,
        files={"audio": ("big.webm", big, "audio/webm")},
    )
    assert res.status_code == 413
    assert res.json()["ok"] is False


def test_transcribe_unsupported_mime_returns_415():
    client = TestClient(app)
    headers = _auth_headers(client)
    res = client.post(
        "/api/voice/transcribe",
        headers=headers,
        files={"audio": ("bad.txt", b"hello", "text/plain")},
    )
    assert res.status_code == 415
    assert res.json()["ok"] is False


def test_transcribe_success_normalizes_mime_and_strips_quotes():
    client = TestClient(app)
    headers = _auth_headers(client)
    mock_client = MagicMock()
    mock_client.aio.models.generate_content = AsyncMock(
        return_value=SimpleNamespace(text='"Spicy veg biryani under 300 rupees"')
    )
    with patch("app.api.voice.get_settings", return_value=_fake_settings()), \
         patch("app.api.voice.genai.Client", return_value=mock_client):
        res = client.post(
            "/api/voice/transcribe",
            headers=headers,
            data={"language": "hinglish"},
            files={"audio": ("voice.webm", b"fake-audio-bytes", "audio/webm;codecs=opus")},
        )
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["transcript"] == "Spicy veg biryani under 300 rupees"
    assert body["provider"] == "gemini"
    call_kwargs = mock_client.aio.models.generate_content.call_args.kwargs
    audio_part = call_kwargs["contents"][0]
    assert audio_part.inline_data.mime_type == "audio/webm"


def test_transcribe_empty_marker_returns_blank_string():
    client = TestClient(app)
    headers = _auth_headers(client)
    mock_client = MagicMock()
    mock_client.aio.models.generate_content = AsyncMock(
        return_value=SimpleNamespace(text="[EMPTY]")
    )
    with patch("app.api.voice.get_settings", return_value=_fake_settings()), \
         patch("app.api.voice.genai.Client", return_value=mock_client):
        res = client.post(
            "/api/voice/transcribe",
            headers=headers,
            files={"audio": ("silence.wav", b"RIFF0000WAVE", "audio/wav")},
        )
    assert res.status_code == 200
    assert res.json()["ok"] is True
    assert res.json()["transcript"] == ""


def test_transcribe_missing_key_requests_browser_fallback():
    client = TestClient(app)
    headers = _auth_headers(client)
    with patch("app.api.voice.get_settings", return_value=_fake_settings(api_key="")):
        res = client.post(
            "/api/voice/transcribe",
            headers=headers,
            files={"audio": ("voice.webm", b"fake-audio", "audio/webm")},
        )
    assert res.status_code == 503
    body = res.json()
    assert body["ok"] is False
    assert body["fallback_to_browser"] is True


def test_transcribe_gemini_error_never_leaks_raw_error():
    client = TestClient(app)
    headers = _auth_headers(client)
    mock_client = MagicMock()
    mock_client.aio.models.generate_content = AsyncMock(
        side_effect=RuntimeError("429 RESOURCE_EXHAUSTED secret stack trace")
    )
    with patch("app.api.voice.get_settings", return_value=_fake_settings()), \
         patch("app.api.voice.genai.Client", return_value=mock_client):
        res = client.post(
            "/api/voice/transcribe",
            headers=headers,
            files={"audio": ("voice.webm", b"fake-audio", "audio/webm")},
        )
    assert res.status_code == 503
    body = res.json()
    assert body["ok"] is False
    assert body["fallback_to_browser"] is True
    assert "RESOURCE_EXHAUSTED" not in body["error"]
    assert "secret stack trace" not in body["error"]
