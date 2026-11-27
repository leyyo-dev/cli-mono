// Starts the application: `npm run dev` while you work, `npm start` for the built one.
import { lifecycle } from '@leyyo/core';
import './app-setup.service.ts';
import './hello.controller.ts';

await lifecycle.start();
