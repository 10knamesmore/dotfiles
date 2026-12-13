#!/bin/sh
set -eu

# A package scope without "type": "module" keeps compiled views on Jiti's host SDK mapping.
mkdir -p dist
printf '%s\n' '{"private":true}' > dist/package.json
exec tsc "$@"
