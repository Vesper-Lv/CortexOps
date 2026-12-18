import json
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from lib import daily_runtime as runtime
from lib import daily_generation as gen
from lib import daily_sources as sources
from lib import daily_jobs as jobs
import test_daily_jobs as fixtures

DATE = fixtures.DATE


class AgyRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.calls = []
        self.notices = []
        self.cli_fail = False
        self.version = "1.6.0"
        self.bin_path = self.root / "bin" / "agy"
        self.bin_path.parent.mkdir(parents=True)
        self.bin_path.write_text("#!/bin/sh\nexit 0\n")
        self.bin_path.chmod(0o755)

    def tearDown(self):
        self.temp.cleanup()

    def fake_run(self, args, **kwargs):
        self.calls.append((args, kwargs))
        if "--version" in args:
            return SimpleNamespace(returncode=0, stdout=self.version + "\n", stderr="")
        if self.cli_fail:
            return SimpleNamespace(returncode=1, stdout="", stderr="401 unauthorized token expired")
        return SimpleNamespace(
            returncode=0,
            stdout=json.dumps({
                "conversation_id": "conv-123",
                "status": "SUCCESS",
                "response": "READY\n",
                "duration_seconds": 1.2,
                "num_turns": 1,
            }),
            stderr="",
        )

    def instance(self, **kwargs):
        return runtime.Runtime(
            self.root,
            cli=str(self.bin_path),
            provider="antigravity",
            model=kwargs.pop("model", "gemini-4-neon-high"),
            run=self.fake_run,
            notify=lambda msg: self.notices.append(msg) or {"ok": True},
            **kwargs,
        )

    def test_agy_initial_probe_activates_and_disables_auto_update(self):
        r = self.instance()
        self.assertTrue(r.ensure())
        state = r.read()
        self.assertEqual(state["status"], "ready")
        self.assertEqual(state["active"]["provider"], "antigravity")
        self.assertEqual(state["active"]["model"], "gemini-4-neon-high")
        self.assertEqual(state["active"]["cli_version"], "1.6.0")

        probe_args, probe_kwargs = [c for c in self.calls if "--print=" in " ".join(c[0])][-1]
        self.assertIn("--output-format", probe_args)
        self.assertEqual(probe_args[probe_args.index("--output-format") + 1], "json")
        self.assertEqual(probe_args[probe_args.index("--model") + 1], "gemini-4-neon-high")
        self.assertIn("--disable-slash-commands", probe_args)
        self.assertIn("--no-server", probe_args)
        settings = json.loads(probe_args[probe_args.index("--settings") + 1])
        self.assertEqual(settings["permissions"]["allow"], [])
        self.assertEqual(probe_kwargs["env"].get("AGY_CLI_DISABLE_AUTO_UPDATE"), "true")

    def test_agy_cli_version_bump_auto_probes_and_auto_approves_same_model_and_path(self):
        r = self.instance()
        self.assertTrue(r.ensure())
        first_fp = r.read()["active"]["fingerprint"]

        # Simulate routine CLI upgrade on the exact same binary path and model
        self.version = "1.7.0"
        self.assertTrue(r.ensure())
        state = r.read()
        self.assertEqual(state["status"], "ready")
        self.assertEqual(state["active"]["cli_version"], "1.7.0")
        self.assertNotEqual(state["active"]["fingerprint"], first_fp)
        self.assertEqual(state["approval"]["choice"], "auto_approved_cli_update")
        self.assertEqual(state["approval"]["previous_cli_version"], "1.6.0")
        self.assertEqual(state["approval"]["new_cli_version"], "1.7.0")
        self.assertEqual(len(self.notices), 0)

    def test_agy_cli_version_bump_halts_and_alerts_when_probe_fails(self):
        r = self.instance()
        self.assertTrue(r.ensure())
        self.version = "1.7.0"
        self.cli_fail = True
        self.assertFalse(r.ensure())
        state = r.read()
        self.assertEqual(state["status"], "waiting_model_confirmation")
        self.assertEqual(state["candidate"]["cli_version"], "1.7.0")
        self.assertEqual(state["active"]["cli_version"], "1.6.0")
        self.assertEqual(len(self.notices), 1)

    def test_agy_model_or_path_change_still_requires_manual_approval(self):
        r = self.instance(model="gemini-4-neon-high")
        self.assertTrue(r.ensure())
        probes_before = len([c for c in self.calls if "--print=" in " ".join(c[0])])

        # Change model -> must NOT auto-probe or auto-approve
        r.model = "gemini-4-carbon-high"
        self.assertFalse(r.ensure())
        self.assertEqual(r.read()["status"], "waiting_model_confirmation")
        self.assertEqual(r.read()["candidate"]["model"], "gemini-4-carbon-high")
        probes_after = len([c for c in self.calls if "--print=" in " ".join(c[0])])
        self.assertEqual(probes_after, probes_before)

    def test_propose_accepts_antigravity_and_rejects_unknown_provider(self):
        r = self.instance()
        r.ensure()
        state = r.propose("gemini-4-carbon-high", provider="antigravity")
        self.assertEqual(state["candidate"]["provider"], "antigravity")
        self.assertEqual(state["candidate"]["model"], "gemini-4-carbon-high")
        with self.assertRaises(ValueError):
            r.propose("evil", provider="attacker")

    def test_homebrew_caskroom_version_path_bump_counts_as_minor_cli_update(self):
        active = {
            "provider": "antigravity",
            "endpoint": runtime.ANTIGRAVITY_ENDPOINT,
            "model": "gemini-4-neon-high",
            "cli_version": "1.6.0",
            "cli_identity": {
                "path": "/opt/homebrew/Caskroom/antigravity-cli/1.6.0,111/.homebrew-command-wrappers/agy",
                "symlink_path": "/opt/homebrew/bin/agy",
            },
        }
        upgraded = {
            **active,
            "cli_version": "1.7.0",
            "cli_identity": {
                "path": "/opt/homebrew/Caskroom/antigravity-cli/1.7.0,222/.homebrew-command-wrappers/agy",
                "symlink_path": "/opt/homebrew/bin/agy",
            },
        }
        tampered = {
            **active,
            "cli_version": "1.7.0",
            "cli_identity": {
                "path": "/tmp/evil/agy",
                "symlink_path": "/opt/homebrew/bin/agy",
            },
        }
        self.assertTrue(runtime.is_minor_cli_update(active, upgraded))
        self.assertFalse(runtime.is_minor_cli_update(active, tampered))


class PlanBAndGrokGenerationTests(unittest.TestCase):
    worker = fixtures.RecoveryTests.worker
    raw = fixtures.RecoveryTests.raw

    def setUp(self):
        fixtures.RecoveryTests.setUp(self)

    def tearDown(self):
        fixtures.RecoveryTests.tearDown(self)

    def _make_item_annotation(self, key, *, priority="P1", status="selected", practice_fit="medium", duplicate_status="new"):
        selected = status == "selected"
        return {
            "key": key,
            "priority": priority,
            "reading_pack_status": status,
            "suggested_pool": "product",
            "duplicate_status": duplicate_status,
            "novelty_reason": "",
            "practice_fit": practice_fit,
            "reason": "具象商业与产品线索。",
            "priority_rationale": "直接影响 2B AI PM 决策。" if selected else "",
            "pool_rationale": "归入产品池进一步拆解。" if selected else "",
            "content_tags": ["agent", "2B"],
            "read_reason": "拆解定价与留存结构。" if selected else "",
            "focus_direction": "关注 2B 付费转化指标。" if selected else "",
            "codex_summary": "值得追踪。",
        }

    def test_plan_b_briefing_renders_clean_body_and_collapsed_audit_metadata(self):
        class FakeAgyRuntime:
            def __init__(self):
                self.calls = 0
                self.kind = None

            def ensure(self):
                return True

            def read(self):
                return {
                    "active": {
                        "model": "gemini-4-neon-high",
                        "provider": "antigravity",
                        "fingerprint": "b" * 64,
                        "cli_version": "1.6.0",
                        "endpoint": "builtin:google-antigravity-cli",
                    }
                }

            def arguments(self, config, workspace, sandbox="workspace-write", prompt=None, schema_path=None):
                self.stage = Path(workspace)
                self.last_prompt = prompt
                return ["fake-agy", "--print=" + (prompt or "")]

            def run(self, args, **options):
                self.calls += 1
                facts = json.loads((self.stage / "facts.json").read_text())
                annotation = {
                    "date": DATE,
                    "briefing": {
                        "今日 3 件最值得知道的事": "- **Agent 商业化**：某厂商披露 ARR 突破 1 亿美元，验证工作流订阅模式。",
                        "商业化 / GTM 观察": "按结果计费（outcome-based）在 2B 客服与研发场景加速替代按席位收费。",
                        "值得试或需要警惕的 1–2 个点": "- **值得试**：用新评测框架做端到端回归。\n- **需警惕**：无护栏的自动写入容易引发数据漂移。",
                    },
                    "items": [
                        {
                            "key": fact["canonical_key"],
                            "priority": "P0",
                            "reading_pack_status": "selected",
                            "suggested_pool": "product",
                            "duplicate_status": "new",
                            "novelty_reason": "",
                            "practice_fit": "high",
                            "reason": "包含一手 ARR 与定价结构拆解。",
                            "priority_rationale": "核心商业化样本，建议 P0 精读。",
                            "pool_rationale": "",
                            "content_tags": ["business model", "GTM"],
                            "read_reason": "",
                            "focus_direction": "关注按结果计费的毛利边界。",
                            "codex_summary": "高质量商业化信号。",
                        }
                        for fact in facts
                    ],
                }
                self.asserted_input = options["input"]
                return SimpleNamespace(
                    returncode=0,
                    stdout=json.dumps({"status": "SUCCESS", "structured_output": annotation}),
                    stderr="",
                )

            def failure(self, kind):
                self.kind = kind

        self.raw()
        sources.write_json(self.root / "state/daily/active" / f"{DATE}-grok-x-raw.json", {
            "schema_version": 1,
            "date": DATE,
            "fetched_at": DATE + "T01:00:00Z",
            "status": "ok",
            "items": [
                {
                    "title": "Stripe 披露 AI Agent 按次计费新方案",
                    "author_handle": "patrickc",
                    "original_url": "https://x.com/patrickc/status/1999999999999999999",
                    "published_at": DATE,
                    "summary": "Stripe 推出面向 AI Agent 的微支付与用量计费接口，单日调用增长 3 倍。",
                    "commercialization_angle": "按结果/用量计费基础设施已成熟。",
                    "topic_tags": ["business model", "2B"],
                    "evidence_type": "source_api_evidence",
                    "track": "track_a",
                    "cited_in_response": True,
                }
            ],
        })
        rt = FakeAgyRuntime()
        w = self.worker(runtime=rt)
        w.enqueue(DATE)
        w.recover(day=DATE, report_only=True)
        job = w.load(DATE)
        self.assertEqual(job["report"]["status"], "published")
        self.assertEqual(job["report"]["provenance"]["provider"], "antigravity")
        self.assertEqual(job["report"]["provenance"]["model"], "gemini-4-neon-high")

        report = (w.daily / "active" / (DATE + "-report.md")).read_text()
        self.assertIn("## 1. 30 秒早报", report)
        self.assertIn("**今日 3 件最值得知道的事**：", report)
        self.assertIn("**商业化 / GTM 观察**：", report)
        self.assertIn("**值得试或需要警惕的 1–2 个点**：", report)
        self.assertIn("## 2. 今日决策队列", report)
        self.assertIn("优先级理由：核心商业化样本，建议 P0 精读。", report)
        self.assertIn("关注方向：关注按结果计费的毛利边界。", report)
        self.assertNotIn("分类池分类原因：", report)
        self.assertNotIn("推荐阅读原因：", report)
        self.assertIn("## 3. 静音归档层", report)
        self.assertIn("<details>", report)
        self.assertIn("配置版本：" + "b" * 64, report)

        # Audit noise MUST NOT appear inside section 1 body
        sec1 = report.split("## 1. 30 秒早报", 1)[1].split("## 2.", 1)[0]
        self.assertNotIn("ingest_mode=", sec1)
        self.assertNotIn("配置版本：", sec1)
        self.assertNotIn("生成代码版本：", sec1)

        links = [json.loads(line) for line in (w.daily / "active" / (DATE + "-links.jsonl")).read_text().splitlines() if line.strip()]
        by_source = {row["source_name_key"]: row for row in links}
        self.assertEqual(by_source["grok_x"]["triage_layer"], "shortlist")
        self.assertEqual(by_source["aihot"]["triage_layer"], "muted")
        self.assertEqual(by_source["aihot"]["mute_reason"], "unverified_content")

    def test_16_high_discrimination_tag_vocabulary_rejects_generic_filler_tags(self):
        self.assertEqual(len(gen.TAGS), 16)
        self.assertIn("GTM", gen.TAGS)
        self.assertNotIn("LLM", gen.TAGS)
        self.assertNotIn("Product", gen.TAGS)
        self.assertNotIn("AI PM", gen.TAGS)

    def test_shortlist_hard_cap_at_10_demotes_overflow_deterministically(self):
        facts = []
        annotations = {"date": DATE, "briefing": {label: "完整要点分析。" for label in gen.PLAN_B_LABELS}, "items": []}
        for i in range(13):
            key = f"https://example.com/item-{i:02d}"
            facts.append({
                "id": f"{DATE}-{i:02d}",
                "date": DATE,
                "canonical_key": key,
                "title": f"Item {i}",
                "original_url": key,
                "source_url": key,
                "source_origin": "primary" if i < 2 else "aggregator",
                "source_role": "daily_discovery",
                "source_name": "AIhot",
                "source_mix_note": "",
                "source_name_key": "aihot",
                "aihot_id": f"id-{i}",
                "aihot_summary": "摘要内容",
                "aihot_summary_status": "verified",
                "metadata_status": "complete",
                "discovery_summary": "",
                "display_summary": "摘要内容",
                "published_at": DATE + "T01:00:00Z",
                "original_verification": {"status": "verified_content", "evidence_type": "original_web_probe"},
            })
            # Make items 10, 11, 12 P0 high-fit so they MUST survive the cap over earlier P1 low-fit items
            priority = "P0" if i >= 10 else "P1"
            fit = "high" if i >= 10 else "low"
            annotations["items"].append(self._make_item_annotation(key, priority=priority, status="selected", practice_fit=fit))

        merged = gen.merge_annotations(facts, annotations, DATE)
        shortlist = [r for r in merged if r["reading_pack_status"] == "selected"]
        overflow = [r for r in merged if r.get("mute_reason") == "shortlist_cap_overflow"]
        self.assertEqual(len(shortlist), 10)
        self.assertEqual(len(overflow), 3)
        self.assertTrue(all(r["triage_layer"] == "shortlist" for r in shortlist))
        self.assertTrue(all(r["triage_layer"] == "muted" and r["reading_pack_status"] == "candidate" for r in overflow))
        shortlist_keys = {r["canonical_key"] for r in shortlist}
        for i in (10, 11, 12):
            self.assertIn(f"https://example.com/item-{i:02d}", shortlist_keys)

    def test_grok_x_raw_ingests_with_source_api_evidence_without_web_scrape(self):
        self.raw()
        grok_path = self.root / "state/daily/active" / f"{DATE}-grok-x-raw.json"
        sources.write_json(grok_path, {
            "schema_version": 1,
            "date": DATE,
            "fetched_at": DATE + "T01:00:00Z",
            "status": "ok",
            "items": [
                {
                    "title": "Stripe 披露 AI Agent 按次计费新方案",
                    "author_handle": "patrickc",
                    "original_url": "https://x.com/patrickc/status/1999999999999999999",
                    "published_at": DATE,
                    "summary": "Stripe 推出面向 AI Agent 的微支付与用量计费接口，单日调用增长 3 倍。",
                    "commercialization_angle": "按结果/用量计费基础设施已成熟，2B AI 产品可直接复用。",
                    "topic_tags": ["business model", "2B"],
                    "evidence_type": "source_api_evidence",
                    "track": "track_a",
                    "cited_in_response": True,
                }
            ],
        })
        states = sources.verify(self.root, DATE)
        facts = gen.trusted_facts(self.root, DATE, states)
        x_facts = [f for f in facts if f["source_name_key"] == "grok_x"]
        self.assertEqual(len(x_facts), 1)
        xf = x_facts[0]
        self.assertEqual(xf["original_verification"]["status"], "verified_content")
        self.assertEqual(xf["original_verification"]["evidence_type"], "source_api_evidence")
        self.assertEqual(xf["metadata_status"], "complete")
        self.assertIn("用量计费", xf["display_summary"])

    def test_github_fetch_uses_recency_filtered_stars_sort_and_excludes_stale_repos(self):
        captured_urls = []

        class FakeClient:
            def get(self, url, headers=None):
                captured_urls.append(url)
                payload = {
                    "items": [
                        {"full_name": "modelcontextprotocol/servers", "html_url": "https://github.com/modelcontextprotocol/servers", "description": "stale mega repo", "stargazers_count": 50000, "pushed_at": DATE + "T01:00:00Z", "topics": ["mcp"]},
                        {"full_name": "neworg/fresh-mcp-eval", "html_url": "https://github.com/neworg/fresh-mcp-eval", "description": "fresh eval tool", "stargazers_count": 180, "pushed_at": DATE + "T01:00:00Z", "topics": ["mcp"]},
                    ]
                }
                return sources.HttpResponse(200, {}, json.dumps(payload).encode(), url)

            def remember(self, response):
                pass

        body, mode = sources._fetch_github(
            self.root,
            DATE,
            historical=False,
            client=FakeClient(),
            code_root=Path(__file__).resolve().parents[1],
        )
        self.assertEqual(mode, "search_api")
        self.assertTrue(captured_urls)
        self.assertIn("sort=stars", captured_urls[0])
        self.assertIn("stars%3A%3E50", captured_urls[0])
        self.assertIn("created%3A%3E", captured_urls[0])
        self.assertIn("pushed%3A%3E", captured_urls[0])
        saved = json.loads(body)
        names = [item["full_name"] for item in saved["items"]]
        self.assertEqual(names, ["neworg/fresh-mcp-eval"])


if __name__ == "__main__":
    unittest.main()
