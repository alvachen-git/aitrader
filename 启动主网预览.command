#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
if ! pnpm_config_verify_deps_before_run=false ./pnpmw exec node scripts/local-mainnet.mjs start --open; then
  printf '\n启动失败，请保留上方错误信息。按回车关闭。\n'
  read -r
  exit 1
fi
