#!/usr/bin/env bash
# Start the pinned local Keycloak (NO Docker) with realm "core" imported.
# Keycloak tarball lives OUTSIDE git in ~/tools (see README for version pin).
set -euo pipefail
cd "$(dirname "$0")"

# Load .env if present (git-ignored; copy from .env.example first).
if [ -f .env ]; then set -a; . ./.env; set +a; fi

KC_VERSION="${KEYCLOAK_VERSION:-26.8.2}"
KC_HOME="${KEYCLOAK_HOME:-$HOME/tools/keycloak-$KC_VERSION}"
if [ ! -x "$KC_HOME/bin/kc.sh" ]; then
  echo "Keycloak not found at $KC_HOME" >&2
  echo "Download keycloak-$KC_VERSION.tar.gz from https://github.com/keycloak/keycloak/releases/tag/$KC_VERSION and extract to ~/tools/" >&2
  exit 1
fi

# Java: Temurin 25 is installed; override with JAVA_HOME or JDK21_HOME if the
# pinned Keycloak ever needs 21 (see README gate notes).
export JAVA_HOME="${JAVA_HOME:-$(/usr/libexec/java_home 2>/dev/null || true)}"
echo "JAVA_HOME=$JAVA_HOME"
"$JAVA_HOME/bin/java" -version

# --import-realm reads $KC_HOME/import/*.json; stage our realm export there.
mkdir -p "$KC_HOME/import"
cp realm/core-realm.json "$KC_HOME/import/core-realm.json"

# Custom consent theme (Option 1, design §3.4): filesystem themes next to the
# built-ins are picked up without a build step; start-dev does not cache
# themes. Stage a fresh copy so removed files cannot linger in the KC home.
rm -rf "$KC_HOME/themes/core-consent"
mkdir -p "$KC_HOME/themes"
cp -R themes/core-consent "$KC_HOME/themes/core-consent"

export KC_BOOTSTRAP_ADMIN_USERNAME="${KEYCLOAK_ADMIN:-admin}"
export KC_BOOTSTRAP_ADMIN_PASSWORD="${KEYCLOAK_ADMIN_PASSWORD:-admin}"

exec "$KC_HOME/bin/kc.sh" start-dev \
  --http-port="${KEYCLOAK_HTTP_PORT:-8080}" \
  --hostname="http://localhost:${KEYCLOAK_HTTP_PORT:-8080}" \
  --import-realm \
  --db=postgres \
  --db-url="${KEYCLOAK_DB_URL:-jdbc:postgresql://localhost:5432/keycloak}" \
  --db-username="${KEYCLOAK_DB_USERNAME:-$USER}" \
  --db-password="${KEYCLOAK_DB_PASSWORD:-}" \
