import type { Manifest, ManifestEntry, ManifestField } from './manifest.ts';

type Json = Record<string, unknown>;

/** Options of `openApiOf`. */
export interface OpenApiOptions {
  readonly title: string;
  readonly version: string;
}

const SCALARS: Readonly<Record<string, Json>> = {
  text: { type: 'string' },
  string: { type: 'string' },
  integer: { type: 'integer' },
  number: { type: 'number' },
  boolean: { type: 'boolean' },
  unknown: {},
};

/** The JSON Schema of a type expression: `text`, `integer | undefined`, `X[]`, `List<text>`, a DTO. */
function schemaOf(type: string | undefined, dtos: ReadonlySet<string>): Json {
  const plain = (type ?? 'unknown').replace(/\s*\|\s*undefined$/, '').trim();
  const list = /^(.+)\[\]$/.exec(plain)?.[1] ?? /^List<(.+)>$/.exec(plain)?.[1];
  if (list !== undefined) {
    return { type: 'array', items: schemaOf(list, dtos) };
  }
  const record = /^Record<\s*\w+\s*,\s*(.+)>$/.exec(plain)?.[1];
  if (record !== undefined) {
    return { type: 'object', additionalProperties: schemaOf(record, dtos) };
  }
  const scalar = SCALARS[plain];
  if (scalar !== undefined) {
    return scalar;
  }
  return dtos.has(plain) ? { $ref: `#/components/schemas/${plain}` } : {};
}

/** The schema of a DTO: its body fields, required unless optional or with a default. */
function objectOf(fields: readonly ManifestField[], dtos: ReadonlySet<string>): Json {
  const properties = Object.fromEntries(fields.map((f) => [f.name, schemaOf(f.type, dtos)]));
  const required = fields
    .filter((f) => !f.isOptional && f.initial === undefined)
    .map((f) => f.name);
  return { type: 'object', properties, ...(required.length === 0 ? {} : { required }) };
}

/** The status of an error class: its own, or the one of the class it extends, found by name. */
function statusOf(name: string, entries: readonly ManifestEntry[], depth = 0): number | undefined {
  const error = entries.find((e) => e.kind === 'error' && e.name === name);
  if (error === undefined || depth > 10) {
    return undefined;
  }
  return (
    error.status ??
    (error.parent === undefined ? undefined : statusOf(error.parent, entries, depth + 1))
  );
}

/** The answers of the errors a route throws, by status (500 when the status is not known). */
function errorResponses(
  throws: readonly string[],
  entries: readonly ManifestEntry[],
): Record<string, Json> {
  const byStatus = new Map<string, string[]>();
  for (const name of throws) {
    const status = String(statusOf(name, entries) ?? 500);
    byStatus.set(status, [...(byStatus.get(status) ?? []), name]);
  }
  return Object.fromEntries(
    [...byStatus].map(([status, names]) => [
      status,
      {
        description: names.join(', '),
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
    ]),
  );
}

/** `/orders/:orderId` → `/orders/{orderId}`. */
function pathOf(path: string): string {
  return path.replace(/:(\w+)/g, '{$1}');
}

/** The schema of a route's output: a DTO, `HttpList.type(X)` (a page of X), nothing. */
function outputOf(output: string | undefined, dtos: ReadonlySet<string>): Json | undefined {
  if (output === undefined) {
    return undefined;
  }
  const item = /^HttpList\.type\((\w+)\)$/.exec(output)?.[1];
  if (item !== undefined) {
    return {
      type: 'object',
      properties: {
        items: { type: 'array', items: schemaOf(item, dtos) },
        pagination: {
          type: 'object',
          properties: {
            limit: { type: 'integer' },
            offset: { type: 'integer' },
            total: { type: 'integer' },
            more: { type: 'boolean' },
          },
        },
      },
      required: ['items', 'pagination'],
    };
  }
  return schemaOf(output, dtos);
}

/**
 * An OpenAPI 3.1 document of the HTTP contracts of the manifests, read without running them:
 * the routes of every contract, their parameters (the `@Path`, `@Query`, `@Header` and `@Cookie`
 * fields of the input DTO), their body (its other fields), their answer (the output DTO, or a
 * page of it) and their errors (`@Throws`, answered as the error body). Types a DTO of the
 * manifests does not define are left open (`{}`).
 */
export function openApiOf(manifests: readonly Manifest[], options: OpenApiOptions): Json {
  const entries = manifests.flatMap((m) => m.entries);
  const dtoEntries = new Map<string, ManifestEntry>(
    entries
      .filter(
        (e) =>
          e.fields !== undefined &&
          (e.kind === 'dto' || e.kind === 'entity' || e.kind === 'contract'),
      )
      .map((e) => [e.name, e]),
  );
  const dtos = new Set(dtoEntries.keys());
  const paths: Record<string, Json> = {};
  const used = new Set<string>();
  for (const contract of entries.filter((e) => e.kind === 'contract')) {
    for (const route of contract.routes ?? []) {
      const input = route.input === undefined ? undefined : dtoEntries.get(route.input);
      const fields = input?.fields ?? [];
      const parameters = fields
        .filter((f) => ['path', 'query', 'header', 'cookie'].includes(f.source ?? ''))
        .map((f) => ({
          name: f.sourceName ?? f.name,
          in: f.source,
          required: f.source === 'path' || (!f.isOptional && f.initial === undefined),
          schema: schemaOf(f.type, dtos),
        }));
      const isBody = !['GET', 'DELETE'].includes(route.verb);
      const bodyFields = fields.filter((f) => f.source === undefined || f.source === 'body');
      const output = outputOf(route.output, dtos);
      for (const name of [...dtos].filter((d) => JSON.stringify(output ?? {}).includes(`/${d}"`))) {
        used.add(name);
      }
      const status = route.verb === 'POST' ? '201' : output === undefined ? '204' : '200';
      const operation: Json = {
        operationId: `${contract.name}.${route.member}`,
        tags: [contract.name],
        ...(parameters.length === 0 ? {} : { parameters }),
        ...(isBody && bodyFields.length > 0
          ? {
              requestBody: {
                required: true,
                content: { 'application/json': { schema: objectOf(bodyFields, dtos) } },
              },
            }
          : {}),
        responses: {
          [status]: {
            description: 'Success',
            ...(output === undefined
              ? {}
              : { content: { 'application/json': { schema: output } } }),
          },
          ...errorResponses(route.throws, entries),
        },
      };
      const at = pathOf(route.path);
      paths[at] = { ...paths[at], [route.verb.toLowerCase()]: operation };
    }
  }
  // Fields of the used DTOs pull in the DTOs they name.
  for (let added = true; added;) {
    added = false;
    for (const name of [...used]) {
      for (const field of dtoEntries.get(name)?.fields ?? []) {
        for (const d of dtos) {
          if (!used.has(d) && new RegExp(`\\b${d}\\b`).test(field.type ?? '')) {
            used.add(d);
            added = true;
          }
        }
      }
    }
  }
  const schemas: Record<string, Json> = Object.fromEntries(
    [...used].sort().map((name) => [name, objectOf(dtoEntries.get(name)?.fields ?? [], dtos)]),
  );
  schemas['Error'] = {
    type: 'object',
    properties: {
      name: { type: 'string' },
      message: { type: 'string' },
      params: { type: 'object' },
    },
    required: ['name', 'message'],
  };
  return {
    openapi: '3.1.0',
    info: { title: options.title, version: options.version },
    paths,
    components: { schemas },
  };
}
