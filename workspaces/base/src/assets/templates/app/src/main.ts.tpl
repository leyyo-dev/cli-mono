// Starts the application: `npm run dev` while you work, `npm start` for the built one.
import { lifecycle } from '@leyyo/core';
// The records of the @Lazy() classes, written by `leyyo gen`: imported first, never their files.
import './leyyo.lazy.gen.ts';
import './app-setup.service.ts';
import './hello.controller.ts';

await lifecycle.start();
