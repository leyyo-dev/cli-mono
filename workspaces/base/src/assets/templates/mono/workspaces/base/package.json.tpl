{
  "name": "__SCOPE__/__NAME__",
  "version": "0.1.0",
  "description": "__DESCRIPTION__",
  "keywords": [
    "leyyo",
    "typescript",
    "x-be-component",
    "x-mr-child"
  ],
  "homepage": "https://github.com/__GITHUB__/__NAME__-mono#readme",
  "bugs": {
    "url": "https://github.com/__GITHUB__/__NAME__-mono/issues"
  },
  "repository": {
    "type": "git",
    "url": "git+https://github.com/__GITHUB__/__NAME__-mono.git",
    "directory": "workspaces/base"
  },
  "license": "ISC",
  "author": {
    "name": "__AUTHOR__"
  },
  "type": "module",
  "exports": {
    ".": {
      "__SCOPE__/__NAME__-mono": "./src/index.ts",
      "types": "./dist/index.d.ts",
      "default": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "engines": {
    "node": ">=24"
  },
  "scripts": {
    "build": "rimraf dist && tsc -p tsconfig.build.json && node -e \"const fs=require('node:fs');fs.existsSync('src/assets')&&fs.cpSync('src/assets','dist/assets',{recursive:true})\" && leyyo-build manifest",
    "test": "vitest run",
    "lint": "eslint .",
    "lint:fix": "eslint . --fix",
    "format": "prettier --check .",
    "format:fix": "prettier --write .",
    "test:fix": "vitest run --update",
    "test:watch": "vitest",
    "test:coverage": "vitest run --coverage",
    "check": "npm run x:type && npm run lint && npm run format && npm run test",
    "fix": "npm run format:fix && npm run lint:fix",
    "clean": "rimraf dist",
    "clean:all": "rimraf dist",
    "x:type": "tsc --noEmit"
  },
  "peerDependencies": {
    "@leyyo/core": "__CORE__"
  },
  "devDependencies": {
    "@leyyo/core": "__CORE__"
  }
}
