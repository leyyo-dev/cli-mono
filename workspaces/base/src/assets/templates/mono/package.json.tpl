{
  "name": "__SCOPE__/__NAME__-mono",
  "description": "__DESCRIPTION__",
  "private": true,
  "keywords": [
    "leyyo",
    "monorepo",
    "typescript",
    "x-monorepo"
  ],
  "homepage": "https://github.com/__GITHUB__/__NAME__-mono#readme",
  "bugs": {
    "url": "https://github.com/__GITHUB__/__NAME__-mono/issues"
  },
  "repository": {
    "type": "git",
    "url": "git+https://github.com/__GITHUB__/__NAME__-mono.git"
  },
  "license": "ISC",
  "author": {
    "name": "__AUTHOR__"
  },
  "type": "module",
  "workspaces": [
    "workspaces/base"
  ],
  "engines": {
    "node": ">=24"
  },
  "scripts": {
    "build": "npm run build --workspaces",
    "test": "vitest run",
    "lint": "node --max-old-space-size=8192 node_modules/eslint/bin/eslint.js .",
    "lint:fix": "node --max-old-space-size=8192 node_modules/eslint/bin/eslint.js . --fix",
    "format": "prettier --check .",
    "format:fix": "prettier --write .",
    "test:watch": "vitest",
    "test:coverage": "vitest run --coverage",
    "test:dist": "vitest run --mode dist",
    "check": "npm run x:extract && npm run x:type && npm run lint && npm run format && npm run knip && npm run x:files && npm run x:lists && npm run test",
    "fix": "npm run format:fix && npm run lint:fix",
    "clean": "npm run clean --workspaces",
    "knip": "knip",
    "prepare": "git config core.hooksPath .githooks || exit 0",
    "x:files": "leyyo-build files --check",
    "x:lists": "leyyo-build lists workspaces/* --check",
    "x:extract": "leyyo extract --check",
    "x:type": "tsc -p tsconfig.json && npm run x:type --workspaces"
  },
  "devDependencies": {
    "@leyyo/build": "__BUILD__",
    "@leyyo/cli-runner": "__RUNNER__",
    "@leyyo/cli-eslint": "__ESLINT__",
    "@leyyo/cli-ts": "__TS__",
    "@types/node": "^26.6.5",
    "@vitest/coverage-v8": "^5.0.5",
    "esbuild": "^0.28.2",
    "eslint": "^10.13.0",
    "knip": "^6.43.0",
    "prettier": "^3.9.10",
    "rimraf": "^6.1.3",
    "tsx": "^4.23.15",
    "typescript": "~6.0.3",
    "vite": "^8.3.5",
    "vitest": "^5.0.5"
  }
}
