#!/bin/sh
# Static read-only demo (sample data, no backend) for Cloudflare Pages.
# Pages settings: build command `sh scripts/build-demo.sh`, output directory `demo-site`.
set -e
rm -rf demo-site && mkdir demo-site
cp src/api/dashboard.html src/api/dashboard.css src/api/dashboard-i18n.js src/api/dashboard.js demo-site/
# Pages serves dashboard.html at /dashboard; ?demo=1 switches the dashboard to its built-in fixtures.
printf '/  /dashboard?demo=1  302\n' > demo-site/_redirects
