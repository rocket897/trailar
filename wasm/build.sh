#!/bin/sh
set -eu
cd "$(dirname "$0")"
rustc klt.rs --edition=2021 --target wasm32-unknown-unknown --crate-type cdylib \
  -C opt-level=3 -C panic=abort -C strip=symbols -C link-arg=-zstack-size=65536 \
  -o ../js/klt.wasm
chmod 644 ../js/klt.wasm
