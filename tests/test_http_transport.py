from pathlib import Path
from unittest import mock
import pytest

from scripts.lib.http_transport import (
    HttpResponse,
    SourceError,
    curl_request,
    validate_https_url,
)


def test_validate_https_url_accepts_valid_host_and_prefix():
    parsed = validate_https_url(
        "https://api.x.ai/v1/responses",
        allowed_hosts={"api.x.ai"},
        path_prefixes=("/v1/",),
        label="xAI",
    )
    assert parsed.hostname == "api.x.ai"


@pytest.mark.parametrize(
    "bad_url,expected_kind",
    [
        ("http://api.x.ai/v1/responses", "redirect"),
        ("https://user:pass@api.x.ai/v1/responses", "redirect"),
        ("https://api.x.ai:8443/v1/responses", "redirect"),
        ("https://evil.example/v1/responses", "redirect"),
        ("https://api.x.ai/v2/responses", "redirect"),
    ],
)
def test_validate_https_url_rejects_unsafe_urls(bad_url, expected_kind):
    with pytest.raises(SourceError) as exc_info:
        validate_https_url(
            bad_url,
            allowed_hosts={"api.x.ai"},
            path_prefixes=("/v1/",),
            label="xAI",
        )
    assert exc_info.value.kind == expected_kind


def test_validate_https_url_rejects_forbidden_substring():
    with pytest.raises(SourceError) as exc_info:
        validate_https_url(
            "https://aihot.news/api/public/items",
            allowed_hosts={"aihot.news"},
            forbidden_substrings=("/api/public/",),
            label="AIhot",
        )
    assert exc_info.value.kind == "contract"


def test_curl_request_rejects_header_crlf_injection():
    with mock.patch("subprocess.run") as run_mock:
        with pytest.raises(SourceError) as exc_info:
            curl_request("https://api.x.ai/v1/responses", headers={"X-Test": "ok\r\nInjected: 1"})
    assert exc_info.value.kind == "contract"
    run_mock.assert_not_called()


def test_curl_request_post_writes_0600_payload_file_and_disables_redirects():
    captured_args = []
    captured_modes = {}

    def fake_run(args, capture_output, text):
        captured_args.extend(args)
        # 检查 --config 与 --data-binary 指向的文件权限为 0o600
        cfg_path = Path(args[args.index("--config") + 1])
        captured_modes["config"] = cfg_path.stat().st_mode & 0o777
        data_arg = args[args.index("--data-binary") + 1]
        assert data_arg.startswith("@")
        payload_path = Path(data_arg[1:])
        captured_modes["payload"] = payload_path.stat().st_mode & 0o777
        assert '"secret": "val"' in payload_path.read_text(encoding="utf-8")
        # 模拟写入响应头与响应体
        Path(args[args.index("-D") + 1]).write_text("HTTP/2 200\r\nContent-Type: application/json\r\n", encoding="utf-8")
        Path(args[args.index("-o") + 1]).write_bytes(b'{"ok": true}')
        return mock.Mock(returncode=0, stdout="200", stderr="")

    with mock.patch("subprocess.run", side_effect=fake_run):
        resp = curl_request(
            "https://api.x.ai/v1/responses",
            headers={"Authorization": "Bearer tok"},
            method="POST",
            json_payload={"secret": "val"},
            max_time=45,
        )

    assert isinstance(resp, HttpResponse)
    assert resp.status == 200
    assert resp.headers["content-type"] == "application/json"
    assert resp.body == b'{"ok": true}'
    assert "--disable" in captured_args
    assert "-L" not in captured_args
    assert "-X" in captured_args and "POST" in captured_args
    assert all("Bearer tok" not in a and "secret" not in a for a in captured_args)
    assert captured_modes == {"config": 0o600, "payload": 0o600}
