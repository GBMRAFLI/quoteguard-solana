#!/usr/bin/env bash
# Reproducible demo against the live public APIs (no API key required).
# Usage: npm run build && bash demo/demo.sh        (writes each step's output to demo/out/ as well)
set -u
cd "$(dirname "$0")/.."
mkdir -p demo/out
run() { # name, command...
  local name=$1; shift
  echo; echo "\$ $*" | tee "demo/out/$name.cmd" >/dev/null; echo "\$ $*"
  "$@" 2>&1 | tee "demo/out/$name.txt"
  sleep 4   # be polite to the keyless CoinGecko rate limit
}
run 1_allow     node dist/cli.js check --in SOL --out USDC --amount 10
run 2_block     node dist/cli.js check --in SOL --out BONK --amount 50000
run 3_policy    node dist/cli.js check --in USDC --out WIF --amount 100 --max-gap-bps 5
run 4_mcp       node demo/mcp-client.mjs SOL USDC 10
run 5_prepare   node dist/cli.js prepare --in SOL --out USDC --amount 1 --user 1nc1nerator11111111111111111111111111111111
echo; echo "\$ COINGECKO_BASE_URL=http://127.0.0.1:9 node dist/cli.js check --in SOL --out USDC --amount 1   # CoinGecko unreachable"
COINGECKO_BASE_URL=http://127.0.0.1:9 node dist/cli.js check --in SOL --out USDC --amount 1 2>&1 | tee demo/out/6_failclosed.txt
