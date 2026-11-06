<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██                 ░██░██       ░██
░██                    ░██       ░██
░████████ ░██    ░██░██░██ ░████████
░██    ░██░██    ░██░██░██░██    ░██
░██    ░██░██    ░██░██░██░██    ░██
░███   ░██░██   ░███░██░██░██   ░███
░██░█████  ░█████░██░██░██ ░█████░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/build

The static manifest of a Leyyo package (ts-morph): its classes, definitions, errors, literals, config and routes, for listings and build-time checks

`readManifest(dir)` reads the sources of a package (`src`, with ts-morph, without running them)
and answers what it defines:

- classes with a role: errors (their parent, message and params), DTOs, config sections (their
  keys `<PREFIX>_<FIELD>`, types, defaults and secrets), settings, contracts (their routes),
  controllers, remotes, services (their hooks), hosts, overriders, providers (their area);
- definitions: literals and enums (their values, followed into other files), types, validators,
  pipes, decorators (targets, repeat), middleware (enricher, check, interceptor; contexts), class
  rules, units, context fields, views, groups and provider areas;
- the FQN of each, from a string, `FQN.of('X')` or `@Fqn(FQN)` and the prefix of `src/fqn.ts`.

`listOf(word, manifests)` and `renderListing(listing, 'table' | 'json' | 'md')` make the listings
of `leyyo list <word>` (`errors`, `literals`, `enums`, `config`, `routes`, `services`, ... `all`);
`manifestProblems(dir, manifest)` finds missing English texts (`txt.1.5`), files not named after
the stereotype of their class (`g:fil.1.1`) and config sections outside `src/config` (`env.3.1`);
`leyyo doctor` reports them.

`leyyo-build manifest [dir]` (the bin of this package) writes `dist/leyyo.manifest.json` at the
end of every package's `build` (`cli.3.5`), so the manifest ships with the package.
`dependencyManifests(dir)` reads the manifests of the dependencies (a package of the same monorepo
from its sources), and `crossProblems(manifest, deps)` finds an FQN defined twice, here or by a
dependency; `leyyo doctor` reports them, `leyyo list --deps` lists the dependencies too.

Not yet: the checks of decorator targets, repeats and conflicts (the core defines its decorators
through `builtin(...)`, which the extractor does not read yet) and `leyyo openapi`.
