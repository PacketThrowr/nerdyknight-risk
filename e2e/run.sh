#!/usr/bin/env bash
# End-to-end browser test: builds the image, starts Postgres 18 and the app
# on a private network, seeds an admin session and uploads a generated map,
# then drives Chromium (Playwright) through the public map and admin pages.
# Screenshots land in e2e/out/.   ./e2e/run.sh
set -euo pipefail
cd "$(dirname "$0")/.."
NET=nkr-e2e-$$; PG=nkr-e2e-pg-$$; APP=nkr-e2e-app-$$; PORT=58091
TOKEN=e2e-admin-token-0123456789abcdef
# A signing key standing in for the Discord app's: the app gets the public
# half, the test signs slash commands with the private half.
KEYDIR=$(mktemp -d)
openssl genpkey -algorithm ed25519 -out "$KEYDIR/discord.pem" 2>/dev/null
PUBKEY=$(openssl pkey -in "$KEYDIR/discord.pem" -pubout -outform DER | tail -c 32 | od -An -tx1 | tr -d ' \n')
chmod 644 "$KEYDIR/discord.pem"
cleanup() { docker rm -f "$APP" "$PG" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; rm -rf "${KEYDIR:-/nonexistent}"; }
trap cleanup EXIT
mkdir -p e2e/out

docker build -q -t nkr:e2e . >/dev/null
docker network create "$NET" >/dev/null
docker run -d --name "$PG" --network "$NET" -e POSTGRES_USER=nkr -e POSTGRES_PASSWORD=nkr -e POSTGRES_DB=nkr postgres:18.3-trixie >/dev/null
until docker exec "$PG" pg_isready -U nkr -d nkr >/dev/null 2>&1; do sleep 1; done
docker run -d --name "$APP" --network "$NET" -p "$PORT:8080" -e PUBLIC_URL="http://localhost:$PORT" \
  -e DATABASE_URL="postgres://nkr:nkr@$PG:5432/nkr" -e DISCORD_CLIENT_ID=333333333333333333 -e DISCORD_CLIENT_SECRET=x \
  -e DISCORD_GUILD_ID=111111111111111111 -e DISCORD_PUBLIC_KEY="$PUBKEY" nkr:e2e >/dev/null
until curl -sf "http://localhost:$PORT/api/health/ready" >/dev/null; do sleep 1; done

HASH=$(printf %s "$TOKEN" | sha256sum | cut -d' ' -f1)
docker exec "$PG" psql -U nkr -d nkr -q -c "insert into users (discord_id, username, display_name, is_admin) values ('1','tester','Test Admin',true), ('700000000000000002','knight','Knight Player',false); insert into sessions (id, user_id, expires_at) select '$HASH', id, now() + interval '1 day' from users where discord_id='1';"
docker exec "$APP" node --input-type=module -e "
import sharp from 'sharp';
const svg = Buffer.from('<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"2000\" height=\"1200\"><rect width=\"100%\" height=\"100%\" fill=\"#2f5d3a\"/><circle cx=\"600\" cy=\"500\" r=\"300\" fill=\"#3c7a4a\"/><rect x=\"1200\" y=\"300\" width=\"500\" height=\"600\" fill=\"#6b5b3a\"/></svg>');
await sharp(svg).png().toFile('/tmp/map.png');"
docker exec "$APP" node -e "
const fs=require('fs'); const fd=new FormData(); fd.append('name','TestLand'); fd.append('file', new Blob([fs.readFileSync('/tmp/map.png')]), 'map.png');
fetch('http://localhost:8080/api/admin/maps',{method:'POST',body:fd,headers:{cookie:'nkr_session=$TOKEN'}}).then(r=>{if(r.status!==202)process.exit(1)});"
until curl -s "http://localhost:$PORT/api/board" | grep -q '"status":"ready"'; do sleep 1; done

docker run --rm --network host -u "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm \
  -v "$PWD/e2e":/e2e -v "$PWD/e2e/out":/out -v "$KEYDIR":/keys:ro -e DISCORD_KEY=/keys/discord.pem -w /e2e mcr.microsoft.com/playwright:v1.66.1-noble \
  sh -c 'cd /tmp && npm init -y >/dev/null 2>&1 && npm i -s playwright@1.66.1 >/dev/null 2>&1 && cp /e2e/builder.mjs /e2e/game.mjs /tmp/ && node /tmp/builder.mjs && echo "--- game ---" && node /tmp/game.mjs'
