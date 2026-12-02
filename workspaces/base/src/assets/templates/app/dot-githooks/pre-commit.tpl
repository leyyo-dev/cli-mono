#!/bin/sh
# The generated files (src/assets/leyyo/types.json, src/leyyo.lazy.gen.ts or one
# src/leyyo.lazy.<entry>.gen.ts per entry, src/leyyo.models.gen.ts) must fit the sources: a stale
# lazy module starts a @Lazy() class by its old declaration, stale lookup and ref types type the
# models wrong. npm run fix writes them.
exec npx --no leyyo gen --check
