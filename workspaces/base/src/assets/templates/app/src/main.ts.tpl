// Starts the application: `npm run dev` while you work, `npm start` for the built one.
import { lifecycle } from '@leyyo/core';
// The records of the @Lazy() classes, written by `leyyo gen`: imported first, never their files.
// With several entries in package.json each one imports its own ./leyyo.lazy.<entry>.gen.ts.
import './leyyo.lazy.gen.ts';
// WebHost: /favicon.ico, /robots.txt, /llms.txt, security.txt and the API catalog at the root of
// the host; a file in src/assets/web/ wins over its default.
import '@leyyo/app-web';
import './app-setup.service.ts';
import './hello.controller.ts';

await lifecycle.start();
