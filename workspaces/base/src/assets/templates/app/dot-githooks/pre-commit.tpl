#!/bin/sh
# The generated files (src/assets/leyyo/types.json, src/leyyo.lazy.gen.ts) must fit the sources:
# a stale lazy module starts a @Lazy() class by its old declaration. npm run fix writes them.
exec npx --no leyyo gen --check
