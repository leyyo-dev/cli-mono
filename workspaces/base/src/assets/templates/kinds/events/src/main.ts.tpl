// Starts the application: `npm run dev` while you work, `npm start` for the built one.
import { lifecycle } from '@leyyo/core';
// The records of the @Lazy() classes, written by `leyyo extract`: imported first, never their files.
import './leyyo/gen/lazy.ts';
// WebHost: /favicon.ico, /robots.txt, /llms.txt, security.txt and the API catalog at the root of
// the host; a file in src/assets/web/ wins over its default.
import '@leyyo/app-web';
import { attach } from './leyyo/attach.ts';
import './broker.check.ts';
import './order.producer.ts';
import './order.listener.ts';
import './orders.controller.ts';

attach.apply();
await lifecycle.start();
