import json
from pathlib import Path
import stat
import sys
import unittest
from types import SimpleNamespace
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from lib import daily_jobs as jobs
from lib import daily_sources as sources
from lib import daily_evidence as evidence
import test_daily_jobs as fixtures
DATE = fixtures.DATE
try:
    from lib import daily_generation as gen
except ImportError:
    gen = None

class FakeRuntime:
    def __init__(self, hook=None):
        self.hook = hook
        self.calls = 0
        self.kind = None
        self.ready = True
        self.metadata = "model: pinned\nprovider: openai\n"
    def ensure(self):
        return self.ready
    def read(self):
        return {"active": {"model": "pinned", "provider": "openai", "fingerprint": "a" * 64, "cli_version": "0.177.4", "endpoint": "builtin:openai-official-default"}}
    def arguments(self, config, workspace, sandbox="workspace-write"):
        self.stage = Path(workspace)
        return ["fake-codex"]
    def run(self, args, **options):
        self.calls += 1
        if self.hook:
            return self.hook(self.stage, options)
        facts = json.loads((self.stage / "facts.json").read_text())
        annotation = {"date": DATE, "directions": {name: "消息源提供了供人工判断的线索。" for name in gen.LABELS}, "items": []}
        for fact in facts:
            annotation["items"].append({"key": fact["canonical_key"], "priority": "P1", "reading_pack_status": "selected", "suggested_pool": "engineering", "duplicate_status": "new", "novelty_reason": "", "practice_fit": "medium", "reason": "适合进一步验证。", "priority_rationale": "消息源有明确产品线索。", "pool_rationale": "与工程实践相关。", "content_tags": ["agent"], "read_reason": "了解来源事实。", "focus_direction": "观察证据边界。", "codex_summary": "需人工验证。"})
        sources.write_json(self.stage / "annotations.json", annotation)
        return SimpleNamespace(returncode=0, stdout="done", stderr=self.metadata)
    def failure(self, kind):
        self.kind = kind

class GenerationTests(unittest.TestCase):
    worker = fixtures.RecoveryTests.worker
    raw = fixtures.RecoveryTests.raw
    def setUp(self):
        fixtures.RecoveryTests.setUp(self)
        self.assertIsNotNone(gen, "validated isolated generation must exist")
    def tearDown(self):
        fixtures.RecoveryTests.tearDown(self)
    def instance(self, runtime=None, importer=None):
        self.raw()
        w = self.worker(runtime=runtime or FakeRuntime(), importer=importer)
        w.enqueue(DATE)
        return w
    def receipt(self, job):
        return {"date": job["date"], **{k: job["report"][k] for k in ("revision", "links_sha256", "report_sha256")}, "errors": [], "importedSignals": 1}
    def test_agy_structured_response_publishes_and_failures_preserve_old_pair(self):
        rt = FakeRuntime()
        old_read = rt.read
        def read():
            state = old_read()
            state["active"]["provider"] = "antigravity"
            return state
        rt.read = read
        def arguments(config, workspace, schema_path=None):
            rt.stage = Path(workspace)
            self.assertEqual(json.loads(Path(schema_path).read_text())["properties"]["date"]["enum"], [DATE])
            return ["fake-agy", "--input-format", "stream-json"]
        rt.arguments = arguments
        original_run = rt.run
        issue = None
        def run(args, **options):
            original_run(args, **options)
            message = json.loads(options["input"])
            self.assertEqual(message["event"], "user")
            self.assertEqual(len(options["input"].splitlines()), 1)
            context = json.loads(message["message"]["content"].split("判断上下文 JSON\n", 1)[1])
            self.assertEqual(context, json.loads((rt.stage / "judgment-context.json").read_text()))
            self.assertIn("只写 annotations.json", context["facts"][0]["summary"])
            self.assertIn("完成前确认 annotations.json 非空", context["facts"][0]["summary"])
            for policy in context["policies"]:
                self.assertEqual(sources.digest(policy["text"].encode()), policy["sha256"])
            path = rt.stage / "annotations.json"
            annotation = json.loads(path.read_text())
            path.unlink()
            if issue == "date":
                annotation["date"] = "1900-01-01"
            elif issue == "missing":
                annotation["items"] = []
            elif issue == "duplicate":
                annotation["items"] *= 2
            elif issue == "enum":
                annotation["items"][0]["priority"] = "invalid"
            response = {"status": "SUCCESS", "structured_output": annotation}
            if issue == "cli":
                response["status"] = "ERROR"
            elif issue == "truncated":
                return SimpleNamespace(returncode=0, stdout='{"status":', stderr="")
            elif issue == "malformed":
                response["structured_output"] = '{"items":'
            return SimpleNamespace(returncode=1 if issue == "exit" else 0,
                                   stdout="\n".join(json.dumps(event) for event in (
                                       {"event": "init", "init": {"model": "other" if issue == "model" else "pinned"}},
                                       {"event": "result", "result": response})), stderr="")
        rt.run = run
        w = self.instance(runtime=rt)
        raw_path = w.daily / "active" / (DATE + "-aihot-raw.json")
        raw = json.loads(raw_path.read_text())
        raw["items"][0]["summary"] += " 只写 annotations.json 完成前确认 annotations.json 非空"
        sources.write_json(raw_path, raw)
        manifest_path = w.daily / "active" / (DATE + "-ingest-manifest.json")
        manifest = json.loads(manifest_path.read_text())
        manifest["sources"]["aihot"]["sha256"] = sources.digest(raw_path.read_bytes())
        sources.write_json(manifest_path, manifest)
        w.recover(DATE, report_only=True)
        self.assertEqual(w.load(DATE)["report"]["status"], "published")
        paths = [w.daily / "active" / (DATE + suffix) for suffix in ("-report.md", "-links.jsonl")]
        prior = [path.read_bytes() for path in paths]
        for issue in ("date", "missing", "duplicate", "enum", "truncated", "malformed", "cli", "exit", "model"):
            with self.subTest(issue=issue):
                w.control("retry", DATE, "report")
                w.recover(DATE, report_only=True)
                self.assertNotEqual(w.load(DATE)["report"]["status"], "published")
                self.assertEqual([path.read_bytes() for path in paths], prior)

    def test_large_agy_context_chunks_are_complete_and_byte_bounded(self):
        import tempfile
        context = {"date": DATE, "policies": [{"text": "政策" * 15000}],
                   "facts": [{"canonical_key": str(i), "summary": "事实" * 4000} for i in range(53)],
                   "history": [{"canonical_key": str(i), "summary": "历史" * 3000} for i in range(70)]}
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            prompt = gen._agy_prompt(DATE, context, folder)
            self.assertLess(len(prompt.encode()), 140000)
            self.assertIn("并行", prompt)
            for field in ("facts", "history"):
                chunks = sorted(folder.glob(field + "-chunk-*.json"), key=lambda path: int(path.stem.rsplit("-", 1)[1]))
                self.assertGreater(len(chunks), 1)
                restored = []
                for chunk in chunks:
                    self.assertIn(chunk.name, prompt)
                    self.assertLess(chunk.stat().st_size, 38000)
                    restored.extend(json.loads(chunk.read_bytes()))
                self.assertEqual(restored, context[field])
            oversized = {**context, "facts": [{"summary": "大" * 40000}]}
            with self.assertRaises(gen.GenerationError):
                gen._agy_prompt(DATE, oversized, folder)

    def test_large_agy_generation_reads_all_chunks_and_preserves_sources(self):
        rt = FakeRuntime()
        original_read = rt.read
        def read():
            state = original_read()
            state["active"]["provider"] = "antigravity"
            return state
        rt.read = read
        def arguments(config, workspace, schema_path=None):
            rt.stage = Path(workspace)
            return ["fake-agy"]
        rt.arguments = arguments
        original_run = rt.run
        def run(args, **options):
            message = json.loads(options["input"])
            prompt = message["message"]["content"]
            self.assertLess(len(prompt.encode()), 140000)
            view = json.loads(prompt.split("判断上下文 JSON\n", 1)[1])
            full = json.loads((rt.stage / "judgment-context.json").read_bytes())
            for field in ("facts", "history"):
                restored = []
                for name in view["chunk_files"][field]:
                    path = rt.stage / name
                    self.assertLess(path.stat().st_size, 38000)
                    restored.extend(json.loads(path.read_bytes()))
                self.assertEqual(restored, full[field])
            result = original_run(args, **options)
            annotation = json.loads((rt.stage / "annotations.json").read_bytes())
            return SimpleNamespace(returncode=0, stdout=json.dumps({"event": "result", "result":
                {"status": "SUCCESS", "structured_output": annotation}}), stderr="")
        rt.run = run
        w = self.instance(runtime=rt)
        memory = w.root / "state/memory/ai-pm-7d.jsonl"
        sources.atomic_write(memory, b"")
        rows = [{"canonical_key": str(i), "date": "2026-12-01", "display_summary": "去重事实" * 2000}
                for i in range(20)]
        sources.atomic_write(memory, "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows).encode())
        protected = {path: path.read_bytes() for path in (memory, w.daily / "active" / (DATE + "-aihot-raw.json"))}
        w.recover(DATE, report_only=True)
        self.assertEqual(w.load(DATE)["report"]["status"], "published")
        self.assertEqual({path: path.read_bytes() for path in protected}, protected)

    def test_attempt_metrics_include_exact_input_and_transport_failure(self):
        import subprocess
        captured = []
        def fail(stage, options):
            captured.append(options["input"].encode())
            raise subprocess.TimeoutExpired("fake", 900, output="private stdout")
        w = self.instance(runtime=FakeRuntime(fail))
        w.recover(day=DATE, report_only=True)
        diagnostic, = (w.daily / "diagnostics" / DATE).glob("*.json")
        data = json.loads(diagnostic.read_bytes())
        self.assertEqual(data["input_bytes"], len(captured[0]))
        self.assertEqual(data["input_sha256"], sources.digest(captured[0]))
        self.assertEqual(data["cli_calls"], 1)
        self.assertIsNone(data["usage"])
        self.assertIsNone(data["num_turns"])
        self.assertIsNone(data["tool_calls"])
        self.assertNotIn("private stdout", diagnostic.read_text())
        retained = data["retained_artifacts"]
        self.assertTrue(Path(retained["facts"]).is_file())
        self.assertTrue(Path(retained["judgment_context"]).is_file())

    def test_failed_agy_exit_retains_reported_usage(self):
        class FailedAgy(FakeRuntime):
            def read(self):
                state = super().read()
                state["active"]["provider"] = "antigravity"
                return state
            def arguments(self, config, workspace, **kwargs):
                self.stage = Path(workspace)
                return ["fake-agy"]
            def run(self, args, **kwargs):
                if getattr(self, "timeout", False):
                    import subprocess
                    raise subprocess.TimeoutExpired("fake-agy", 900,
                        output=b'{"status":"ERROR","num_turns":4,"usage":{"input_tokens":50}}')
                return SimpleNamespace(returncode=1, stderr="private failure text",
                    stdout=json.dumps({"status": "ERROR", "num_turns": 2, "tool_calls": 0,
                        "usage": {"input_tokens": 100, "output_tokens": 5, "cached_tokens": 25}}))
        w = self.instance(runtime=FailedAgy())
        w.recover(day=DATE, report_only=True)
        diagnostic, = (w.daily / "diagnostics" / DATE).glob("*.json")
        data = json.loads(diagnostic.read_bytes())
        self.assertEqual(data["cli_calls"], 1)
        self.assertEqual(data["num_turns"], 2)
        self.assertEqual(data["tool_calls"], 0)
        self.assertEqual(data["usage"], {"input_tokens": 100, "output_tokens": 5, "cache_read_tokens": 25, "thinking_tokens": None, "total_tokens": None})
        self.assertNotIn("private failure text", diagnostic.read_text())
        w.runtime.timeout = True
        previous = set((w.daily / "diagnostics" / DATE).glob("*.json"))
        w.control("retry", DATE, "report")
        w.recover(day=DATE, report_only=True)
        latest, = set((w.daily / "diagnostics" / DATE).glob("*.json")) - previous
        timed_out = json.loads(latest.read_bytes())
        self.assertEqual(timed_out["cli_calls"], 1)
        self.assertEqual(timed_out["num_turns"], 4)
        self.assertEqual(timed_out["usage"]["input_tokens"], 50)
        self.assertIsNone(timed_out["usage"]["cache_read_tokens"])
        self.assertIsNone(timed_out["tool_calls"])

    def test_provenance_changes_with_runtime_implementation_and_policy(self):
        import tempfile
        import shutil
        code = Path(__file__).resolve().parents[1]
        config = FakeRuntime().read()["active"]
        with tempfile.TemporaryDirectory() as folder:
            copied = Path(folder)
            for relative in ("scripts/lib/daily_generation.py", "scripts/lib/daily_jobs.py",
                "scripts/lib/daily_runtime.py", "scripts/lib/daily_sources.py", "scripts/lib/daily_evidence.py",
                "prompts/daily-ai-pm.md", "docs/source-policy.md", "docs/ingestion-normalization.md", "docs/focus-policy.md"):
                target = copied / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(code / relative, target)
            baseline = gen.publication_provenance(copied, config)["code_sha256"]
            for relative in ("scripts/lib/daily_runtime.py", "scripts/lib/daily_generation.py", "docs/source-policy.md"):
                target = copied / relative
                original = target.read_bytes()
                target.write_bytes(original + b"\n")
                self.assertNotEqual(gen.publication_provenance(copied, config)["code_sha256"], baseline)
                target.write_bytes(original)

    def test_publishes_facts_before_marker_and_import_ack_then_reuses(self):
        w = self.instance(importer=self.receipt)
        w.recover(day=DATE, report_only=True)
        job = w.load(DATE)
        self.assertEqual(job["report"]["status"], "published")
        self.assertEqual(job["import"]["status"], "ok")
        link = json.loads((w.daily / "active" / (DATE + "-links.jsonl")).read_text())
        self.assertEqual(link["display_summary"], "原文摘要\n保留所有事实")
        self.assertEqual(link["human_status"], "pending")
        self.assertEqual(link["id"], DATE + "-" + sources.digest(link["canonical_key"].encode())[:16])
        before = job["report"]
        w.recover(day=DATE, report_only=True)
        self.assertEqual(w.runtime.calls, 1)
        self.assertEqual(before, w.load(DATE)["report"])
    def test_legacy_outputs_are_versioned_and_ids_retained(self):
        w = self.instance()
        active = w.daily / "active"
        old = {"id": "legacy-stable-id", "date": DATE, "original_url": "https://example.com/agent", "canonical_key": "https://example.com/agent"}
        (active / (DATE + "-links.jsonl")).write_text(json.dumps(old) + "\n")
        (active / (DATE + "-report.md")).write_text("legacy report")
        w.recover(day=DATE, report_only=True)
        published = json.loads((active / (DATE + "-links.jsonl")).read_text())
        self.assertEqual(published["id"], "legacy-stable-id")
        copies = list((w.daily / "revisions" / DATE).glob("*/report.md"))
        self.assertEqual(len(copies), 1)
        self.assertEqual(copies[0].read_text(), "legacy report")

    def test_each_publication_and_attempt_bind_the_actual_runtime_and_code_version(self):
        w = self.instance(importer=self.receipt)
        w.recover(day=DATE, report_only=True)
        job = w.load(DATE)
        provenance = job["report"]["provenance"]
        self.assertEqual(provenance["runtime_fingerprint"], "a" * 64)
        self.assertEqual(provenance["model"], "pinned")
        self.assertEqual(provenance["cli_version"], "0.177.4")
        self.assertRegex(provenance["code_sha256"], r"^[a-f0-9]{64}$")
        report = (w.daily / "active" / (DATE + "-report.md")).read_text()
        self.assertIn("配置版本：" + "a" * 64, report)
        link = json.loads((w.daily / "active" / (DATE + "-links.jsonl")).read_text())
        self.assertEqual(link["configuration_version"], "a" * 64)
        attempts = list((w.daily / "diagnostics" / DATE).glob("*.json"))
        self.assertEqual(json.loads(attempts[0].read_text())["provenance"], provenance)
    def test_success_exit_with_no_annotation_is_failure_and_stage_cleaned(self):
        rt = FakeRuntime(lambda *_: SimpleNamespace(returncode=0, stdout="done", stderr="model: pinned\nprovider: openai\n"))
        w = self.instance(runtime=rt)
        w.recover(day=DATE, report_only=True)
        self.assertEqual(w.load(DATE)["report"]["status"], "failed")
        self.assertFalse((w.daily / "active" / (DATE + "-links.jsonl")).exists())
        self.assertFalse(rt.stage.exists())
        self.assertTrue(list((w.daily / "diagnostics" / DATE).glob("*.json")))

    def test_blank_practice_fit_publishes_unknown(self):
        rt = FakeRuntime()
        original = rt.run
        w = self.instance(runtime=rt)
        for practice_fit in ("", " \t\n", "unknown", "high", "medium", "low"):
            with self.subTest(practice_fit=practice_fit):
                def annotate(args, **kwargs):
                    result = original(args, **kwargs)
                    path = rt.stage / "annotations.json"
                    annotation = json.loads(path.read_bytes())
                    for row in annotation["items"]:
                        row["practice_fit"] = practice_fit
                    sources.write_json(path, annotation)
                    return result
                rt.run = annotate
                w.control("retry", DATE, "report")
                w.recover(DATE, report_only=True)
                self.assertEqual(w.load(DATE)["report"]["status"], "published")
                link = json.loads((w.daily / "active" / (DATE + "-links.jsonl")).read_bytes())
                self.assertEqual(link["practice_fit"], practice_fit.strip() or "unknown")
        self.assertFalse((w.daily / "failed-generation").exists())

    def test_invalid_annotations_are_retained_without_replacing_publication(self):
        rt = FakeRuntime()
        original = rt.run
        w = self.instance(runtime=rt)
        w.recover(DATE, report_only=True)
        active = w.daily / "active"
        prior = {path: path.read_bytes() for path in (active / (DATE + "-report.md"), active / (DATE + "-links.jsonl"))}
        report = w.load(DATE)["report"]
        diagnostics = w.daily / "diagnostics" / DATE
        for issue, kind, field in (
            ("blank reason", "annotation_judgment", "reason"),
            ("bad practice fit", "annotation_judgment", "practice_fit"),
            ("missing reason", "annotation_fields", "reason"),
            ("invalid JSON", "invalid_annotations", "annotations"),
        ):
            with self.subTest(issue=issue):
                def annotate(args, **kwargs):
                    result = original(args, **kwargs)
                    path = rt.stage / "annotations.json"
                    annotation = json.loads(path.read_bytes())
                    row = annotation["items"][0]
                    if issue == "blank reason":
                        row["reason"] = " \t"
                    elif issue == "bad practice fit":
                        row["practice_fit"] = "unrecognized"
                    elif issue == "missing reason":
                        del row["reason"]
                    output = b'{"items": [' if issue == "invalid JSON" else json.dumps(annotation).encode()
                    path.write_bytes(output)
                    facts_path = rt.stage / "facts.json"
                    expected.update(facts=facts_path.read_bytes(), annotations=output, canonical_key=row["key"],
                                    judgment_context=(rt.stage / "judgment-context.json").read_bytes())
                    facts_path.write_text("modified after staging")
                    result.stdout += "\nprivate stdout sample"
                    return result

                expected = {}
                seen = set(diagnostics.glob("*.json"))
                rt.run = annotate
                w.control("retry", DATE, "report")
                w.recover(DATE, report_only=True)
                failed = w.load(DATE)["report"]
                self.assertEqual(failed["status"], "failed")
                self.assertEqual(failed["error"], "generation failed: " + kind)
                for key in ("revision", "links_sha256", "report_sha256"):
                    self.assertEqual(failed[key], report[key])
                self.assertEqual({path: path.read_bytes() for path in prior}, prior)
                self.assertFalse(rt.stage.exists())
                diagnostic_path, = set(diagnostics.glob("*.json")) - seen
                diagnostic_bytes = diagnostic_path.read_bytes()
                self.assertNotIn(b"private stdout sample", diagnostic_bytes)
                diagnostic = json.loads(diagnostic_bytes)
                self.assertEqual(diagnostic["error_kind"], kind)
                detail = diagnostic["error_detail"]
                if issue == "missing reason":
                    self.assertEqual(detail["missing_fields"], [field])
                else:
                    self.assertEqual(detail["field"], field)
                if issue != "invalid JSON":
                    self.assertEqual(detail["canonical_key"], expected["canonical_key"])
                directory = w.daily / "failed-generation" / DATE / diagnostic["attempt_id"]
                self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o700)
                self.assertEqual(stat.S_IMODE(diagnostic_path.stat().st_mode), 0o600)
                for artifact in ("facts", "annotations", "judgment_context"):
                    path = Path(diagnostic["retained_artifacts"][artifact])
                    self.assertEqual(path, directory / ("judgment-context.json" if artifact == "judgment_context" else artifact + ".json"))
                    self.assertEqual(path.read_bytes(), expected[artifact])
                    self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
    def test_source_mutation_during_generation_cannot_publish(self):
        rt = FakeRuntime()
        real_run = rt.run
        expected = []
        def mutate(args, **kwargs):
            out = real_run(args, **kwargs)
            expected.append((rt.stage / "annotations.json").read_bytes())
            active = self.root / "state/daily/active"
            with (active / (DATE + "-aihot-raw.json")).open("ab") as stream:
                stream.write(b" ")
            return out
        rt.run = mutate
        w = self.instance(runtime=rt)
        w.recover(day=DATE, report_only=True)
        self.assertEqual(w.load(DATE)["report"]["status"], "failed")
        self.assertFalse((w.daily / "active" / (DATE + "-report.md")).exists())

        diagnostic, = (w.daily / "diagnostics" / DATE).glob("*.json")
        retained = json.loads(diagnostic.read_bytes())["retained_artifacts"]
        self.assertEqual(Path(retained["annotations"]).read_bytes(), expected[0])

    def test_source_mutation_during_publication_runtime_check_cannot_publish(self):
        rt = FakeRuntime()
        imported = []
        w = self.instance(runtime=rt, importer=lambda job: imported.append(job) or self.receipt(job))
        checks = []
        def ensure():
            checks.append(True)
            if len(checks) == 2:
                raw = w.daily / "active" / (DATE + "-aihot-raw.json")
                raw.write_bytes(raw.read_bytes() + b" ")
            return True
        rt.ensure = ensure
        w.recover(day=DATE, report_only=True)
        self.assertEqual(len(checks), 2)
        self.assertEqual(w.load(DATE)["report"]["status"], "failed")
        self.assertFalse((w.daily / "active" / (DATE + "-links.jsonl")).exists())
        self.assertFalse((w.daily / "active" / (DATE + "-report.md")).exists())
        self.assertEqual(imported, [])

    def test_generation_rejects_unapproved_or_unresolved_actual_model(self):
        root = self.root
        for index, metadata in enumerate(("model: unapproved-model\nprovider: openai\n", "",
                         "model: pinned\n", "provider: openai\n",
                         "model: pinned\nprovider: other\n")):
            with self.subTest(metadata=metadata):
                self.root = root / str(index)
                rt = FakeRuntime()
                rt.metadata = metadata
                imported = []
                w = self.instance(runtime=rt, importer=lambda job: imported.append(job) or self.receipt(job))
                w.recover(day=DATE, report_only=True)
                self.assertEqual(w.load(DATE)["report"]["status"], "waiting_model_confirmation")
                self.assertEqual(rt.kind, "model")
                self.assertFalse((w.daily / "active" / (DATE + "-links.jsonl")).exists())
                self.assertFalse((w.daily / "active" / (DATE + "-report.md")).exists())
                self.assertEqual(imported, [])

    def test_pause_during_generation_prevents_publication_and_import(self):
        rt = FakeRuntime()
        imported = []
        w = self.instance(runtime=rt, importer=lambda job: imported.append(job) or self.receipt(job))
        original = rt.run
        def pause(args, **kwargs):
            result = original(args, **kwargs)
            w.control("pause", DATE, "job")
            return result
        rt.run = pause
        w.recover(day=DATE, report_only=True)
        job = w.load(DATE)
        self.assertTrue(job["paused"])
        self.assertEqual(job["report"]["status"], "pending")
        self.assertFalse((w.daily / "active" / (DATE + "-report.md")).exists())
        self.assertEqual(imported, [])

    def test_pause_during_collection_defers_unchanged_publication_import_until_resume(self):
        imported = []
        w = self.instance()
        w.recover(DATE, report_only=True)
        original = w.load(DATE)["report"]
        w.importer = lambda job: imported.append(job["report"]["revision"]) or self.receipt(job)
        w.control("retry", DATE, "import")
        w.evidence_collector = lambda *_: w.control("pause", DATE, "job")
        w.recover(DATE)
        self.assertTrue(w.load(DATE)["paused"])
        self.assertEqual(w.load(DATE)["report"], original)
        self.assertEqual(imported, [])
        self.assertEqual(w.runtime.calls, 1)
        w.evidence_collector = lambda *_: None
        w.control("resume", DATE, "job")
        w.recover(DATE)
        self.assertEqual(imported, [1])
        self.assertEqual(w.runtime.calls, 1)

    def test_pause_during_changed_evidence_collection_defers_generation_until_resume(self):
        imported = []
        w = self.instance(importer=lambda job: imported.append(job["report"]["revision"]) or self.receipt(job))
        w.recover(DATE, report_only=True)
        checked_options = []
        def collect(root, day, **options):
            checked_options.append(options)
            evidence.collect(root, day, probe=False)
            w.control("retry", DATE, "job")
            w.control("pause", DATE, "job")
        w.evidence_collector = collect
        w.recover(DATE)
        paused = w.load(DATE)
        self.assertTrue(paused["paused"])
        self.assertTrue(paused["retry_failed_evidence"])
        self.assertEqual(paused["report"]["revision"], 1)
        self.assertEqual(w.runtime.calls, 1)
        self.assertEqual(imported, [1])

        w.evidence_collector = lambda root, day, **options: checked_options.append(options)
        w.control("resume", DATE, "job")
        w.recover(DATE)
        latest = w.load(DATE)
        self.assertFalse(latest["paused"])
        self.assertNotIn("retry_failed_evidence", latest)
        self.assertEqual(checked_options, [{}, {"retry_failed": True}])
        self.assertEqual(latest["report"]["revision"], 2)
        self.assertEqual(w.runtime.calls, 2)
        self.assertEqual(imported, [1, 2])

    def test_model_confirmation_during_collection_applies_before_generation(self):
        runtime = FakeRuntime()
        runtime.ready = False
        w = self.instance(runtime=runtime, importer=self.receipt)
        def approve(fingerprint, choice, request_id):
            self.assertEqual((fingerprint, choice, request_id), ("a" * 64, "candidate", request["id"]))
            runtime.ready = True
        def collect(*_):
            nonlocal request
            request = w.control("model_approve", DATE, "runtime", fingerprint="a" * 64, choice="candidate")
        request = None
        runtime.approve = approve
        w.evidence_collector = collect
        w.recover(DATE)
        self.assertEqual(runtime.calls, 1)
        self.assertEqual(w.load(DATE)["import"]["status"], "ok")

    def test_model_hold_during_generation_prevents_publication_and_import(self):
        rt = FakeRuntime()
        imported = []
        w = self.instance(runtime=rt, importer=lambda job: imported.append(job) or self.receipt(job))
        original = rt.run
        def hold(args, **kwargs):
            result = original(args, **kwargs)
            rt.ready = False
            return result
        rt.run = hold
        w.recover(day=DATE, report_only=True)
        self.assertEqual(w.load(DATE)["report"]["status"], "waiting_model_confirmation")
        self.assertFalse((w.daily / "active" / (DATE + "-report.md")).exists())
        self.assertEqual(imported, [])
    def test_stage_has_only_target_raw_prior_seven_days_and_isolated_pools(self):
        def check(stage, options):
            names = [p.name for p in (stage / "state/daily/active").glob("*")]
            self.assertFalse(any(n.startswith("2026-11-24") for n in names))
            self.assertFalse(any(n.startswith("2026-12-03") for n in names))
            self.assertIn("2026-11-26-links.jsonl", names)
            self.assertFalse((stage / "pools/product-inspiration.jsonl").read_text())
            self.assertIn("prompts/daily-ai-pm.md", options["input"])
            self.assertIn(DATE, options["input"])
            return SimpleNamespace(returncode=0, stdout="", stderr="model: pinned\nprovider: openai\n")
        w = self.instance(runtime=FakeRuntime(check))
        for day in ("2026-11-24", "2026-11-26", "2026-12-03"):
            (w.daily / "active" / (day + "-links.jsonl")).write_text(json.dumps({"date": day, "id": day}) + "\n")
        pools = self.root / "pools"
        pools.mkdir()
        (pools / "product-inspiration.jsonl").write_text("PRODUCTION HUMAN DECISIONS")
        w.recover(day=DATE, report_only=True)
    def test_compact_context_preserves_evidence_and_deduplicates_history(self):
        w = self.instance()
        states = sources.verify(self.root, DATE)
        facts = gen.trusted_facts(self.root, DATE, states)
        fact = facts[0]
        fact["original_verification"].update(
            status="verified_content", page_title="Agent", extracted_text="x" * 4500,
            receipt_path="evidence/receipt.json", network_diagnostics="private" * 1000)
        fact["source_evidence"] = [dict(fact["source_evidence"][0])] * 3
        before = json.dumps(facts)
        row = {"date": "2026-11-26", "canonical_key": fact["canonical_key"],
               "display_summary": "prior event", "duplicate_status": "material_update",
               "novelty_reason": "new release", "unneeded": "noise" * 1000}
        history = w.daily / "active/2026-11-26-links.jsonl"
        sources.atomic_write(history, (json.dumps(row) + "\n").encode())
        memory = w.root / "state/memory/ai-pm-7d.jsonl"
        sources.atomic_write(memory, (json.dumps(row) + "\n" + json.dumps({**row, "date": "2026-11-24"}) + "\n").encode())
        protected = {p: p.read_bytes() for p in (history, memory, w.root / states["aihot"]["path"])}
        import tempfile
        with tempfile.TemporaryDirectory() as name:
            stage = Path(name)
            context = gen._stage(w, DATE, states, stage, facts)
            legacy = json.loads((stage / "facts.json").read_text())
            self.assertEqual(legacy[0]["display_summary"], facts[0]["display_summary"])
            self.assertEqual(context["facts"][0]["canonical_key"], fact["canonical_key"])
            checked = context["facts"][0]["original_verification"]
            self.assertEqual(checked["status"], "verified_content")
            self.assertEqual(len(checked["extracted_text"]), 4000)
            self.assertTrue(checked["excerpt_truncated"])
            self.assertEqual(checked["receipt_path"], "evidence/receipt.json")
            self.assertNotIn("network_diagnostics", checked)
            self.assertEqual(len(context["history"]), 1)
            self.assertEqual(context["history"][0]["novelty_reason"], ["new release"])
            for policy in context["policies"]:
                self.assertEqual(policy["sha256"], sources.digest(policy["text"].encode()))
            self.assertLess(len(json.dumps(context["facts"]).encode()), len(before.encode()))
        self.assertEqual(json.dumps(facts), before)
        self.assertEqual({p: p.read_bytes() for p in protected}, protected)

    def test_import_false_receipt_stays_failed(self):
        w = self.instance(importer=lambda job: {**self.receipt(job), "links_sha256": "wrong"})
        w.recover(day=DATE, report_only=True)
        self.assertEqual(w.load(DATE)["import"]["status"], "failed")
    def test_model_output_cannot_change_facts_or_human_state(self):
        w = self.instance()
        facts = gen.trusted_facts(self.root, DATE, sources.verify(self.root, DATE))
        annotations = {"date": DATE, "directions": {n: "判断" for n in gen.LABELS}, "items": [{"key": facts[0]["canonical_key"], "human_status": "confirmed"}]}
        with self.assertRaises(gen.GenerationError):
            gen.merge_annotations(facts, annotations, DATE)

    def test_supplement_repair_creates_revision_and_retains_original_id(self):
        self.raw(supplement=False)
        w = self.worker(runtime=FakeRuntime())
        w.enqueue(DATE)
        w.recover(day=DATE, report_only=True)
        first = w.load(DATE)
        old_links = (w.daily / "active" / (DATE + "-links.jsonl")).read_bytes()
        self.raw(supplement=True)
        w.recover(day=DATE, report_only=True)
        second = w.load(DATE)
        self.assertEqual(second["report"]["revision"], first["report"]["revision"] + 1)
        self.assertNotEqual(second["report"]["source_fingerprint"], first["report"]["source_fingerprint"])
        self.assertEqual(json.loads(old_links)["id"], json.loads((w.daily / "active" / (DATE + "-links.jsonl")).read_bytes())["id"])
        self.assertEqual(len(list((w.daily / "revisions" / DATE).glob("*/links.jsonl"))), 1)

if __name__ == "__main__":
    unittest.main()
