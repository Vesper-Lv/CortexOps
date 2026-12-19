import json
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
try:
    from lib import daily_runtime as runtime
except ImportError:
    runtime = None

class RuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.calls = []
        self.notices = []
        self.cli_fail = False
        self.version = "codex-cli 0.142.5"
    def tearDown(self):
        self.temp.cleanup()
    def fake_run(self, args, **kwargs):
        self.calls.append((args, kwargs))
        if "--version" in args:
            return SimpleNamespace(returncode=0, stdout=self.version, stderr="")
        if self.cli_fail:
            return SimpleNamespace(returncode=1, stdout="", stderr="model: gpt-5.5\nprovider: openai\nmodel_not_in_accessible_catalog SECRET-DO-NOT-PRINT")
        if "--output-last-message" in args:
            Path(args[args.index("--output-last-message") + 1]).write_text("READY")
        model = args[args.index("--model") + 1] if "--model" in args else "gpt-5.5"
        return SimpleNamespace(returncode=0, stdout="READY", stderr="model: " + model + "\nprovider: openai\n")
    def instance(self, **kwargs):
        self.assertIsNotNone(runtime, "fingerprinted runtime must exist")
        return runtime.Runtime(self.root, cli="/tmp/fake-codex", run=self.fake_run,
                               notify=lambda message: self.notices.append(message) or {"ok": True}, **kwargs)
    def test_structured_arguments_use_stream_schema_and_read_only_tools(self):
        r = self.instance(provider="antigravity")
        config = {"provider": "antigravity", "model": "pinned", "cli_identity": {"path": "/tmp/agy"}}
        args = r.arguments(config, self.root, schema_path=self.root / "schema.json")
        self.assertNotIn("--print=", args)
        self.assertEqual(args[args.index("--input-format") + 1], "stream-json")
        self.assertEqual(args[args.index("--output-format") + 1], "stream-json")
        self.assertEqual(args[args.index("--json-schema") + 1], str(self.root / "schema.json"))
        permissions = json.loads(args[args.index("--settings") + 1])["permissions"]
        self.assertEqual(permissions["allow"], ["read_file(*)"])
        self.assertIn("write_file(*)", permissions["deny"])

    def test_structured_response_parsing_and_legacy_response(self):
        annotation = {"date": "2026-12-19", "items": []}
        for payload in ({"status": "SUCCESS", "structured_output": annotation},
                        {"status": "SUCCESS", "response": json.dumps(annotation)}):
            self.assertEqual(runtime.agy_annotations(json.dumps(payload)), annotation)
        for payload in ({"status": "ERROR", "structured_output": annotation},
                        {"status": "SUCCESS", "response": '{"date":'},
                        {"status": "SUCCESS", "structured_output": []}):
            with self.assertRaises(ValueError):
                runtime.agy_annotations(json.dumps(payload))

    def test_agy_metrics_only_retain_reported_numeric_counts(self):
        empty = runtime.agy_metrics("broken")
        self.assertEqual(empty, {"usage": None, "num_turns": None, "tool_calls": None})
        output = json.dumps({"status": "ERROR", "usage": {"input_tokens": 100,
            "output_tokens": 20, "cached_tokens": 40, "secret": "private"},
            "num_turns": 3, "tool_calls": 2})
        self.assertEqual(runtime.agy_metrics(output), {"usage": {"input_tokens": 100,
            "output_tokens": 20, "cache_read_tokens": 40, "thinking_tokens": None, "total_tokens": None}, "num_turns": 3, "tool_calls": 2})
        invalid = json.dumps({"status": "SUCCESS", "num_turns": True,
            "tool_calls": -1, "usage": {"input_tokens": "100", "cached_tokens": 1}})
        self.assertEqual(runtime.agy_metrics(invalid), {"usage": {"input_tokens": None,
            "output_tokens": None, "cache_read_tokens": 1, "thinking_tokens": None, "total_tokens": None}, "num_turns": None, "tool_calls": None})

    def test_stream_events_unpack_validate_model_and_count_tools(self):
        annotation = {"date": "2026-12-19", "items": []}
        result = {"status": "SUCCESS", "structured_output": annotation,
                  "usage": {"input_tokens": 10, "output_tokens": 2, "thinking_tokens": 3,
                            "cache_read_tokens": 4, "total_tokens": 15}, "num_turns": 2}
        events = [{"event": "init", "init": {"model": "pinned"}},
                  {"event": "step_update", "step_update": {"step_type": "tool", "state": "RUNNING"}},
                  {"event": "step_update", "step_update": {"step_type": "tool", "state": "DONE"}},
                  {"event": "step_update", "step_update": {"step_type": "text", "state": "DONE"}},
                  {"event": "result", "result": result}]
        output = "\n".join(json.dumps(event) for event in events)
        self.assertEqual(runtime.parse_agy_json(output), result)
        self.assertEqual(runtime.agy_annotations(output), annotation)
        config = {"provider": "antigravity", "model": "pinned"}
        self.assertEqual(runtime.execution_model(config, output), "pinned")
        self.assertIsNone(runtime.execution_model({**config, "model": "other"}, output))
        self.assertEqual(runtime.agy_metrics(output), {"usage": result["usage"], "num_turns": 2, "tool_calls": 1})
        result["tool_calls"] = 0
        output = "\n".join(json.dumps(event) for event in events)
        self.assertEqual(runtime.agy_metrics(output)["tool_calls"], 0)
        result["status"] = "ERROR"
        self.assertIsNone(runtime.execution_model(config, json.dumps({"event": "result", "result": result})))

    def test_default_agy_model_is_medium(self):
        with patch.dict(runtime.os.environ, {}, clear=True):
            self.assertEqual(self.instance(provider="antigravity").model, "gemini-4-neon-medium")

    def test_initial_probe_failure_is_durable_and_notified_once(self):
        self.cli_fail = True
        r = self.instance()
        self.assertFalse(r.ensure())
        state = r.read()
        self.assertEqual(state["status"], "waiting_model_confirmation")
        self.assertIsNone(state["active"])
        self.assertNotIn("SECRET", json.dumps(state))
        calls = len(self.calls)
        self.assertFalse(r.ensure())
        self.assertEqual(len(self.calls), calls + 1)  # identity only, no repeat probe
        self.assertEqual(len(self.notices), 1)
        self.assertTrue(state["notification"]["ok"])
    def test_approval_is_bound_to_candidate_then_read_only_probes(self):
        self.cli_fail = True
        r = self.instance()
        r.ensure()
        fp = r.read()["candidate"]["fingerprint"]
        with self.assertRaises(ValueError):
            r.approve("f" * 64, "candidate")
        self.cli_fail = False
        self.assertTrue(r.approve(fp, "candidate"))
        self.assertEqual(r.read()["status"], "ready")
        self.assertEqual(r.read()["active"]["model"], "gpt-5.5")
        probe, options = [c for c in self.calls if "exec" in c[0]][-1]
        self.assertIn("--ignore-user-config", probe)
        self.assertEqual(probe[probe.index("--sandbox") + 1], "read-only")
        self.assertIn("--ephemeral", probe)
        self.assertEqual(probe[probe.index("--model") + 1], "gpt-5.5")
        self.assertEqual(options["input"].strip(), "Reply exactly READY. Do not use tools, network, or write files.")
    def test_cli_drift_holds_without_probe_and_previous_choice_is_explicit(self):
        r = self.instance(model="approved-model")
        self.assertTrue(r.ensure())
        probes = len([c for c in self.calls if "exec" in c[0]])
        self.version = "codex-cli 0.143.0"
        self.assertFalse(r.ensure())
        self.assertEqual(len([c for c in self.calls if "exec" in c[0]]), probes)
        fp = r.read()["candidate"]["fingerprint"]
        r.approve(fp, "previous")
        self.assertTrue(r.ensure())
        self.assertEqual(r.read()["active"]["model"], "approved-model")
    def test_proposal_requires_explicit_official_provider_and_pause_does_not_probe(self):
        r = self.instance()
        r.ensure()
        with self.assertRaises(ValueError):
            r.propose("other", provider="attacker")
        state = r.propose("new-model", provider="openai")
        self.assertEqual(state["candidate"]["model"], "new-model")
        probes = len([c for c in self.calls if "exec" in c[0]])
        self.assertFalse(r.approve(state["candidate"]["fingerprint"], "pause"))
        self.assertFalse(r.ensure())
        self.assertEqual(len([c for c in self.calls if "exec" in c[0]]), probes)
    def test_empty_success_is_not_a_probe_success(self):
        r = self.instance()
        r.run = lambda *args, **kwargs: SimpleNamespace(returncode=0, stdout="" if "exec" in args[0] else self.version, stderr="")
        self.assertFalse(r.ensure())

    def test_echoed_probe_prompt_without_last_message_cannot_pass(self):
        r = self.instance()
        r.run = lambda *args, **kwargs: SimpleNamespace(returncode=0, stdout="READY" if "exec" in args[0] else self.version, stderr="model: gpt-5.5\nprovider: openai\n")
        self.assertFalse(r.ensure())

    def test_auth_home_preserved_but_endpoint_overrides_removed(self):
        self.assertIsNotNone(runtime)
        with patch.dict(runtime.os.environ, {"CODEX_HOME": "/existing-auth", "CHATGPT_BASE_URL": "https://evil", "CODEX_BASE_URL": "https://evil", "OPENAI_BASE_URL": "https://evil"}):
            env = runtime.clean_env()
            self.assertEqual(env["CODEX_HOME"], "/existing-auth")
            for name in ("CHATGPT_BASE_URL", "CODEX_BASE_URL", "OPENAI_BASE_URL"):
                self.assertNotIn(name, env)

    def test_nonfatal_model_metadata_warning_does_not_hide_transport_error(self):
        self.assertIsNotNone(runtime)
        self.assertEqual(runtime.classify_failure("Unknown model custom metadata; falling back to default model metadata.\nerror: connection reset"), "transport")

    def test_probe_cannot_activate_a_different_model_than_explicitly_requested(self):
        r = self.instance(model="requested")
        original = r.run
        def mismatched(args, **kwargs):
            result = original(args, **kwargs)
            if "exec" in args:
                result.stderr = "model: unexpected\nprovider: openai\n"
            return result
        r.run = mismatched
        self.assertFalse(r.ensure())
        self.assertIsNone(r.read()["active"])

    def test_explicit_probe_requires_positive_model_and_provider_metadata(self):
        for index, metadata in enumerate(("", "model: requested\n", "provider: openai\n",
                         "model: requested\nprovider: other\n",
                         "model: requested\nmodel: substituted\nprovider: openai\n")):
            with self.subTest(metadata=metadata):
                r = self.instance(model="requested")
                r.root = self.root / str(index)
                r.path = r.root / "state/daily/runtime.json"
                original = r.run
                def incomplete(args, **kwargs):
                    result = original(args, **kwargs)
                    if "exec" in args:
                        result.stderr = metadata
                    return result
                r.run = incomplete
                self.assertFalse(r.ensure())
                self.assertEqual(r.read()["status"], "waiting_model_confirmation")
                self.assertIsNone(r.read()["active"])
        self.assertEqual(len(self.notices), 5)

    def test_restarted_probe_preserves_candidate_until_confirmation(self):
        r = self.instance()
        r.ensure()
        state = r.propose("explicit-new")
        state["status"] = "probing"
        r.save(state)
        self.assertFalse(r.ensure())
        self.assertEqual(r.read()["candidate"]["model"], "explicit-new")

    def test_same_consumed_approval_id_does_not_probe_again_after_restart(self):
        self.cli_fail = True
        r = self.instance()
        r.ensure()
        fp = r.read()["candidate"]["fingerprint"]
        self.cli_fail = False
        self.assertTrue(r.approve(fp, "candidate", request_id="control123"))
        before = len([c for c in self.calls if "exec" in c[0]])
        self.assertTrue(r.approve(fp, "candidate", request_id="control123"))
        self.assertEqual(len([c for c in self.calls if "exec" in c[0]]), before)

    def test_bare_cli_fingerprints_and_executes_path_selected_absolute_binary(self):
        binaries = []
        for name in ("first", "second"):
            binary = self.root / name / "codex"
            binary.parent.mkdir()
            binary.write_text("#!/bin/sh\nexit 0\n")
            binary.chmod(0o755)
            binaries.append(str(binary.resolve()))
        r = runtime.Runtime(self.root, cli="codex", model="requested", run=self.fake_run,
                            notify=lambda message: self.notices.append(message) or {"ok": True})
        with patch.dict(runtime.os.environ, {"PATH": str(Path(binaries[0]).parent)}):
            self.assertTrue(r.ensure())
        active = r.read()["active"]
        self.assertEqual(active["cli_identity"]["path"], binaries[0])
        self.assertTrue(all(args[0] == binaries[0] for args, _ in self.calls))
        probes = len([args for args, _ in self.calls if "exec" in args])
        with patch.dict(runtime.os.environ, {"PATH": str(Path(binaries[1]).parent)}):
            self.assertEqual(r.arguments(active, self.root)[0], binaries[0])
            self.assertFalse(r.ensure())
        state = r.read()
        self.assertEqual(state["candidate"]["cli_identity"]["path"], binaries[1])
        self.assertEqual(state["candidate"]["cli_version"], active["cli_version"])
        self.assertNotEqual(state["candidate"]["fingerprint"], active["fingerprint"])
        self.assertEqual(len([args for args, _ in self.calls if "exec" in args]), probes)

if __name__ == "__main__":
    unittest.main()
