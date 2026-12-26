# __PACKAGE__

__DESCRIPTION__

An event published to a broker and handled by a listener: `POST /orders`
(`src/orders.controller.ts`) publishes `orders.order-placed` (`src/order.producer.ts`, `@Producer`
of `@leyyo/broker`), and `src/order.listener.ts` (`@Listener`) writes a receipt for every order it
gets, which `GET /receipts` shows. The broker is NATS JetStream (`src/leyyo/attach.ts`,
`@leyyo/broker-nats`), at the servers of `BROKER_NATS_SERVERS` in `.env`: the container `ly-nats`
of a developer machine.

```bash
npm install
docker start ly-nats
npm run dev
```

Without the container yet: `docker run -d --name ly-nats -p 44222:4222 nats:2 -js`. When no server
answers, the start stops and says so (`src/broker.check.ts`).

```bash
curl -X POST http://localhost:8040/orders -H 'Content-Type: application/json' -d '{"product":"bike","quantity":2}'
curl http://localhost:8040/receipts
```

| Route           | What it does                                          |
| --------------- | ----------------------------------------------------- |
| `POST /orders`  | publishes `orders.order-placed` with the order; 201   |
| `GET /receipts` | the receipts the listener wrote for the orders it got |

| Script          | What it does                                                                         |
| --------------- | ------------------------------------------------------------------------------------ |
| `npm run dev`   | runs `src/main.ts` and restarts it on every change                                   |
| `npm test`      | runs the tests in `test/`, on a broker in memory (no server)                         |
| `npm run build` | builds into `dist/`                                                                  |
| `npm start`     | runs the built `dist/main.js`; builds it first only when it is missing               |
| `npm run check` | checks the generated files, type checks, lints, checks the format and runs the tests |
| `npm run fix`   | writes the generated files (`leyyo gen`), formats and fixes the lint                 |

The listener reads in the consumer group `<service>.receipts`: the instances of the service share
the messages, a message whose handling fails comes again, and after its retries it goes to
`orders.order-placed.dlq`. The tests attach the memory broker of `@leyyo/broker/testing` and
never apply `src/leyyo/attach.ts`; `src/main.ts` never imports a testing entry point.

## Production

Set `BROKER_NATS_SERVERS` to the servers of the deployment (`tls://host:4222;...`; off loopback
the connection needs TLS) with `BROKER_NATS_USER` and `BROKER_NATS_PASSWORD` or `BROKER_NATS_TOKEN`.
Another broker changes only `src/leyyo/attach.ts` and `src/broker.check.ts`: install its driver
(`@leyyo/broker-kafka`, `@leyyo/broker-rabbitmq`, ...) and add it instead; the producer, the
listener and the tests stay as they are.

A publish is not part of a database transaction. An event that must go out exactly when a change
is committed is written with the change and sent afterwards (the outbox, `@leyyo/outbox`). The
receipts are kept in the memory of the process here; a service keeps what it handled in its
database. Before it goes live, put the routes behind a security decorator of `@leyyo/security`
instead of `@Public()`.

Coding agents: see `AGENTS.md`.
