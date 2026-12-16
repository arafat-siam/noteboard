import { gzipJson, readJson } from '../sync/compact';

/**
 * Encryption for hidden notes. A hidden space has a random AES-GCM 256 key; that key is stored
 * only wrapped by a key made from the passcode (PBKDF2-SHA-256). So changing the passcode
 * re-wraps one small header, and without the passcode nothing can be read, on the iPad or in
 * Google Drive. There is no recovery: nothing that could open the notes is stored anywhere.
 */
const ITERATIONS = 600_000;
const MAGIC = 'NBH1';
const ID_LENGTH = 36;
const IV_LENGTH = 12;
const HEAD = MAGIC.length + ID_LENGTH + IV_LENGTH;

/** The only readable part of a hidden space. Says nothing about what is in it. */
export interface VaultHeader {
  v: 1;
  id: string;
  salt: string;
  iterations: number;
  iv: string;
  wrapped: string;
  createdAt: number;
  updatedAt: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

async function wrappingKey(passcode: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  // The same characters can be typed as different code points (é): treat them alike.
  const base = await crypto.subtle.importKey('raw', encoder.encode(passcode.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const importKey = (raw: Uint8Array) => crypto.subtle.importKey('raw', raw, 'AES-GCM', true, ['encrypt', 'decrypt']);

/** Protects the key of a hidden space with a (new) passcode. */
export async function wrapKey(key: CryptoKey, passcode: string, previous?: VaultHeader, now = Date.now()): Promise<VaultHeader> {
  const salt = random(16);
  const iv = random(IV_LENGTH);
  const raw = await crypto.subtle.exportKey('raw', key);
  const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await wrappingKey(passcode, salt, ITERATIONS), raw);
  return {
    v: 1,
    id: previous?.id ?? crypto.randomUUID(),
    salt: toB64(salt),
    iterations: ITERATIONS,
    iv: toB64(iv),
    wrapped: toB64(new Uint8Array(wrapped)),
    createdAt: previous?.createdAt ?? now,
    updatedAt: Math.max(now, (previous?.updatedAt ?? 0) + 1),
  };
}

export async function createVaultKey(passcode: string): Promise<{ header: VaultHeader; key: CryptoKey }> {
  const key = await importKey(random(32));
  return { header: await wrapKey(key, passcode), key };
}

/** The key of a hidden space, or null if the passcode is wrong. */
export async function unwrapKey(header: VaultHeader, passcode: string): Promise<CryptoKey | null> {
  const wrapping = await wrappingKey(passcode, fromB64(header.salt), header.iterations);
  try {
    const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(header.iv) }, wrapping, fromB64(header.wrapped));
    return await importKey(new Uint8Array(raw));
  } catch {
    return null;
  }
}

export interface HiddenRecord<T = unknown> {
  json: T;
  binary: Uint8Array;
}

/**
 * One encrypted record: "NBH1" | space id | iv | ciphertext of (length | gzipped JSON | bytes).
 * The record's own id is part of the check, so records cannot be swapped for one another.
 */
export async function sealRecord(vaultId: string, key: CryptoKey, recordId: string, json: unknown, binary = new Uint8Array()): Promise<Uint8Array> {
  const text = new Uint8Array(await (await gzipJson(json)).arrayBuffer());
  const plain = new Uint8Array(4 + text.length + binary.length);
  new DataView(plain.buffer).setUint32(0, text.length);
  plain.set(text, 4);
  plain.set(binary, 4 + text.length);
  const iv = random(IV_LENGTH);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(recordId) }, key, plain));
  const out = new Uint8Array(HEAD + cipher.length);
  out.set(encoder.encode(MAGIC + vaultId), 0);
  out.set(iv, MAGIC.length + ID_LENGTH);
  out.set(cipher, HEAD);
  return out;
}

/** Which hidden space a record belongs to. */
export function vaultOf(data: Uint8Array): string | null {
  if (data.length < HEAD || decoder.decode(data.subarray(0, MAGIC.length)) !== MAGIC) return null;
  return decoder.decode(data.subarray(MAGIC.length, MAGIC.length + ID_LENGTH));
}

/** Throws if the record was damaged or the key is wrong. */
export async function openRecord<T>(key: CryptoKey, recordId: string, data: Uint8Array): Promise<HiddenRecord<T>> {
  const iv = data.slice(MAGIC.length + ID_LENGTH, HEAD);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(recordId) }, key, data.slice(HEAD)));
  const length = new DataView(plain.buffer).getUint32(0);
  return { json: await readJson<T>(plain.slice(4, 4 + length).buffer), binary: plain.slice(4 + length) };
}

export const headerBytes = (header: VaultHeader) => encoder.encode(JSON.stringify(header));

export function parseHeader(data: Uint8Array): VaultHeader | null {
  try {
    const header = JSON.parse(decoder.decode(data)) as VaultHeader;
    return header.v === 1 && typeof header.wrapped === 'string' ? header : null;
  } catch {
    return null;
  }
}
