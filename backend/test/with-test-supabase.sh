#!/usr/bin/env bash
# Runs a command against a throwaway local Supabase stack built from mestermaler-db's
# migrations, on its own ports (553xx) and project id, so it never touches your dev
# stack (543xx) or the hosted project. Used by `npm run test:local-db` and CI.
#   PNB_DATABASE_DIR  path to the mestermaler-db repo (default: ../../mestermaler-db)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
DB_DIR="${PNB_DATABASE_DIR:-$HERE/../../mestermaler-db}"
[ -f "$DB_DIR/supabase/config.toml" ] || { echo "mestermaler-db not found at $DB_DIR (set PNB_DATABASE_DIR)" >&2; exit 1; }
WORK="$(mktemp -d)"
cp -R "$DB_DIR/supabase" "$WORK/supabase"
rm -rf "$WORK/supabase/.temp" "$WORK/supabase/.branches"
sed -i.bak -e 's/^project_id = .*/project_id = "pnb-generator-test"/' -e 's/= 543\([0-9][0-9]\)$/= 553\1/' "$WORK/supabase/config.toml"
cleanup() { (cd "$WORK" && supabase stop --no-backup >/dev/null 2>&1 || true); rm -rf "$WORK"; }
trap cleanup EXIT
(cd "$WORK" && supabase start -x studio,imgproxy,edge-runtime,logflare,vector,supavisor,mailpit,realtime >/dev/null)
ENV_OUT="$(cd "$WORK" && supabase status -o env 2>/dev/null)"
get() { printf '%s\n' "$ENV_OUT" | sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p" | head -1; }
export SUPABASE_URL="$(get API_URL)"
KEY="$(get SECRET_KEY)"; [ -n "$KEY" ] || KEY="$(get SERVICE_ROLE_KEY)"
export SUPABASE_SECRET_KEY="$KEY"
unset SUPABASE_SERVICE_ROLE_KEY ANTHROPIC_API_KEY
export PNB_TEST_DB=1 DOTENV_CONFIG_PATH=/dev/null
echo "Test Supabase at $SUPABASE_URL"
cd "$HERE" && "$@"
