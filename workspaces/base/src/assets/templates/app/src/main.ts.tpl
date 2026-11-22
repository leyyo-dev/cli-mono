// Starts the application: `npm run dev` while you work, `npm start` for the built one.
import { lifecycle } from '@leyyo/core';
import { NodeHttpProvider } from '@leyyo/server-node';
import './hello.controller.ts';

NodeHttpProvider.create()
  .http({ port: Number(process.env['PORT'] ?? 3000) })
  .attach();

await lifecycle.start();
