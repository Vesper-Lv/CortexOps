from __future__ import annotations

from datetime import date as Date
import json
from pathlib import Path
import tempfile
import unittest

from scripts.lib import daily_sources as src
from scripts.lib.model_monitor import (
    checked_monitor_url,
    compute_model_diffs,
    load_monitor_config,
    sync_models,
)


def _mock_transport(or_data: dict | None, ll_data: dict | None, fx_rate: float | None = 7.20):
    def transport(url: str, headers: dict[str, str] | None = None):
        if "openrouter.ai" in url:
            if or_data is None:
                return src.HttpResponse(503, {}, b"unavailable", url)
            return src.HttpResponse(200, {"content-type": "application/json"}, json.dumps(or_data).encode(), url)
        if "raw.githubusercontent.com" in url:
            if ll_data is None:
                return src.HttpResponse(503, {}, b"unavailable", url)
            return src.HttpResponse(200, {"content-type": "application/json"}, json.dumps(ll_data).encode(), url)
        if "open.er-api.com" in url:
            if fx_rate is None:
                return src.HttpResponse(500, {}, b"err", url)
            return src.HttpResponse(200, {"content-type": "application/json"}, json.dumps({"rates": {"CNY": fx_rate}}).encode(), url)
        return src.HttpResponse(404, {}, b"", url)

    return transport


class ModelMonitorTests(unittest.TestCase):
    def test_config_providers_include_kimi_seed_minimax_and_exclude_mistral(self):
        cfg = load_monitor_config(Path(__file__).resolve().parents[1] / "config/model-monitor.toml")
        keys = [p["key"] for p in cfg["providers"]]
        self.assertEqual(len(keys), 11)
        for required in ("openai", "anthropic", "google", "xai", "deepseek", "qwen", "meta", "zhipu", "moonshot", "seed", "minimax"):
            self.assertIn(required, keys)
        self.assertNotIn("mistral", keys)

    def test_host_allowlist_blocks_untrusted_hosts(self):
        checked_monitor_url("https://openrouter.ai/api/v1/models")
        checked_monitor_url("https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json")
        with self.assertRaises(src.SourceError):
            checked_monitor_url("https://evil.example.com/models.json")
        with self.assertRaises(src.SourceError):
            checked_monitor_url("http://openrouter.ai/api/v1/models")

    def test_sync_dual_usd_cny_and_diff_engine(self):
        cfg_path = Path(__file__).resolve().parents[1] / "config/model-monitor.toml"
        or_day1 = {
            "data": [
                {
                    "id": "moonshotai/kimi-k2",
                    "name": "Kimi K2",
                    "context_length": 131072,
                    "pricing": {"prompt": "0.000001", "completion": "0.000003"},
                    "architecture": {"input_modalities": ["text"]},
                    "supported_parameters": ["tools"],
                },
                {
                    "id": "bytedance-seed/seed-1.6",
                    "name": "ByteDance Seed 1.6",
                    "context_length": 128000,
                    "pricing": {"prompt": "0.0000005", "completion": "0.000002"},
                    "architecture": {"input_modalities": ["text", "image"]},
                    "supported_parameters": ["tools", "reasoning"],
                },
                {
                    "id": "mistralai/mistral-large",
                    "name": "Mistral Large (should be filtered out)",
                    "context_length": 128000,
                    "pricing": {"prompt": "0.000002", "completion": "0.000006"},
                },
                {
                    "id": "moonshotai/kimi-k2:free",
                    "name": "Free variant (should be filtered out)",
                    "context_length": 131072,
                    "pricing": {"prompt": "0", "completion": "0"},
                },
            ]
        }
        ll_day1 = {
            "minimax/minimax-m1": {
                "mode": "chat",
                "litellm_provider": "minimax",
                "input_cost_per_token": 0.0000004,
                "output_cost_per_token": 0.0000022,
                "max_input_tokens": 1000000,
                "max_output_tokens": 40000,
                "supports_function_calling": True,
            },
            "moonshot/kimi-k2": {
                "mode": "chat",
                "litellm_provider": "moonshot",
                "input_cost_per_token": 0.000001,
                "output_cost_per_token": 0.000003,
                "cache_read_input_token_cost": 0.0000002,
                "max_output_tokens": 16384,
            },
        }

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            r1 = sync_models(root, cfg_path, transport=_mock_transport(or_day1, ll_day1, fx_rate=7.20), reference_date=Date(2026, 12, 18))
            self.assertEqual(r1["status"], "ok")
            self.assertEqual(r1["total_models"], 3)
            self.assertEqual(r1["new_diff_events"], 0)  # First snapshot establishes baseline.

            snap = json.loads((root / "state/models/snapshot.json").read_text(encoding="utf-8"))
            self.assertEqual(snap["fx"]["usd_to_cny"], 7.2)
            kimi = snap["models"]["moonshot/kimi-k2"]
            # Dual USD + CNY preserved, plus LiteLLM enriched cache_read!
            self.assertEqual(kimi["pricing_per_1m"]["input"], {"usd": 1.0, "cny": 7.2})
            self.assertEqual(kimi["pricing_per_1m"]["output"], {"usd": 3.0, "cny": 21.6})
            self.assertEqual(kimi["pricing_per_1m"]["cache_read"], {"usd": 0.2, "cny": 1.44})
            self.assertTrue(kimi["capabilities"]["prompt_caching"])
            self.assertIn("seed/seed-1.6", snap["models"])
            self.assertIn("minimax/minimax-m1", snap["models"])
            self.assertNotIn("mistral/mistral-large", snap["models"])

            # Day 2: Kimi drops input price by 50%, Seed doubles context, MiniMax removed, DeepSeek added.
            or_day2 = {
                "data": [
                    {
                        "id": "moonshotai/kimi-k2",
                        "name": "Kimi K2",
                        "context_length": 131072,
                        "pricing": {"prompt": "0.0000005", "completion": "0.000003"},
                        "architecture": {"input_modalities": ["text"]},
                        "supported_parameters": ["tools"],
                    },
                    {
                        "id": "bytedance-seed/seed-1.6",
                        "name": "ByteDance Seed 1.6",
                        "context_length": 256000,
                        "pricing": {"prompt": "0.0000005", "completion": "0.000002"},
                    },
                    {
                        "id": "deepseek/deepseek-r2",
                        "name": "DeepSeek R2",
                        "context_length": 128000,
                        "pricing": {"prompt": "0.0000005", "completion": "0.000002"},
                    },
                ]
            }
            r2 = sync_models(root, cfg_path, transport=_mock_transport(or_day2, {}, fx_rate=None), reference_date=Date(2026, 12, 19))
            self.assertEqual(r2["status"], "ok")
            self.assertEqual(r2["fx"]["source"], "config_fallback")
            self.assertEqual(r2["fx"]["usd_to_cny"], 7.25)

            events = [
                json.loads(line)
                for line in (root / "state/models/changelog.jsonl").read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            event_types = {(e["event_type"], e["model_id"]) for e in events}
            self.assertIn(("new_model", "deepseek/deepseek-r2"), event_types)
            self.assertIn(("price_drop", "moonshot/kimi-k2"), event_types)
            self.assertIn(("spec_upgrade", "bytedance-seed/seed-1.6".replace("bytedance-seed", "seed")), event_types)
            self.assertIn(("deprecated_or_removed", "minimax/minimax-m1"), event_types)

            # Re-running same day with same data must be idempotent (0 duplicate changelog events).
            r2_again = sync_models(root, cfg_path, transport=_mock_transport(or_day2, {}, fx_rate=None), reference_date=Date(2026, 12, 19))
            self.assertEqual(r2_again["new_diff_events"], 0)

    def test_partial_source_failure_still_succeeds(self):
        cfg_path = Path(__file__).resolve().parents[1] / "config/model-monitor.toml"
        or_only = {
            "data": [
                {
                    "id": "openai/gpt-5",
                    "name": "GPT-5",
                    "context_length": 200000,
                    "pricing": {"prompt": "0.000002", "completion": "0.000008"},
                }
            ]
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            res = sync_models(root, cfg_path, transport=_mock_transport(or_only, None, fx_rate=7.2), reference_date=Date(2026, 12, 18))
            self.assertEqual(res["status"], "ok")
            self.assertEqual(res["total_models"], 1)
            self.assertEqual(len(res["errors"]), 1)
            self.assertEqual(res["errors"][0]["source"], "litellm")


if __name__ == "__main__":
    unittest.main()
