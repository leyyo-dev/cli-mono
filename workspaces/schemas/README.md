<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
         888 d8b
         888 Y8P
         888
 .d8888b 888 888
d88P"    888 888
888      888 888
Y88b.    888 888
 "Y8888P 888 888

                  888
                  888
                  888
.d8888b   .d8888b 88888b.   .d88b.  88888b.d88b.   8888b.  .d8888b
88K      d88P"    888 "88b d8P  Y8b 888 "888 "88b     "88b 88K
"Y8888b. 888      888  888 88888888 888  888  888 .d888888 "Y8888b.
     X88 Y88b.    888  888 Y8b.     888  888  888 888  888      X88
 88888P'  "Y8888P 888  888  "Y8888  888  888  888 "Y888888  88888P'
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 stable
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

Runtime: Node.js only (a command-line tool).

# @leyyo/cli-schemas

JSON schemas (draft 2020-12) of the Leyyo files, for completion and checks in VS Code and
IntelliJ:

| Schema                 | Files                           | What it says                                                                                                                        |
| ---------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `texts.schema.json`    | `**/src/assets/i18n/*.json`     | one root key per FQN (`txt.1.2`), texts below it, `key#variation` (`txt.1.4`), a group level for entities (`meta`, `property`, ...) |
| `settings.schema.json` | `**/src/assets/settings/*.json` | the values of `@Settings` classes by FQN, an object each                                                                            |
| `cluster.schema.json`  | `**/cluster.yaml`               | `name`, `root`, `folders`, `prefixes`, `registry.default`, `registry.available` (`ClusterFileDto` of `@leyyo/cli`); no other keys   |

They ship as files in `dist/assets/schemas/`, listed with their globs in `catalog.json` there.

## Setup

```bash
npm install --save-dev @leyyo/cli-schemas
leyyo editor
```

`leyyo editor` maps them in `.vscode/settings.json` (`json.schemas`, and `yaml.schemas` of the Red
Hat YAML extension) and in `.idea/jsonSchemas.xml`, from the installed package; the CLI reads
`catalog.json` and never loads this package's code (cli-t151). When the project's packages have `@Settings`
classes it writes `node_modules/.cache/leyyo/settings.schema.json`, the generic settings schema
with their FQNs and fields (typed by their defaults), and maps that one instead; run it again after
adding a settings class.

## API

`schemaCatalog.entries()` lists the schemas (`name`, `file`, `format`, `fileMatch`),
`schemaCatalog.read(entry)` parses one, `schemaCatalog.dir` is their folder.
