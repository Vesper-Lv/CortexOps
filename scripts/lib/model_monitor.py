"""Automated model catalog + pricing (USD & CNY) + Diff engine (stdlib only).

Fetches two unauthenticated machine-readable catalogs:
1. OpenRouter Models API (`https://openrouter.ai/api/v1/models`)
2. LiteLLM official pricing table (`BerriAI/litellm` `model_prices_and_context_window.json`)
Plus an optional USD->CNY FX lookup (`open.er-api.com`) with safe config fallback.

Outputs under `state/models/`:
- `snapshot.json`: latest normalized catalog for curated providers with dual USD/CNY per-1M pricing
- `changelog.jsonl`: append-only structured Diff stream (`new_model`, `price_drop`, `spec_upgrade`, `removed_or_deprecated`)
- `sync-manifest.json`: run health, FX rate provenance, source status, and counts
"""
from __future__ import annotations

from datetime import date as Date, datetime, timedelta, timezone
import json
from pathlib import Path
import re
import subprocess
import tempfile
import tomllib
from urllib.parse import urlsplit

from . import daily_sources as src

ALLOWED_HOSTS = {
    "openrouter.ai",
    "raw.githubusercontent.com",
    "open.er-api.com",
}

NOISE_SUFFIXES = (":free", ":extended", ":nitro", ":floor", ":online", ":beta", ":exacto")


def checked_monitor_url(url: str) -> str:
    parsed = urlsplit(url)
    try:
        port = parsed.port
    except ValueError as exc:
        raise src.SourceError("redirect", "invalid model monitor URL port") from exc
    if parsed.scheme != "https" or parsed.username or parsed.password or port not in (None, 443):
        raise src.SourceError("redirect", "model monitor requires credential-free HTTPS")
    if parsed.hostname not in ALLOWED_HOSTS:
        raise src.SourceError("redirect", f"untrusted model monitor host: {parsed.hostname}")
    return url


def curl_get(url: str, headers: dict[str, str] | None = None) -> src.HttpResponse:
    checked_monitor_url(url)
    req_headers = {"User-Agent": "CortexOps/1.0", "Accept": "application/json", **(headers or {})}
    with tempfile.TemporaryDirectory(prefix="cortexops-models-") as name:
        folder = Path(name)
        header_config = folder / "request.conf"
        for key, value in req_headers.items():
            if "\r" in key + value or "\n" in key + value:
                raise src.SourceError("contract", "invalid request header")
        header_config.write_text(
            "".join("header = " + json.dumps(f"{k}: {v}") + "\n" for k, v in req_headers.items()),
            encoding="utf-8",
        )
        header_config.chmod(0o600)
        args = [
            "curl",
            "--disable",
            "--compressed",
            "-4",
            "-sS",
            "--connect-timeout",
            "15",
            "--max-time",
            "60",
            "-D",
            str(folder / "headers"),
            "-o",
            str(folder / "body"),
            "-w",
            "%{http_code}",
            "--config",
            str(header_config),
            url,
        ]
        result = subprocess.run(args, capture_output=True, text=True)
        if result.returncode:
            raise src.SourceError("transport", f"model monitor curl failure (exit {result.returncode})")
        try:
            status = int(result.stdout)
        except ValueError as exc:
            raise src.SourceError("transport", "curl did not return HTTP status") from exc
        response_headers: dict[str, str] = {}
        for line in (folder / "headers").read_text(errors="replace").splitlines():
            if line.upper().startswith("HTTP/"):
                response_headers = {}
            elif ":" in line:
                k, v = line.split(":", 1)
                response_headers[k.lower().strip()] = v.strip()
        return src.HttpResponse(status, response_headers, (folder / "body").read_bytes(), url)


def _to_float(value: object) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
        return num if num >= 0 else None
    except (TypeError, ValueError):
        return None


def _per_million(per_token_usd: float | None) -> float | None:
    if per_token_usd is None:
        return None
    return round(per_token_usd * 1_000_000.0, 4)


def _to_cny(usd_per_m: float | None, fx_rate: float) -> float | None:
    if usd_per_m is None:
        return None
    return round(usd_per_m * fx_rate, 4)


def _dual_price(per_token_usd: float | None, fx_rate: float) -> dict[str, float | None]:
    usd = _per_million(per_token_usd)
    return {"usd": usd, "cny": _to_cny(usd, fx_rate)}


def load_monitor_config(config_path: str | Path) -> dict:
    return tomllib.loads(Path(config_path).read_text(encoding="utf-8"))


def fetch_fx_rate(url: str, fallback: float, transport=curl_get) -> dict:
    try:
        resp = transport(url)
        if resp.status == 200:
            data = json.loads(resp.body)
            rates = data.get("rates") if isinstance(data, dict) else None
            cny = _to_float(rates.get("CNY")) if isinstance(rates, dict) else None
            if cny and 4.0 <= cny <= 12.0:
                return {
                    "usd_to_cny": round(cny, 4),
                    "source": "live_er_api",
                    "fetched_at": src.timestamp(),
                }
    except (src.SourceError, ValueError, UnicodeError):
        pass
    return {
        "usd_to_cny": round(float(fallback), 4),
        "source": "config_fallback",
        "fetched_at": src.timestamp(),
    }


def _match_openrouter_provider(model_id: str, providers: list[dict]) -> dict | None:
    low = model_id.lower()
    for p in providers:
        for prefix in p.get("openrouter_prefixes", []):
            if low.startswith(prefix.lower()):
                return p
    return None


def _canonical_slug(provider_key: str, raw_id: str) -> str:
    slug = raw_id.strip().lower()
    if "/" in slug:
        slug = slug.split("/", 1)[1]
    for suf in NOISE_SUFFIXES:
        if slug.endswith(suf):
            slug = slug[: -len(suf)]
    return f"{provider_key}/{slug}"


def normalize_openrouter_models(payload: dict, providers: list[dict], fx_rate: float) -> dict[str, dict]:
    items = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        raise src.SourceError("content", "OpenRouter models payload missing data[]")
    out: dict[str, dict] = {}
    for row in items:
        if not isinstance(row, dict):
            continue
        raw_id = str(row.get("id") or "").strip()
        if not raw_id or any(raw_id.lower().endswith(s) for s in NOISE_SUFFIXES):
            continue
        provider = _match_openrouter_provider(raw_id, providers)
        if not provider:
            continue
        pricing = row.get("pricing") if isinstance(row.get("pricing"), dict) else {}
        in_tok = _to_float(pricing.get("prompt"))
        out_tok = _to_float(pricing.get("completion"))
        cache_read_tok = _to_float(pricing.get("input_cache_read"))
        cache_write_tok = _to_float(pricing.get("input_cache_write"))
        arch = row.get("architecture") if isinstance(row.get("architecture"), dict) else {}
        input_mods = arch.get("input_modalities") if isinstance(arch.get("input_modalities"), list) else []
        supported_params = row.get("supported_parameters") if isinstance(row.get("supported_parameters"), list) else []

        cid = _canonical_slug(provider["key"], raw_id)
        created = row.get("created")
        created_iso = (
            datetime.fromtimestamp(int(created), tz=timezone.utc).strftime("%Y-%m-%d")
            if isinstance(created, (int, float)) and created > 0
            else None
        )
        out[cid] = {
            "id": cid,
            "openrouter_id": raw_id,
            "litellm_id": None,
            "provider": provider["key"],
            "provider_label": provider["label"],
            "name": str(row.get("name") or raw_id).strip(),
            "released_at": created_iso,
            "context_length": int(row["context_length"]) if isinstance(row.get("context_length"), (int, float)) else None,
            "max_output_tokens": (
                int(row["top_provider"]["max_completion_tokens"])
                if isinstance(row.get("top_provider"), dict)
                and isinstance(row["top_provider"].get("max_completion_tokens"), (int, float))
                else None
            ),
            "pricing_per_1m": {
                "input": _dual_price(in_tok, fx_rate),
                "output": _dual_price(out_tok, fx_rate),
                "cache_read": _dual_price(cache_read_tok, fx_rate),
                "cache_write": _dual_price(cache_write_tok, fx_rate),
            },
            "capabilities": {
                "vision": "image" in [str(m).lower() for m in input_mods],
                "tools": "tools" in [str(p).lower() for p in supported_params],
                "reasoning": any(k in [str(p).lower() for p in supported_params] for k in ("reasoning", "include_reasoning")),
                "prompt_caching": cache_read_tok is not None,
            },
            "sources": ["openrouter"],
            "deprecated": bool(row.get("expiration_date")),
            "expiration_date": row.get("expiration_date"),
        }
    return out


def _match_litellm_provider(model_key: str, entry: dict, providers: list[dict]) -> dict | None:
    if model_key == "sample_spec":
        return None
    mode = str(entry.get("mode") or "").lower()
    if mode and mode not in {"chat", "completion", "responses"}:
        return None
    low_key = model_key.lower()
    if "/" in low_key:
        prefix, tail = low_key.split("/", 1)
    else:
        prefix, tail = "", low_key
    litellm_prov = str(entry.get("litellm_provider") or "").lower()
    # Skip third-party reseller / cloud mirror duplicates unless direct provider.
    if prefix in {"openrouter", "bedrock", "azure", "azure_ai", "together_ai", "fireworks_ai", "groq", "deepinfra", "replicate", "cloudflare", "nebius", "sambanova", "cerebras", "perplexity"}:
        return None

    for p in providers:
        direct_provs = {x.lower() for x in p.get("litellm_providers", [])}
        direct_prefixes = tuple(x.lower() for x in p.get("litellm_prefixes", []))
        if litellm_prov in direct_provs or prefix in direct_provs:
            if not direct_prefixes or tail.startswith(direct_prefixes):
                return p
        if not prefix and direct_prefixes and tail.startswith(direct_prefixes):
            return p
    return None


def merge_litellm_models(
    models: dict[str, dict],
    litellm_payload: dict,
    providers: list[dict],
    fx_rate: float,
) -> dict[str, dict]:
    if not isinstance(litellm_payload, dict):
        raise src.SourceError("content", "LiteLLM payload must be a JSON object")

    for raw_key, entry in litellm_payload.items():
        if not isinstance(entry, dict):
            continue
        provider = _match_litellm_provider(raw_key, entry, providers)
        if not provider:
            continue
        in_tok = _to_float(entry.get("input_cost_per_token"))
        out_tok = _to_float(entry.get("output_cost_per_token"))
        cache_read_tok = _to_float(entry.get("cache_read_input_token_cost"))
        cache_write_tok = _to_float(entry.get("cache_creation_input_token_cost"))
        if in_tok is None and out_tok is None:
            continue

        cid = _canonical_slug(provider["key"], raw_key)
        ctx = entry.get("max_input_tokens") or entry.get("max_tokens")
        max_out = entry.get("max_output_tokens")
        deprecated = bool(entry.get("deprecation_date"))

        if cid in models:
            existing = models[cid]
            existing["litellm_id"] = raw_key
            if "litellm" not in existing["sources"]:
                existing["sources"].append("litellm")
            if existing["pricing_per_1m"]["cache_read"]["usd"] is None and cache_read_tok is not None:
                existing["pricing_per_1m"]["cache_read"] = _dual_price(cache_read_tok, fx_rate)
                existing["capabilities"]["prompt_caching"] = True
            if existing["pricing_per_1m"]["cache_write"]["usd"] is None and cache_write_tok is not None:
                existing["pricing_per_1m"]["cache_write"] = _dual_price(cache_write_tok, fx_rate)
            if existing["max_output_tokens"] is None and isinstance(max_out, (int, float)):
                existing["max_output_tokens"] = int(max_out)
            if deprecated:
                existing["deprecated"] = True
                existing["expiration_date"] = entry.get("deprecation_date")
            continue

        models[cid] = {
            "id": cid,
            "openrouter_id": None,
            "litellm_id": raw_key,
            "provider": provider["key"],
            "provider_label": provider["label"],
            "name": raw_key.split("/", 1)[-1],
            "released_at": None,
            "context_length": int(ctx) if isinstance(ctx, (int, float)) else None,
            "max_output_tokens": int(max_out) if isinstance(max_out, (int, float)) else None,
            "pricing_per_1m": {
                "input": _dual_price(in_tok, fx_rate),
                "output": _dual_price(out_tok, fx_rate),
                "cache_read": _dual_price(cache_read_tok, fx_rate),
                "cache_write": _dual_price(cache_write_tok, fx_rate),
            },
            "capabilities": {
                "vision": bool(entry.get("supports_vision")),
                "tools": bool(entry.get("supports_function_calling")),
                "reasoning": bool(entry.get("supports_reasoning")),
                "prompt_caching": bool(entry.get("supports_prompt_caching") or cache_read_tok is not None),
            },
            "sources": ["litellm"],
            "deprecated": deprecated,
            "expiration_date": entry.get("deprecation_date"),
        }
    return models


def compute_model_diffs(
    previous_models: dict[str, dict],
    current_models: dict[str, dict],
    *,
    day_str: str,
    fx_rate: float,
    price_drop_threshold_pct: float = 20.0,
    context_upgrade_ratio: float = 1.5,
) -> list[dict]:
    """Compute structured high-signal model diffs between two snapshots."""
    if not previous_models:
        return []

    events: list[dict] = []

    for cid, cur in sorted(current_models.items()):
        prev = previous_models.get(cid)
        if prev is None:
            events.append(
                {
                    "date": day_str,
                    "event_type": "new_model",
                    "model_id": cid,
                    "provider": cur["provider"],
                    "provider_label": cur["provider_label"],
                    "name": cur["name"],
                    "summary": (
                        f"上线新模型 {cur['name']}（{cur['provider_label']}）"
                        + _price_snippet(cur["pricing_per_1m"])
                    ),
                    "after": {
                        "pricing_per_1m": cur["pricing_per_1m"],
                        "context_length": cur.get("context_length"),
                    },
                    "fx_rate_usd_cny": fx_rate,
                }
            )
            continue

        # 1. Significant price drop (>= threshold)
        for side, label in (("input", "输入"), ("output", "输出")):
            old_usd = prev.get("pricing_per_1m", {}).get(side, {}).get("usd")
            new_usd = cur.get("pricing_per_1m", {}).get(side, {}).get("usd")
            if old_usd and new_usd is not None and old_usd > 0 and new_usd < old_usd:
                drop_pct = round((old_usd - new_usd) / old_usd * 100.0, 1)
                if drop_pct >= price_drop_threshold_pct:
                    old_cny = round(old_usd * fx_rate, 4)
                    new_cny = cur["pricing_per_1m"][side]["cny"]
                    events.append(
                        {
                            "date": day_str,
                            "event_type": "price_drop",
                            "model_id": cid,
                            "provider": cur["provider"],
                            "provider_label": cur["provider_label"],
                            "name": cur["name"],
                            "metric": f"{side}_price_per_1m",
                            "drop_pct": drop_pct,
                            "summary": (
                                f"{cur['name']} {label}降价 {drop_pct}%："
                                f"${old_usd} → ${new_usd}/1M（约 ¥{old_cny} → ¥{new_cny}/1M）"
                            ),
                            "before": {"usd": old_usd, "cny": old_cny},
                            "after": {"usd": new_usd, "cny": new_cny},
                            "fx_rate_usd_cny": fx_rate,
                        }
                    )

        # 2. Significant context or capability upgrade
        old_ctx = prev.get("context_length")
        new_ctx = cur.get("context_length")
        if old_ctx and new_ctx and old_ctx > 0 and (new_ctx / old_ctx) >= context_upgrade_ratio:
            events.append(
                {
                    "date": day_str,
                    "event_type": "spec_upgrade",
                    "model_id": cid,
                    "provider": cur["provider"],
                    "provider_label": cur["provider_label"],
                    "name": cur["name"],
                    "metric": "context_length",
                    "summary": f"{cur['name']} 上下文扩容：{old_ctx:,} → {new_ctx:,} tokens",
                    "before": {"context_length": old_ctx},
                    "after": {"context_length": new_ctx},
                    "fx_rate_usd_cny": fx_rate,
                }
            )
        if not prev.get("capabilities", {}).get("prompt_caching") and cur.get("capabilities", {}).get("prompt_caching"):
            events.append(
                {
                    "date": day_str,
                    "event_type": "spec_upgrade",
                    "model_id": cid,
                    "provider": cur["provider"],
                    "provider_label": cur["provider_label"],
                    "name": cur["name"],
                    "metric": "prompt_caching",
                    "summary": f"{cur['name']} 新增 Prompt Caching 折扣支持",
                    "before": {"prompt_caching": False},
                    "after": {"prompt_caching": True},
                    "fx_rate_usd_cny": fx_rate,
                }
            )

        # 3. Newly marked deprecated
        if not prev.get("deprecated") and cur.get("deprecated"):
            events.append(
                {
                    "date": day_str,
                    "event_type": "deprecated_or_removed",
                    "model_id": cid,
                    "provider": cur["provider"],
                    "provider_label": cur["provider_label"],
                    "name": cur["name"],
                    "summary": f"{cur['name']} 标记为即将弃用（截止：{cur.get('expiration_date') or '待定'}）",
                    "fx_rate_usd_cny": fx_rate,
                }
            )

    # 4. Removed models
    for cid, prev in sorted(previous_models.items()):
        if cid not in current_models:
            events.append(
                {
                    "date": day_str,
                    "event_type": "deprecated_or_removed",
                    "model_id": cid,
                    "provider": prev["provider"],
                    "provider_label": prev["provider_label"],
                    "name": prev["name"],
                    "summary": f"{prev['name']}（{prev['provider_label']}）已从目录移除或下线",
                    "fx_rate_usd_cny": fx_rate,
                }
            )

    return events


def _price_snippet(pricing_per_1m: dict) -> str:
    inp = pricing_per_1m.get("input", {})
    out = pricing_per_1m.get("output", {})
    if inp.get("usd") is None and out.get("usd") is None:
        return ""
    return (
        f" · 输入 ${inp.get('usd')}/1M (¥{inp.get('cny')})"
        f" / 输出 ${out.get('usd')}/1M (¥{out.get('cny')})"
    )


def sync_models(
    data_root: str | Path,
    config_path: str | Path,
    *,
    transport=curl_get,
    reference_date: Date | None = None,
) -> dict:
    """Fetch OpenRouter + LiteLLM catalogs, convert USD->CNY, compute diffs, and write state/models/."""
    root = Path(data_root)
    models_dir = root / "state/models"
    snapshot_path = models_dir / "snapshot.json"
    changelog_path = models_dir / "changelog.jsonl"
    manifest_path = models_dir / "sync-manifest.json"

    ref = reference_date or datetime.now(src.SHANGHAI).date()
    day_str = ref.isoformat()
    cfg = load_monitor_config(config_path)
    src_cfg = cfg.get("sources", {})
    diff_cfg = cfg.get("diff", {})
    providers = cfg.get("providers", [])
    quick_links = cfg.get("quick_links", [])

    fx = fetch_fx_rate(
        str(src_cfg.get("fx_rate_url", "https://open.er-api.com/v6/latest/USD")),
        float(src_cfg.get("fallback_usd_cny", 7.25)),
        transport=transport,
    )
    fx_rate = fx["usd_to_cny"]

    models: dict[str, dict] = {}
    source_status: dict[str, dict] = {}
    errors: list[dict] = []

    # Source 1: OpenRouter
    or_url = str(src_cfg.get("openrouter_models_url", "https://openrouter.ai/api/v1/models"))
    try:
        resp = transport(or_url)
        if resp.status != 200:
            raise src.SourceError("server" if resp.status >= 500 else "contract", f"OpenRouter HTTP {resp.status}", resp.status)
        or_payload = json.loads(resp.body)
        or_models = normalize_openrouter_models(or_payload, providers, fx_rate)
        models.update(or_models)
        source_status["openrouter"] = {"status": "ok", "matched_count": len(or_models), "sha256": src.digest(resp.body)}
    except (src.SourceError, ValueError, UnicodeError) as exc:
        source_status["openrouter"] = {"status": "error", "error": str(exc)}
        errors.append({"source": "openrouter", "error": str(exc)})

    # Source 2: LiteLLM
    ll_url = str(
        src_cfg.get(
            "litellm_prices_url",
            "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",
        )
    )
    try:
        resp = transport(ll_url)
        if resp.status != 200:
            raise src.SourceError("server" if resp.status >= 500 else "contract", f"LiteLLM HTTP {resp.status}", resp.status)
        ll_payload = json.loads(resp.body)
        before_count = len(models)
        merge_litellm_models(models, ll_payload, providers, fx_rate)
        source_status["litellm"] = {
            "status": "ok",
            "added_or_enriched_total": len(models),
            "newly_added": len(models) - before_count,
            "sha256": src.digest(resp.body),
        }
    except (src.SourceError, ValueError, UnicodeError) as exc:
        source_status["litellm"] = {"status": "error", "error": str(exc)}
        errors.append({"source": "litellm", "error": str(exc)})

    if not models:
        manifest = {
            "date": day_str,
            "synced_at": src.timestamp(),
            "status": "error",
            "fx": fx,
            "sources": source_status,
            "total_models": 0,
            "new_diff_events": 0,
            "errors": errors,
        }
        src.write_json(manifest_path, manifest)
        return manifest

    prev_snapshot = src.read_json(snapshot_path, {}) or {}
    prev_models = prev_snapshot.get("models", {}) if isinstance(prev_snapshot.get("models"), dict) else {}

    diff_events = compute_model_diffs(
        prev_models,
        models,
        day_str=day_str,
        fx_rate=fx_rate,
        price_drop_threshold_pct=float(diff_cfg.get("price_drop_threshold_pct", 20.0)),
        context_upgrade_ratio=float(diff_cfg.get("context_upgrade_ratio", 1.5)),
    )

    # Persist snapshot
    by_provider: dict[str, int] = {}
    for m in models.values():
        by_provider[m["provider"]] = by_provider.get(m["provider"], 0) + 1

    snapshot_doc = {
        "schema_version": 1,
        "date": day_str,
        "synced_at": src.timestamp(),
        "fx": fx,
        "providers": [{"key": p["key"], "label": p["label"], "count": by_provider.get(p["key"], 0)} for p in providers],
        "quick_links": quick_links,
        "models": dict(sorted(models.items())),
    }
    src.write_json(snapshot_path, snapshot_doc)

    # Append deduplicated diff events & trim old changelog entries
    keep_days = int(diff_cfg.get("changelog_keep_days", 90))
    cutoff_day = (ref - timedelta(days=keep_days)).isoformat()
    existing_events: list[dict] = []
    if changelog_path.is_file():
        for line in changelog_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                ev = json.loads(line)
                if ev.get("date", "") >= cutoff_day:
                    existing_events.append(ev)

    seen_keys = {(e.get("date"), e.get("event_type"), e.get("model_id"), e.get("metric")) for e in existing_events}
    appended = 0
    for ev in diff_events:
        k = (ev.get("date"), ev.get("event_type"), ev.get("model_id"), ev.get("metric"))
        if k not in seen_keys:
            existing_events.append(ev)
            seen_keys.add(k)
            appended += 1

    body = "".join(json.dumps(e, ensure_ascii=False) + "\n" for e in existing_events).encode("utf-8")
    src.atomic_write(changelog_path, body)

    manifest = {
        "date": day_str,
        "synced_at": snapshot_doc["synced_at"],
        "status": "ok",
        "fx": fx,
        "sources": source_status,
        "providers": snapshot_doc["providers"],
        "total_models": len(models),
        "new_diff_events": appended,
        "total_changelog_events": len(existing_events),
        "errors": errors,
    }
    src.write_json(manifest_path, manifest)
    return manifest
