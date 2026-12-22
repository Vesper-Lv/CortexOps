#!/usr/bin/env bash
# Shared helpers for AI CLI automation runners (weekly / paper-radar / monthly).
# v1.1 default engine: Antigravity CLI (`agy`, Gemini 4 Neon) with auto-update disabled.
# Set AUTOMATION_ENGINE=codex to fall back to legacy Codex CLI if ever needed.

resolve_week_sunday() {
  if [[ -n "${1:-}" ]]; then
    echo "$1"
    return
  fi
  local dow
  dow=$(TZ=Asia/Shanghai date +%u)
  if [[ "$dow" -eq 7 ]]; then
    TZ=Asia/Shanghai date +%Y-%m-%d
  else
    TZ=Asia/Shanghai date -v-"${dow}"d +%Y-%m-%d
  fi
}

resolve_month_first() {
  if [[ -n "${1:-}" ]]; then
    echo "$1"
    return
  fi
  TZ=Asia/Shanghai date +%Y-%m-01
}

resolve_agy_bin() {
  local bin="${AGY_BIN:-}"
  if [[ -n "$bin" ]]; then
    echo "$bin"
    return
  fi
  if command -v agy >/dev/null 2>&1; then
    command -v agy
  elif [[ -x "/opt/homebrew/bin/agy" ]]; then
    echo "/opt/homebrew/bin/agy"
  elif [[ -x "${HOME}/.local/bin/agy" ]]; then
    echo "${HOME}/.local/bin/agy"
  fi
}

default_agy_model() {
  local root="$1"
  local model
  model="$(PYTHONPATH="$root" python3 -c 'from scripts.lib.daily_runtime import DEFAULT_AGY_MODEL; print(DEFAULT_AGY_MODEL)' 2>/dev/null || true)"
  if [[ -z "$model" ]]; then
    model="gemini-4-neon-medium"
  fi
  echo "$model"
}

resolve_codex_bin() {
  local bin="${CODEX_BIN:-}"
  if [[ -n "$bin" ]]; then
    echo "$bin"
    return
  fi
  if command -v codex >/dev/null 2>&1; then
    command -v codex
  elif [[ -x "${HOME}/.local/bin/codex" ]]; then
    echo "${HOME}/.local/bin/codex"
  elif [[ -x "${HOME}/.npm-global/bin/codex" ]]; then
    echo "${HOME}/.npm-global/bin/codex"
  fi
}

log_automation() {
  local log_file="$1"
  shift
  echo "[$(date '+%Y-%m-%d %H:%M:%S %Z')] $*" | tee -a "$log_file"
}

read_prompt_file() {
  local prompt_path="$1"

  PROMPT_PATH="$prompt_path" python3 - <<'PY'
import os
from pathlib import Path

prompt_path = Path(os.environ["PROMPT_PATH"])
text = prompt_path.read_text(encoding="utf-8")
if text.startswith("---\n"):
    _, _, text = text.partition("\n---\n")
print(text, end="" if text.endswith("\n") else "\n")
PY
}

build_prompt_with_header() {
  local run_date="$1"
  local report_date="$2"
  local target_rel="$3"
  local prompt_path="$4"
  local context_path="${5:-}"

  CONTEXT_PATH="$context_path" RUN_DATE="$run_date" REPORT_DATE="$report_date" TARGET_REL="$target_rel" PROMPT_PATH="$prompt_path" python3 - <<'PY'
import os
from pathlib import Path

run_date = os.environ["RUN_DATE"]
report_date = os.environ["REPORT_DATE"]
target_rel = os.environ["TARGET_REL"]
prompt_path = Path(os.environ["PROMPT_PATH"])
base = prompt_path.read_text(encoding="utf-8")
if base.startswith("---\n"):
    _, _, rest = base.partition("\n---\n")
    base = rest
header = f"""【运行指令 — 优先于下文占位符】
- 运行日（Asia/Shanghai）：{run_date}
- 本报告文件名日期：{report_date}
- 必须将完整报告写入此确切路径（不要用 YYYY-MM-DD 占位符、不要改日期）：
  {target_rel}
- 禁止写到 state/daily/、仓库根目录、或用运行日代替上述日期。

"""
context_path = os.environ.get("CONTEXT_PATH")
if context_path:
    header += f"- 预聚合上下文路径：{context_path}\n\n"
print(header + base)
PY
}

run_agy_automation() {
  local agy_bin="$1"
  local root="$2"
  local prompt="$3"
  local log_file="$4"
  local scope="${5:-local}"
  local model="${AGY_MODEL:-$(default_agy_model "$root")}"
  local settings
  if [[ "$scope" == "network" ]]; then
    settings='{"permissions":{"allow":["read_file(*)","write_file(*)","edit_file(*)","run_command(*)","search_web(*)"]}}'
  else
    settings='{"permissions":{"allow":["read_file(*)","write_file(*)","edit_file(*)"]}}'
  fi

  set +e
  (
    cd "$root"
    AGY_CLI_DISABLE_AUTO_UPDATE=true "$agy_bin" \
      --output-format json \
      --disable-slash-commands \
      --no-server \
      --sandbox \
      --model "$model" \
      --settings "$settings" \
      --print-timeout 900s \
      --print="$prompt"
  ) >>"$log_file" 2>&1
  local code=$?
  set -e
  echo "$code"
}

run_codex_automation() {
  local codex_bin="$1"
  local root="$2"
  local prompt="$3"
  local log_file="$4"

  set +e
  printf '%s' "$prompt" | "$codex_bin" -C "$root" exec \
    --sandbox workspace-write \
    --full-auto \
    --ephemeral \
    - >>"$log_file" 2>&1
  local code=$?
  set -e
  echo "$code"
}

run_selected_automation() {
  local root="$1"
  local prompt="$2"
  local log_file="$3"
  local scope="${4:-local}"
  local engine="${AUTOMATION_ENGINE:-antigravity}"

  if [[ "$engine" == "codex" ]]; then
    local codex_bin
    codex_bin="$(resolve_codex_bin || true)"
    if [[ -z "$codex_bin" ]]; then
      log_automation "$log_file" "WARN: codex CLI not found — configure CODEX_BIN or use default AUTOMATION_ENGINE=antigravity" >&2
      echo "127"
      return
    fi
    log_automation "$log_file" "Launching: ${codex_bin} exec (workspace-write, cwd=${root})" >&2
    run_codex_automation "$codex_bin" "$root" "$prompt" "$log_file"
    return
  fi

  local agy_bin
  agy_bin="$(resolve_agy_bin || true)"
  if [[ -z "$agy_bin" ]]; then
    log_automation "$log_file" "WARN: agy CLI not found — install via 'brew install --cask antigravity-cli' or configure AGY_BIN" >&2
    echo "127"
    return
  fi
  log_automation "$log_file" "Launching: ${agy_bin} --model ${AGY_MODEL:-$(default_agy_model "$root")} (scope=${scope}, cwd=${root})" >&2
  run_agy_automation "$agy_bin" "$root" "$prompt" "$log_file" "$scope"
}

# Shared period preparation keeps weekly and monthly degradation identical.
prepare_period_context() {
  local root="$1"
  local state_dir="$2"
  local kind="$3"
  local report_date="$4"
  local log_file="$5"
  local context_file="$6"
  local workbench_dir="${WORKBENCH_DIR:-${root}/../CortexOps-web-workbench}"
  local snapshot_file="${state_dir}/feedback/${kind}-${report_date}-snapshot.json"

  mkdir -p "${state_dir}/feedback"
  if [[ -f "${workbench_dir}/scripts/export-feedback-snapshot.ts" ]] && command -v npx >/dev/null 2>&1; then
    if ! (cd "$workbench_dir" && npx --no-install tsx scripts/export-feedback-snapshot.ts \
      --kind "$kind" --date "$report_date" --out "$snapshot_file") >>"$log_file" 2>&1; then
      log_automation "$log_file" "WARN: feedback snapshot export failed, continuing with available snapshot evidence"
    fi
  else
    log_automation "$log_file" "WARN: feedback snapshot exporter unavailable, continuing without fresh export"
  fi
  python3 "${root}/scripts/prepare-period-context.py" \
    --root "$root" --kind "$kind" --date "$report_date" \
    --feedback-snapshot "$snapshot_file" --out "$context_file"
}
