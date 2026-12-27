#!/usr/bin/env bash
set -euo pipefail
set +x
umask 077

readonly ENV_FILE="/etc/tb-wal-archive.env"

if [[ $# -ne 2 ]]; then
  printf 'Uso: tb-pg-archive-wal.sh <wal_path> <wal_name>\n' >&2
  exit 2
fi

WAL_PATH="$1"
WAL_NAME="$2"

if [[ -z "$WAL_PATH" || ! -f "$WAL_PATH" ]]; then
  printf 'Erro: arquivo WAL ausente ou invalido\n' >&2
  exit 2
fi

if [[ -z "$WAL_NAME" || "$WAL_NAME" == "." || "$WAL_NAME" == ".." || ! "$WAL_NAME" =~ ^[A-Za-z0-9._-]+$ ]]; then
  printf 'Erro: nome de WAL invalido\n' >&2
  exit 2
fi

if [[ ! -f "$ENV_FILE" || ! -r "$ENV_FILE" ]]; then
  printf 'Erro: arquivo de ambiente do backup indisponivel\n' >&2
  exit 1
fi

load_env_file() {
  local file="$1"
  local raw_line line key val first_char last_char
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
      printf 'Erro: linha invalida no arquivo de ambiente\n' >&2
      return 1
    fi
    key="${line%%=*}"
    val="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    if [[ ! "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
      printf 'Erro: nome de variavel invalido no arquivo de ambiente\n' >&2
      return 1
    fi
    if [[ ${#val} -ge 2 ]]; then
      first_char="${val:0:1}"
      last_char="${val: -1}"
      if [[ ( "$first_char" == '"' && "$last_char" == '"' ) || ( "$first_char" == "'" && "$last_char" == "'" ) ]]; then
        val="${val:1:${#val}-2}"
      fi
    fi
    case "$key" in
      TB_OCI_RECOVERY_URL|TB_WAL_KEY_B64|TB_WAL_KEY_ID|TB_BACKUP_KEY_B64|TB_BACKUP_KEY_ID|TB_BACKUP_MAX_STORAGE_BYTES|TB_BACKUP_MAX_MONTHLY_REQUESTS|TB_WAL_QUOTA_STATE_FILE)
        export "${key}=${val}"
        ;;
      *)
        printf 'Erro: variavel nao permitida no arquivo de ambiente\n' >&2
        return 1
        ;;
    esac
  done < "$file"
}

load_env_file "$ENV_FILE"

exec /usr/bin/node /opt/tb-bass/tools/oci-wal-archive.mjs --mode archive --wal "$WAL_NAME" --file "$WAL_PATH"
