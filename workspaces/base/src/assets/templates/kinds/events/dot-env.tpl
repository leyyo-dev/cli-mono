# The settings of this machine; never committed (.gitignore). `npm run dev` and `npm start` read it.
# A developer machine: text log lines instead of JSON, and the problems only a developer can fix
# written to .TODO.md.
IS_LOCAL=true
# The NATS server of the broker (JetStream on): the container ly-nats of this machine, port 44222.
# Start it before `npm run dev`: docker start ly-nats
# (without the container: docker run -d --name ly-nats -p 44222:4222 nats:2 -js)
BROKER_NATS_SERVERS=127.0.0.1:44222
