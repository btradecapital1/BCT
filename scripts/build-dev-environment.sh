#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_root="$(git -C "$project_root" rev-parse --show-toplevel)"
node_version="$(tr -d '[:space:]' < "$project_root/.node-version")"
playwright_version="$(node -e "const p=require(process.argv[1] + '/package.json'); const v=p.devDependencies['@playwright/test'].match(/[0-9]+\\.[0-9]+\\.[0-9]+/); if(!v) process.exit(1); process.stdout.write(v[0])" "$project_root")"
image_tag="aurevia-dev:node${node_version}-playwright${playwright_version}"
revision="$(git -C "$repo_root" rev-parse HEAD)"

docker build \
	--file "$project_root/Dockerfile.devcontainer" \
	--tag "$image_tag" \
	--build-arg "AUREVIA_TOOLCHAIN_REVISION=$revision" \
	"$project_root"

printf 'Development image built: %s\n' "$image_tag"
