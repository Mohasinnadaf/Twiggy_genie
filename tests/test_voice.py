"""Tests for the Wispr-Flow-style voice transcription API (/api/voice/transcribe)."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

from app.api.voice import MAX_AUDIO_BYTES, normalize_audio_mime
from app.main import app


def _fake_settings(api_key: str = "test-key", model: str = "gemini-3.5-flash-lite"):
    return SimpleNamespace(gemini_api_key=api_key, gemini_model=model)


def test_normalize_audio_mime():
    assert normalize_audio_mime("audio/webm;codecs=opus", "clip.webm") == "audio/webm"
    assert normalize_audio_mime("video/webm;codecs=vp8,opus", "clip.webm") == "audio/webm"
    assert normalize_audio_mime("audio/x-m4a", "voice.m4a") == "audio/mp4"
    assert normalize_audio_mime("audio/ogg; codecs=opus", "voice.ogg") == "audio/ogg"
    assert normalize_audio_mime("application/octet-stream", "voice.wav") == "audio/wav"
    assert normalize_audio_mime("text/plain", "notes.txt") is None


def test_transcribe_empty_audio_returns_400():
    client = TestClient(app)
    res = client.post(
        "/api/voice/transcribe",
        files={"audio": ("empty.webm", b"", "audio/webm")},
    )
    assert res.status_code == 400
    assert res.json()["ok"] is False


def test_transcribe_oversized_audio_returns_413():
    client = TestClient(app)
    big = b"0" * (MAX_AUDIO_BYTES + 1)
    res = client.post(
        "/api/voice/transcribe",
        files={"audio": ("big.webm", big, "audio/webm")},
    )
    assert res.status_code == 413
    assert res.json()["ok"] is False


def test_transcribe_unsupported_mime_returns_415():
    client = TestClient(app)
    res = client.post(
        "/api/voice/transcribe",
        files={"audio": ("bad.txt", b"hello", "text/plain")},
    )
    assert res.status_code == 415
    assert res.json()["ok"] is False


def test_transcribe_success_normalizes_mime_and_strips_quotes():
    client = TestClient(app)
    mock_client = MagicMock()
    mock_client.aio.models.generate_content = AsyncMock(
        return_value=SimpleNamespace(text='"Spicy veg biryani under 300 rupees"')
    )
    with patch("app.api.voice.get_settings", return_value=_fake_settings()), \
         patch("app.api.voice.genai.Client", return_value=mock_client):
        res = client.post(
            "/api/voice/transcribe",
            data={"language": "hinglish"},
            files={"audio": ("voice.webm", b"fake-audio-bytes", "audio/webm;codecs=opus")},
        )
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["transcript"] == "Spicy veg biryani under 300 rupees"
    assert body["provider"] == "gemini"
    # Verify normalized audio/webm (no ;codecs=opus) was passed to Gemini
    call_kwargs = mock_client.aio.models.generate_content.call_args.kwargs
    audio_part = call_kwargs["contents"][0]
    assert audio_part.inline_data.mime_type == "audio/webm"


def test_transcribe_empty_marker_returns_blank_string():
    client = TestClient(app)
    mock_client = MagicMock()
    mock_client.aio.models.generate_content = AsyncMock(
        return_value=SimpleNamespace(text="[EMPTY]")
    )
    with patch("app.api.voice.get_settings", return_value=_fake_settings()), \
         patch("app.api.voice.genai.Client", return_value=mock_client):
        res = client.post(
            "/api/voice/transcribe",
            files={"audio": ("silence.wav", b"RIFF0000WAVE", "audio/wav")},
        )
    assert res.status_code == 200
    assert res.json()["ok"] is True
    assert res.json()["transcript"] == ""


def test_transcribe_missing_key_requests_browser_fallback():
    client = TestClient(app)
    with patch("app.api.voice.get_settings", return_value=_fake_settings(api_key="")):
        res = client.post(
            "/api/voice/transcribe",
            files={"audio": ("voice.webm", b"fake-audio", "audio/webm")},
        )
    assert res.status_code == 503
    body = res.json()
    assert body["ok"] is False
    assert body["fallback_to_browser"] is True


def test_transcribe_gemini_error_never_leaks_raw_error():
    client = TestClient(app)
    mock_client = MagicMock()
    mock_client.aio.models.generate_content = AsyncMock(
        side_effect=RuntimeError("429 RESOURCE_EXHAUSTED secret stack trace")
    )
    with patch("app.api.voice.get_settings", return_value=_fake_settings()), \
         patch("app.api.voice.genai.Client", return_value=mock_client):
        res = client.post(
            "/api/voice/transcribe",
            files={"audio": ("voice.webm", b"fake-audio", "audio/webm")},
        )
    assert res.status_code == 503
    body = res.json()
    assert body["ok"] is False
    assert body["fallback_to_browser"] is True
    assert "RESOURCE_EXHAUSTED" not in body["error"]
    assert "secret stack trace" not in body["error"]
