import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError, hubSigning } from '@leyyo/core';

/** What `leyyo hub sign` is given. */
interface HubSignInput {
  readonly channel: string;
  /** The message as JSON text: an object. */
  readonly json: string;
  /** A file holding the key (a PEM of an Ed25519 private key, or a shared HMAC key). */
  readonly keyFile?: string | undefined;
  /** The environment the key is read from without `keyFile` (`HUB_SIGNING_KEY`). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The folder `keyFile` is relative to. */
  readonly pwd: string;
}

/**
 * Signs a hub message by hand (`leyyo hub sign <channel> <json>`, cli-538): for an operator who
 * sends a level change or another downstream message without the central application, e.g.
 * through the Kafka console producer. It signs with `hubSigning.sign` of `@leyyo/core`, with the
 * key of `--key-file` or of `HUB_SIGNING_KEY`, and answers the message with its `$signature` as
 * one line of JSON. It is valid for `HUB_SIGNATURE_MAX_AGE_MS` from now.
 */
export interface HubSigner {
  /**
   * The signed message as one line of JSON.
   * @throws {DeveloperError} `leyyo.cli.hub.no-channel`, `leyyo.cli.hub.bad-json`,
   * `leyyo.cli.hub.no-key`, `leyyo.cli.hub.key-file`; the errors of `hubSigning.sign` for a key
   * it refuses (`leyyo.core.hub.public-signing-key`, `leyyo.core.hub.signing-key-short`, ...).
   */
  sign(input: HubSignInput): Promise<string>;
}

class HubSignerImpl implements HubSigner {
  async sign(input: HubSignInput): Promise<string> {
    if (input.channel.trim() === '') {
      throw new DeveloperError('leyyo.cli.hub.no-channel', 'leyyo hub sign needs a channel', {
        hint: 'The signature covers the channel, so a message signed for one channel is refused on another.',
        fix: 'Give the channel and the message: leyyo hub sign <channel> \'{"level":"debug"}\'.',
      });
    }
    const data = this._data(input.json);
    const key = this._key(input);
    const signed = await hubSigning.sign(input.channel, data, { current: key });
    return JSON.stringify(signed);
  }

  private _data(json: string): object {
    let data: unknown;
    try {
      data = JSON.parse(json);
    } catch {
      data = undefined;
    }
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw new DeveloperError('leyyo.cli.hub.bad-json', 'The hub message is not a JSON object', {
        json,
        hint: 'A hub message is an object; its signature is added to it as $signature.',
        fix: 'Quote the JSON for the shell: leyyo hub sign <channel> \'{"level":"debug"}\'.',
      });
    }
    return data;
  }

  private _key(input: HubSignInput): string {
    if (input.keyFile !== undefined) {
      const file = path.resolve(input.pwd, input.keyFile);
      try {
        return fs.readFileSync(file, 'utf8').trim();
      } catch (e) {
        throw new DeveloperError('leyyo.cli.hub.key-file', `The key file ${file} cannot be read`, {
          file,
          hint: 'The key file holds the private key of the hub (an Ed25519 PEM) or the shared key.',
          fix: 'Name a file that exists and can be read: --key-file ./hub-signing.pem.',
          cause: e,
        });
      }
    }
    const key = input.env['HUB_SIGNING_KEY'];
    if (key === undefined || key.trim() === '') {
      throw new DeveloperError('leyyo.cli.hub.no-key', 'No key to sign the hub message with', {
        hint: 'Services refuse an unsigned command in production; the message is signed with the key of the central application.',
        fix: 'Set HUB_SIGNING_KEY, or give the key in a file: leyyo hub sign <channel> <json> --key-file ./hub-signing.pem.',
      });
    }
    return key.trim();
  }
}

/** Signs hub messages by hand for `leyyo hub sign`. */
export const hubSigner: HubSigner = new HubSignerImpl();
