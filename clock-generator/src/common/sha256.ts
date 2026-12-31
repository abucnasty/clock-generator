import { sha256 as sha256OfBytes } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

/**
 * The SHA-256 of `text` as 64 lowercase hex digits, the same in Node and in the browser's worker. It hashes the UTF-8 bytes,
 * a lone surrogate as U+FFFD.
 */
export function sha256(text: string): string {
    return bytesToHex(sha256OfBytes(new TextEncoder().encode(text)));
}
