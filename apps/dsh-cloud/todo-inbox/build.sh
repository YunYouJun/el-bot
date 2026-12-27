#!/bin/sh
# Package the already-built YunLeFun Todo CLI SDK from a trusted checkout. No registry resolution.
set -eu
sdk=${1:?Expected a path to YunLeFun/todo/packages/cli}
tag=${2:?Expected a local image tag}
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/sdk"
cp "$here/bridge.mjs" "$here/Dockerfile" "$tmp/"
cp "$sdk"/dist/*.js "$tmp/sdk/"
printf '%s\n' '{"type":"module","private":true}' > "$tmp/sdk/package.json"
docker buildx build --platform linux/amd64 --load --tag "$tag" "$tmp"
