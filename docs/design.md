# Design

Decisions behind the commands of the CLI that are not obvious from their code. What a command
does is in the READMEs of `workspaces/base` and `workspaces/runner`; the reasons are in
`docs/use-cases.md`; open work is in `docs/todo.md`.

## `leyyo dev`: the local environment of one service (2026-11-18)

Decided by the user on 2026-11-18 (leyyo/common-mono todo [50]).

- **Its own catalog, not the README.** The CLI ships `workspaces/base/src/assets/dev/catalog.json`
  instead of parsing the docker catalog (`~/projects/manage/docker/README.md`): a published CLI
  cannot depend on a file of one developer's machine, and a JSON file is checked by the tests.
  Its defaults equal the entries of the docker catalog (image tags, `my-{name}`, `yelmer` /
  `Fener77!!`, host ports, `~/xDocker/my-{name}` folders, the network `my`), so a container made
  by `leyyo dev` is the one the catalog describes and the two never fight over a name or a port.
  The catalog's intro says so, and a change of an entry there changes the copy too.
- **Overrides in two layers.** `~/.leyyo/dev.json` (the developer's: data root, passwords, ports)
  and `leyyo.dev` of the application's package.json (the project's: servers to add or remove,
  its own ports, drivers of its own). package.json rather than a `.leyyo/dev.json` of the
  project: it is already where leyyo reads a project's settings (`leyyo.cli`), and the project
  part is small. Placeholders (`{{port:5432}}`, `{{password}}`) let one override reach both the
  `docker run` and the `.env`.
- **Servers from the drivers.** The dependencies of the application name its servers through the
  `drivers` table; no scan of the code. A driver whose config falls back to another's keys
  (`@leyyo/queue-pgboss` on `SQL_POSTGRES_*`) gets those keys too, so it works without the other
  driver installed.
- **The docker rules of the catalog, never more.** Pull a missing image, run a missing container,
  start a stopped one, unpause a paused one, use a running one; never stop, remove or create
  again a container (other projects share it). A container that exists with another image or
  ports is used as it is. Ctrl-C stops only the service: the containers run detached (`-d`), out
  of the process group of the terminal.
- **The `.env`: only missing keys.** A key that is missing is appended, an empty one filled; a
  key with another value is kept and reported, never overwritten, since the developer may point
  it at another server on purpose. No marker to tell "a value `leyyo dev` wrote" from "a value the
  developer wrote": the file stays plain and a second run changes nothing.
- **Ports before anything starts.** An application port (`PORT`, `SERVER_PORT`, `appPorts`,
  else 8040) equal to any host port of the catalog, needed or not, is an error (docker catalog
  `dck.3.6`), as are two servers of the service on one host port.
- **Readiness.** The first host port, then a command in the container where the server has one
  (`pg_isready`, `redis-cli ping`, ...): Docker Desktop accepts connections on a published port
  before the server inside listens, so a port alone is not enough. A timeout is a runtime failure
  (`DevNotReadyError`), not a developer error. A one-time setup step that fails only warns: a data
  folder that outlived an earlier container is set up already.
- **The dashboard: Aspire Dashboard.** One container, OTLP over gRPC and HTTP in, a UI for
  traces, structured logs and metrics, data in memory only; no login and no OTLP key, for local
  use only. The service gets `OTEL_EXPORTER_OTLP_ENDPOINT` in its process environment, not in
  `.env`, so `--no-dashboard` leaves no trace in the file and a run without `leyyo dev` sends
  nowhere unexpected.
- **One service in v1.** Several services together are todo [22].
