/**
 * The npm arguments that send a command about `name` (`@leyyo/core`, `@leyyo/core@1.2.3`) to the
 * registry at `url`. npm lets the scope mapping of an `.npmrc` (`@leyyo:registry=...`) win over
 * `--registry`, so a scoped name gives its scope's registry too: a publish never goes elsewhere.
 */
export function registryArgs(name: string, url: string): string[] {
  const scope = name.startsWith('@') ? name.split('/')[0] : undefined;
  return ['--registry', url, ...(scope === undefined ? [] : [`--${scope}:registry=${url}`])];
}
