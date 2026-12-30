#!/usr/bin/env bash
# Envia um evento genérico do harness para um webhook HTTP (ex.: n8n).
# Desacoplado do canal de entrega: este script não conhece WhatsApp, número ou token.
#
# Uso (chamado pelo loop.sh via RALPH_NOTIFY_CMD):
#   notify/webhook.sh <phase|success|failure> <title> [details]
#   notify/webhook.sh check   só confere se há um endereço (sai com 1 se não houver)
#
# Variáveis de ambiente (ou definidas no .env.local ou .env do diretório atual):
#   RALPH_WEBHOOK_URL     URL de destino do POST (se vazia, sai silenciosamente sem erro)
#   RALPH_WEBHOOK_KEY     chave enviada no header X-Webhook-Key (opcional)
#   RALPH_WEBHOOK_SOURCE  identificador da origem no payload (padrão: nome da pasta do projeto)
set -euo pipefail

KIND=${1:-}
TITLE=${2:-}
DETAILS=${3:-}

if [[ $KIND != check ]] && [[ -z $KIND || -z $TITLE ]]; then
  printf 'uso: %s <phase|success|failure> <title> [details]\n' "$0" >&2
  exit 1
fi

DOTENV_FILE=${PWD}/.env.local
[[ -f $DOTENV_FILE ]] || DOTENV_FILE=${PWD}/.env

env_or_dotenv() {
  local name=$1 value=${!1:-}
  if [[ -z $value && -f $DOTENV_FILE ]]; then
    value=$(grep -E "^${name}=" "$DOTENV_FILE" | tail -n 1 | cut -d= -f2- | tr -d "\"'\r" || true)
  fi
  printf '%s' "$value"
}

URL=$(env_or_dotenv RALPH_WEBHOOK_URL)
KEY=$(env_or_dotenv RALPH_WEBHOOK_KEY)
SOURCE=$(env_or_dotenv RALPH_WEBHOOK_SOURCE)
SOURCE=${SOURCE:-$(basename "$PWD")}

if [[ $KIND == check ]]; then
  [[ -n $URL ]]
  exit
fi

# Sem webhook configurado (ex.: outra máquina ou teste em repositório temporário), apenas ignora.
[[ -n $URL ]] || exit 0

case $KIND in
  phase)   EVENT_TYPE='phase.completed' ;;
  success) EVENT_TYPE='run.completed' ;;
  failure) EVENT_TYPE='run.failed' ;;
  *)       EVENT_TYPE=$KIND ;;
esac

PAYLOAD=$(jq -cn \
  --arg source "$SOURCE" \
  --arg type "$EVENT_TYPE" \
  --arg title "$TITLE" \
  --arg details "$DETAILS" \
  '{source: $source, type: $type, title: $title, details: $details}')

headers=(-H 'Content-Type: application/json')
[[ -z $KEY ]] || headers+=(-H "X-Webhook-Key: $KEY")

# Timeout curto: a chamada do loop.sh é síncrona e nunca pode travar o loop.
curl -fsS --connect-timeout 3 --max-time 5 \
  -X POST "${headers[@]}" \
  -d "$PAYLOAD" \
  "$URL" >/dev/null
