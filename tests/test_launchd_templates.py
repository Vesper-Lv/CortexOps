from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_no_legacy_documents_path_in_launchd_and_installers():
    targets = list((ROOT / "launchd").glob("*.plist.example")) + [
        ROOT / "scripts/install-automation-launchd.sh",
        ROOT / "scripts/install-daily-launchd.sh",
        ROOT / "scripts/install-weekly-launchd.sh",
    ]
    for path in targets:
        text = path.read_text(encoding="utf-8")
        assert "/Users/jiexinlv/Documents/CortexOps" not in text, f"legacy path in {path}"


def test_plist_examples_use_placeholder_and_render_cleanly():
    for plist in sorted((ROOT / "launchd").glob("*.plist.example")):
        raw = plist.read_text(encoding="utf-8")
        assert "__CORTEXOPS_ROOT__" in raw
        rendered = raw.replace("__CORTEXOPS_ROOT__", "/tmp/example-cortexops")
        assert "__CORTEXOPS_ROOT__" not in rendered
        assert "/tmp/example-cortexops" in rendered


def test_codex_automation_common_avoids_hardcoded_user_home():
    text = (ROOT / "scripts/lib/codex-automation-common.sh").read_text(encoding="utf-8")
    assert "/Users/jiexinlv/CortexOps-web-workbench" not in text


def test_agy_cli_upgrade_reads_default_model_from_daily_runtime():
    text = (ROOT / "scripts/agy-cli-upgrade.sh").read_text(encoding="utf-8")
    assert "daily_runtime" in text
    assert "DEFAULT_AGY_MODEL" in text
