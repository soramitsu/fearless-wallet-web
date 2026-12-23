#!/usr/bin/env bash
# Rebuild every reviewed SDK from local Git objects. Never build the source working tree.
set -euo pipefail

if [[ $# != 1 || ! -d "$1" ]]; then
  echo 'Usage: bash scripts/verify-vendored-iroha-source.sh /path/to/iroha' >&2
  exit 2
fi
source_repo="$(cd "$1" && pwd -P)"
wallet="$(cd "$(dirname "$0")/.." && pwd -P)"
node_bin="$(command -v node)"
npm_bin="$(command -v npm)"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/fearless-vendor.XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/home"
clean_env=(env -i "PATH=$PATH" "HOME=$scratch/home" "TMPDIR=$scratch" GIT_NO_LAZY_FETCH=1 GIT_OPTIONAL_LOCKS=0)
source_git() {
  "${clean_env[@]}" git --no-replace-objects -C "$source_repo" "$@"
}

cd "$wallet"
"${clean_env[@]}" "$node_bin" scripts/audit-vendored-iroha-js-sdk.mjs
echo "Replaying with Node $("${clean_env[@]}" "$node_bin" --version) and npm $("${clean_env[@]}" "$npm_bin" --version)"

replay() {
  local name="$1" commit="$2" archive="$3"
  local dir="$scratch/$name/javascript/iroha_js"
  local packed="$dir/iroha-iroha-js-0.0.3.tgz"
  mkdir "$scratch/$name"
  source_git archive --format=tar "$commit" javascript/iroha_js | tar -xf - -C "$scratch/$name"
  # Check the exact build script before running it. No package needs an install.
  source_git cat-file blob "$commit:javascript/iroha_js/scripts/build-dist.mjs" | cmp - "$dir/scripts/build-dist.mjs"
  (
    cd "$dir"
    "${clean_env[@]}" "$node_bin" scripts/build-dist.mjs
    "${clean_env[@]}" "$npm_bin" pack --offline --ignore-scripts --silent \
      --userconfig=/dev/null --globalconfig="$scratch/home/empty.npmrc"
  )
  cmp "$packed" "$wallet/vendor/iroha-js/$archive"
  printf '%s source %s tree %s\n' "$name" "$commit" "$(source_git rev-parse "$commit:javascript/iroha_js")"
  shasum -a 256 "vendor/iroha-js/$archive"
}

replay wallet 0326eeb00625586512592b3970803255a96f2e4d iroha-iroha-js-0.0.3.tgz
replay wallet-dm5 cf0ee26667fbf9a2fd8214e4104f4fee0846b923 iroha-iroha-js-0.0.3-cf0ee26667.tgz
replay test-peer 581c49d95995b57b2b0ef3245a6f11b01248ad08 iroha-iroha-js-0.0.3-581c49d959.tgz
