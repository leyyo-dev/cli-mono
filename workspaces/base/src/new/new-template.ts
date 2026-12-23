// leyyo-define:literal
const ITEMS = ['crud', 'scheduler', 'serverless', 'events'] as const;
/**
 * The use case a new application of `leyyo new --template` starts with (cli-420): `crud` an entity
 * on SQLite with its routes, `scheduler` a timed job with a route that runs it, `serverless` a
 * function on AWS Lambda, `events` an event published to a broker (NATS) and its listener.
 */
export type NewTemplate = (typeof ITEMS)[number];
/** The templates of `leyyo new --template`, for checks and listings. */
export const NewTemplateItems: readonly [NewTemplate, ...NewTemplate[]] = ITEMS;
