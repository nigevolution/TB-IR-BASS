#!/usr/bin/env bash
set -euo pipefail
set +x

RPC_URL="https://rpc.example.invalid"
ENV_FILE=""
PASS_COUNT=0
FAIL_COUNT=0
SKIP_COUNT=0
TMP_BODY=""

cleanup() {
  if [[ -n "$TMP_BODY" && -f "$TMP_BODY" ]]; then
    rm -f "$TMP_BODY"
  fi
}
trap cleanup EXIT

emit_pass() {
  PASS_COUNT=$((PASS_COUNT + 1))
  printf 'PASS %s\n' "$1"
}

emit_fail() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  printf 'FAIL %s\n' "$1"
}

emit_skip() {
  SKIP_COUNT=$((SKIP_COUNT + 1))
  printf 'SKIP %s\n' "$1"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --rpc-url)
      if [[ $# -lt 2 || -z "$2" ]]; then
        emit_fail "args: --rpc-url requer um valor"
        exit 2
      fi
      RPC_URL="$2"
      shift 2
      ;;
    --env-file)
      if [[ $# -lt 2 || -z "$2" ]]; then
        emit_fail "args: --env-file requer um caminho"
        exit 2
      fi
      ENV_FILE="$2"
      shift 2
      ;;
    -h|--help)
      printf 'SKIP usage: validate-cutover-isolated.sh [--rpc-url <url>] [--env-file <path>]\n'
      exit 0
      ;;
    *)
      emit_fail "args: argumento desconhecido"
      exit 2
      ;;
  esac
done

validate_env_file_silently() {
  local file="$1"
  local raw_line line key
  if [[ ! -f "$file" || ! -r "$file" ]]; then
    emit_fail "env-file: ausente ou sem permissao de leitura"
    return
  fi
  while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
    line="${raw_line%$'\r'}"
    [[ -z "${line//[[:space:]]/}" ]] && continue
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    line="${line#"${line%%[![:space:]]*}"}"
    if [[ "$line" == export[[:space:]]* ]]; then
      line="${line#export}"
      line="${line#"${line%%[![:space:]]*}"}"
    fi
    if [[ "$line" != *=* ]]; then
      emit_fail "env-file: formato invalido detectado"
      return
    fi
    key="${line%%=*}"
    key="${key%"${key##*[![:space:]]}"}"
    if [[ ! "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
      emit_fail "env-file: identificador de variavel invalido"
      return
    fi
  done < "$file"
  emit_pass "env-file: legivel e estruturalmente valido (valores omitidos)"
}

if [[ -n "$ENV_FILE" ]]; then
  validate_env_file_silently "$ENV_FILE"
fi

RPC_BASE="${RPC_URL%/}"
if [[ ! "$RPC_BASE" =~ ^https?://[^[:space:]]+$ ]]; then
  emit_fail "rpc-url: formato invalido"
  exit 2
fi

if command -v curl >/dev/null 2>&1; then
  TMP_BODY="$(mktemp)"

  health_code="$(curl -sS --connect-timeout 5 --max-time 10 -o "$TMP_BODY" -w '%{http_code}' "${RPC_BASE}/healthz" 2>/dev/null || true)"
  health_code="${health_code:-000}"
  if [[ "$health_code" == "200" ]] && grep -q 'oracle-local' "$TMP_BODY" && grep -Eq '"ok"[[:space:]]*:[[:space:]]*true' "$TMP_BODY"; then
    emit_pass "healthz: status=200 com ok=true e oracle-local"
  else
    emit_fail "healthz: esperado status=200 com ok=true e oracle-local (obtido status=${health_code})"
  fi

  unauth_code="$(curl -sS --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' --data '{}' "${RPC_BASE}/rpc/v1" 2>/dev/null || true)"
  unauth_code="${unauth_code:-000}"
  if [[ "$unauth_code" == "401" ]]; then
    emit_pass "rpc-unauth: POST /rpc/v1 retornou status=401"
  else
    emit_fail "rpc-unauth: esperado status=401 (obtido status=${unauth_code})"
  fi

  root_code="$(curl -sS --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}' "${RPC_BASE}/" 2>/dev/null || true)"
  root_code="${root_code:-000}"
  if [[ "$root_code" == "404" ]]; then
    emit_pass "root-404: GET / retornou status=404"
  else
    emit_fail "root-404: esperado status=404 (obtido status=${root_code})"
  fi
else
  emit_skip "healthz: curl indisponivel"
  emit_skip "rpc-unauth: curl indisponivel"
  emit_skip "root-404: curl indisponivel"
fi

if command -v ss >/dev/null 2>&1; then
  exposed_ports=""
  ss_output="$(ss -tln 2>/dev/null || true)"
  for port in 5432 8787; do
    if printf '%s\n' "$ss_output" | awk '{print $4}' | grep -Eq "^(0\.0\.0\.0(%[^:[:space:]]+)?|\[::(%[^]:[:space:]]+)?\]|::(%[^:[:space:]]+)?|\*|\[::ffff:0\.0\.0\.0(%[^]:[:space:]]+)?\]):${port}$"; then
      exposed_ports="${exposed_ports}${exposed_ports:+,}${port}"
    fi
  done
  if [[ -n "$exposed_ports" ]]; then
    emit_fail "network-bind: portas expostas em wildcard (${exposed_ports})"
  else
    emit_pass "network-bind: portas 5432 e 8787 nao expostas em 0.0.0.0/::"
  fi
else
  emit_skip "network-bind: ss indisponivel"
fi

if command -v free >/dev/null 2>&1; then
  ram_line="$(free -m 2>/dev/null | awk '/^Mem:/ {print $2, $3, $7}' || true)"
  if [[ -n "$ram_line" ]]; then
    read -r ram_total ram_used ram_avail <<< "$ram_line"
    ram_summary="total=${ram_total}Mi used=${ram_used}Mi avail=${ram_avail}Mi"
    if [[ "$ram_avail" =~ ^[0-9]+$ ]]; then
      if (( ram_avail < 150 )); then
        emit_fail "ram-free: ${ram_summary} (minimo 150Mi)"
      else
        emit_pass "ram-free: ${ram_summary}"
      fi
    else
      emit_skip "ram-free: valor disponivel indisponivel"
    fi
  else
    emit_skip "ram-free: saida indisponivel"
  fi
else
  emit_skip "ram-free: free indisponivel"
fi

if command -v df >/dev/null 2>&1; then
  disk_summary="$(df -h / 2>/dev/null | awk 'NR==2 {print "size=" $2 " avail=" $4 " use=" $5}' || true)"
  disk_avail_kb="$(df -Pk / 2>/dev/null | awk 'NR==2 {print $4}' || true)"
  if [[ -n "$disk_summary" && "$disk_avail_kb" =~ ^[0-9]+$ ]]; then
    if (( disk_avail_kb < 5242880 )); then
      emit_fail "disk-root: ${disk_summary} (minimo 5Gi)"
    else
      emit_pass "disk-root: ${disk_summary}"
    fi
  elif [[ -n "$disk_summary" ]]; then
    emit_skip "disk-root: ${disk_summary} (comparacao numerica indisponivel)"
  else
    emit_skip "disk-root: saida indisponivel"
  fi
else
  emit_skip "disk-root: df indisponivel"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHECK_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

SHELL_SCRIPTS_TO_CHECK=(
  "tb-pg-archive-wal.sh"
  "validate-cutover-isolated.sh"
)

if command -v bash >/dev/null 2>&1; then
  for script_name in "${SHELL_SCRIPTS_TO_CHECK[@]}"; do
    script_path="${SCRIPT_DIR}/${script_name}"
    if [[ -f "$script_path" ]]; then
      if bash -n "$script_path" >/dev/null 2>&1; then
        emit_pass "bash-check:${script_name}: sintaxe ok"
      else
        emit_fail "bash-check:${script_name}: erro de sintaxe"
      fi
    else
      emit_skip "bash-check:${script_name}: arquivo ausente"
    fi
  done
else
  for script_name in "${SHELL_SCRIPTS_TO_CHECK[@]}"; do
    emit_skip "bash-check:${script_name}: bash indisponivel"
  done
fi

TOOLS_TO_CHECK=(
  "oracle-rpc-daemon.mjs"
  "oci-automatic-backup.mjs"
  "oci-wal-archive.mjs"
  "failover-ctl.mjs"
)

if command -v node >/dev/null 2>&1; then
  for tool_name in "${TOOLS_TO_CHECK[@]}"; do
    tool_path="${CHECK_ROOT}/tools/${tool_name}"
    if [[ -f "$tool_path" ]]; then
      if node --check "$tool_path" >/dev/null 2>&1; then
        emit_pass "node-check:${tool_name}: sintaxe ok"
      else
        emit_fail "node-check:${tool_name}: erro de sintaxe"
      fi
    else
      emit_skip "node-check:${tool_name}: arquivo ausente"
    fi
  done
else
  for tool_name in "${TOOLS_TO_CHECK[@]}"; do
    emit_skip "node-check:${tool_name}: node indisponivel"
  done
fi

if [[ "$FAIL_COUNT" -gt 0 ]]; then
  exit 1
fi
exit 0
