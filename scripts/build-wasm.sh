#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

cargo build --target wasm32-unknown-unknown --release
mkdir -p web/public
cp target/wasm32-unknown-unknown/release/dsp_core.wasm web/public/dsp_core.wasm
echo "Copied dsp_core.wasm -> web/public/dsp_core.wasm ($(du -h web/public/dsp_core.wasm | cut -f1))"
