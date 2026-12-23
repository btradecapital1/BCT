#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_root="$(git -C "$project_root" rev-parse --show-toplevel)"
archive_base="${1:-}"

if [[ -z "$archive_base" ]]; then
	printf 'Usage: %s <output-path-without-extension>\n' "$0" >&2
	printf 'Creates <output>.image.tar.gz and <output>.source.bundle.\n' >&2
	exit 2
fi

image_archive="${archive_base}.image.tar.gz"
source_bundle="${archive_base}.source.bundle"
for output in "$image_archive" "$source_bundle"; do
	if [[ -e "$output" ]]; then
		printf 'Refusing to overwrite existing transfer file: %s\n' "$output" >&2
		exit 1
	fi
done

output_directory="$(dirname "$image_archive")"
mkdir -p "$output_directory"
image_temporary="$(mktemp "${image_archive}.tmp.XXXXXX")"
bundle_temporary="$(mktemp "${source_bundle}.tmp.XXXXXX")"
cleanup(){
	rm -f "$image_temporary" "$bundle_temporary"
}
trap cleanup EXIT

node_version="$(tr -d '[:space:]' < "$project_root/.node-version")"
playwright_version="$(node -e "const p=require(process.argv[1] + '/package.json'); const v=p.devDependencies['@playwright/test'].match(/[0-9]+\\.[0-9]+\\.[0-9]+/); if(!v) process.exit(1); process.stdout.write(v[0])" "$project_root")"
image_tag="aurevia-dev:node${node_version}-playwright${playwright_version}"
revision="$(git -C "$repo_root" rev-parse HEAD)"
image_revision="$(docker image inspect "$image_tag" --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' 2>/dev/null || true)"

if [[ "$image_revision" != "$revision" ]]; then
	bash "$project_root/scripts/build-dev-environment.sh"
fi

docker save "$image_tag" | gzip -1 > "$image_temporary"
git -C "$repo_root" bundle create "$bundle_temporary" --branches --tags
git -C "$repo_root" bundle verify "$bundle_temporary"

mv "$image_temporary" "$image_archive"
mv "$bundle_temporary" "$source_bundle"
trap - EXIT

printf 'Development image: %s\n' "$image_archive"
printf 'Git source bundle: %s\n' "$source_bundle"
printf 'Image tag: %s\n' "$image_tag"
printf 'Source revision: %s\n' "$revision"
printf 'Secrets and local database contents are not included.\n'
