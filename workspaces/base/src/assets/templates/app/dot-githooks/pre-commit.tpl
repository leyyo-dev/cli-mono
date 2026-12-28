#!/bin/sh
# The generated files (src/assets/leyyo/types.json and the modules in src/leyyo/gen/: lazy.ts or
# one lazy.<entry>.ts per entry, isolated.ts, models.ts) must fit the sources: a stale lazy module starts
# a @Lazy() class by its old declaration, stale lookup and ref types type the models wrong. npm run
# fix writes them.
exec npx --no leyyo extract --check
