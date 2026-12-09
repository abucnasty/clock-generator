// The declarations of committed-data.cjs. They name no Node type, so a package without Node's types can import it.

/** The bytes or text, compressed with zstd as one frame */
export declare function compressed(bytes: Uint8Array | string): Uint8Array;
/** The text a `.zst` file holds; throws for a path that does not end in `.zst` */
export declare function decompressed(file: string | URL): string;
/** The bytes a `.zst` file holds; throws for a path that does not end in `.zst` */
export declare function decompressedBytes(file: string | URL): Uint8Array;
/** The JSON a `.zst` file holds */
export declare function readCommittedJson<T>(file: string | URL): T;
/** Writes the text or bytes to a `.zst` file; throws for a path that does not end in `.zst` */
export declare function writeCommitted(file: string | URL, text: string | Uint8Array): void;
