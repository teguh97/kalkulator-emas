#!/usr/bin/env bash
# Deploy kalkulator emas ke Cloudflare Workers + custom domain.
# Butuh: node, curl, python3, dan salah satu:
#   - CLOUDFLARE_API_TOKEN (izin: Workers Scripts Edit, Workers Routes Edit, DNS Edit, Zone Read), atau
#   - CLOUDFLARE_API_KEY (Global API Key) + CLOUDFLARE_EMAIL (email akun Cloudflare).
set -euo pipefail

WORKER_NAME="${WORKER_NAME:-kalkulator-emas}"
HOSTNAME_FQDN="${HOSTNAME_FQDN:-emas.kop.web.id}"
ZONE_NAME="${ZONE_NAME:-kop.web.id}"
COMPAT_DATE="${COMPAT_DATE:-2026-12-01}"
API="https://api.cloudflare.com/client/v4"

cd "$(dirname "$0")/.."
if [[ -n "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  AUTH=(-H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}")
elif [[ -n "${CLOUDFLARE_API_KEY:-}" && -n "${CLOUDFLARE_EMAIL:-}" ]]; then
  AUTH=(-H "X-Auth-Key: ${CLOUDFLARE_API_KEY}" -H "X-Auth-Email: ${CLOUDFLARE_EMAIL}")
else
  echo "Set CLOUDFLARE_API_TOKEN, atau CLOUDFLARE_API_KEY + CLOUDFLARE_EMAIL." >&2; exit 1
fi

json() { python3 -c "import json,sys; d=json.load(sys.stdin); $1"; }
check() { python3 -c "import json,sys; d=json.load(sys.stdin); sys.exit(0) if d.get('success') else (print('GAGAL:', json.dumps(d.get('errors')), file=sys.stderr), sys.exit(1))"; }

echo "1) Mencari zona ${ZONE_NAME}…"
ZONE_JSON=$(curl -sS "${AUTH[@]}" "${API}/zones?name=${ZONE_NAME}")
echo "$ZONE_JSON" | check
ZONE_ID=$(echo "$ZONE_JSON" | json "print(d['result'][0]['id'])")
ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-$(echo "$ZONE_JSON" | json "print(d['result'][0]['account']['id'])")}"
echo "   zone_id=${ZONE_ID} account_id=${ACCOUNT_ID}"

echo "2) Membangun Worker dari index.html…"
node scripts/build-worker.mjs

echo "3) Mengunggah Worker ${WORKER_NAME}…"
curl -sS -X PUT "${AUTH[@]}" "${API}/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}" \
  -F "metadata={\"main_module\":\"worker.mjs\",\"compatibility_date\":\"${COMPAT_DATE}\"};type=application/json" \
  -F "worker.mjs=@dist/worker.mjs;filename=worker.mjs;type=application/javascript+module" | check
echo "   Worker terunggah."

echo "4) Menghubungkan custom domain ${HOSTNAME_FQDN} (DNS & SSL dibuat otomatis)…"
curl -sS -X PUT "${AUTH[@]}" -H "Content-Type: application/json" \
  "${API}/accounts/${ACCOUNT_ID}/workers/domains" \
  --data "{\"hostname\":\"${HOSTNAME_FQDN}\",\"service\":\"${WORKER_NAME}\",\"zone_id\":\"${ZONE_ID}\",\"environment\":\"production\"}" | check
echo "   Selesai: https://${HOSTNAME_FQDN}"
