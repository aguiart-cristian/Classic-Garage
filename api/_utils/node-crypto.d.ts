/**
 * Minimal ambient declarations for `node:crypto` and `Buffer` used by Vercel Serverless
 * functions under `api/`, avoiding the need to install `@types/node`.
 */
declare module 'node:crypto' {
  export interface ScryptOptions {
    N?: number;
    r?: number;
    p?: number;
    maxmem?: number;
  }
  export interface Hmac {
    update(data: string | Uint8Array): Hmac;
    digest(encoding: 'base64url' | 'base64' | 'hex'): string;
  }
  export function randomBytes(size: number): Uint8Array & { toString(encoding: 'hex' | 'base64' | 'base64url'): string };
  export function scryptSync(
    password: string | Uint8Array,
    salt: string | Uint8Array,
    keylen: number,
    options?: ScryptOptions,
  ): Uint8Array & { toString(encoding: 'hex' | 'base64' | 'base64url'): string };
  export function createHmac(algorithm: 'sha256', key: string | Uint8Array): Hmac;
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}

declare const Buffer: {
  from(data: string, encoding?: 'utf8' | 'hex' | 'base64' | 'base64url'): Uint8Array & {
    toString(encoding: 'hex' | 'base64' | 'base64url' | 'utf8'): string;
  };
  byteLength(data: string, encoding?: 'utf8' | 'hex' | 'base64' | 'base64url'): number;
};
