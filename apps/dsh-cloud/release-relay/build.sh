#!/bin/sh
# Build the dependency-free release webhook relay image from this directory.
set -eu
tag=${1:?Expected a local image tag}
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cp "$here/relay.mjs" "$here/Dockerfile" "$tmp/"
docker buildx build --platform linux/amd64 --load --tag "$tag" "$tmp"
