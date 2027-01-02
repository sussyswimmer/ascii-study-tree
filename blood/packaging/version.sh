#!/bin/sh
# Prints the version, which app/package.blood alone says.
sed -n 's/^    version: "\([0-9][0-9.]*\)"$/\1/p' "$(dirname "$0")/../app/package.blood"
