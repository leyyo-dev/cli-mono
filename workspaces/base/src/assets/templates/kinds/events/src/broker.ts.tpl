import { BROKER_NATS_CONFIG, BrokerNats } from '@leyyo/broker-nats';

// The broker `main` on NATS JetStream: the servers of BROKER_NATS_SERVERS (.env names the
// container ly-nats of this machine; src/broker.check.ts says so when no server answers). The
// tests attach the memory broker of `@leyyo/broker/testing` instead; this file is never imported
// there.
BrokerNats.create().configure(BROKER_NATS_CONFIG).attach();
