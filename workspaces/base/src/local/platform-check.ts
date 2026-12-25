import { DeveloperError } from '@leyyo/core';

/**
 * Refuses Windows outside WSL 2 before a command does anything. There `npm` is a script no program
 * starts by its name, and `leyyo dev` cannot stop the processes it started, so a service would
 * keep running and hold its port.
 * @throws {DeveloperError} `leyyo.cli.platform.unsupported`.
 */
export function checkPlatform(command: string, platform: string = process.platform): void {
  if (platform !== 'win32') {
    return;
  }
  throw new DeveloperError(
    'leyyo.cli.platform.unsupported',
    `${command} does not run on Windows outside WSL 2`,
    {
      command,
      platform,
      hint: 'npm is a script on Windows, which cannot be started as a program, and a process group cannot be stopped as on Linux and macOS.',
      fix: 'Run it inside WSL 2 (wsl --install), with Node.js, the project and its node_modules in the Linux file system.',
    },
  );
}
