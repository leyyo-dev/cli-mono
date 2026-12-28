{
  "name": "__PACKAGE__",
  "version": "0.1.0",
  "description": "__DESCRIPTION__",
  "private": true,
  "keywords": [
    "typescript",
    "x-bare-app"
  ],
  "homepage": "https://github.com/__GITHUB__/__NAME__#readme",
  "bugs": {
    "url": "https://github.com/__GITHUB__/__NAME__/issues"
  },
  "repository": {
    "type": "git",
    "url": "git+https://github.com/__GITHUB__/__NAME__.git"
  },
  "author": {
    "name": "__AUTHOR__"
  },
  "type": "module",
  "engines": {
    "node": ">=24"
  },
  "scripts": {
    "dev": "leyyo extract --watch --run \"node --env-file-if-exists=.env --import tsx src/main.ts\"",
    "build": "leyyo build__BUILD_FLAGS__",
    "prestart": "node -e \"require('node:fs').existsSync('dist/main.js')||require('node:child_process').execSync('npm run build',{stdio:'inherit'})\"",
    "start": "node --env-file-if-exists=.env dist/main.js",
    "test": "leyyo extract && vitest run",
    "test:watch": "leyyo extract && vitest",
    "lint": "eslint .",
    "lint:fix": "eslint . --fix",
    "format": "prettier --check .",
    "format:fix": "prettier --write .",
    "check": "leyyo extract --check && tsc --noEmit && npm run lint && npm run format && npm test",
    "fix": "leyyo extract && npm run lint:fix && npm run format:fix",
    "prepare": "leyyo extract && git config core.hooksPath .githooks || exit 0"
  },
  "dependencies": {
    "@leyyo/app-web": "__V_APP_WEB__",
    "@leyyo/common-http": "__V_COMMON_HTTP__",
    "@leyyo/core": "__V_CORE__",
    "@leyyo/security": "__V_SECURITY__",
    "@leyyo/server": "__V_SERVER__",
    "@leyyo/server-node": "__V_SERVER_NODE__"
  },
  "devDependencies": {
    "@eslint/js": "^10.0.1",
    "@leyyo/build": "__V_BUILD__",
    "@leyyo/cli-eslint": "__V_CLI_ESLINT__",
    "@leyyo/cli-runner": "__V_CLI_RUNNER__",
    "@leyyo/test": "__V_TEST__",
    "@types/node": "^24.19.4",
    "esbuild": "^0.28.2",
    "eslint": "^10.13.0",
    "eslint-config-prettier": "^10.1.8",
    "prettier": "^3.9.10",
    "tsx": "^4.23.15",
    "typescript": "~6.0.3",
    "typescript-eslint": "^8.72.0",
    "vite": "^8.3.5",
    "vitest": "^5.0.5"
  }
}
