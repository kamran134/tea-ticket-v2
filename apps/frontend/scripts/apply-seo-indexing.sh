#!/bin/sh
# Applies the SEO indexing mode to a built frontend. Runs once in the image build, so the
# staging and production images differ only by this one value.
#
# Usage: apply-seo-indexing.sh <true|false> <dist directory> <nginx snippet file>
set -eu

mode="$1"
dist="$2"
snippet="$3"

case "$mode" in
  true)
    # Production: nothing changes. The snippet is empty, so nginx behaves as before.
    : > "$snippet"
    ;;
  false)
    # Staging: nothing may be indexed. robots.txt still allows crawling, otherwise search
    # engines could never read the noindex tags.
    printf 'User-agent: *\nAllow: /\n' > "$dist/robots.txt"

    # Static fallback for the case when the backend (which renders the page head) is down.
    grep -q '<meta charset="UTF-8" />' "$dist/index.html" || {
      echo "apply-seo-indexing: charset tag not found in $dist/index.html" >&2
      exit 1
    }
    sed -i 's|<meta charset="UTF-8" />|&\n    <meta name="robots" content="noindex, nofollow" />|' "$dist/index.html"

    # Header for the HTML locations served by nginx itself (see nginx.conf).
    printf 'add_header X-Robots-Tag "noindex, nofollow" always;\n' > "$snippet"
    ;;
  *)
    echo "apply-seo-indexing: SEO_INDEXING_ENABLED must be true or false, got '$mode'" >&2
    exit 1
    ;;
esac
