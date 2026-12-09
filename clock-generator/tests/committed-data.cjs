// Committed generated and recorded data (captures, recordings, game observations) is kept as zstd, one frame a file.
// This is the one place that names the format: the engine and the UI tests read and write such files through it.
// Plain CommonJS with Node built-ins only, so Vitest in both packages and Node's ESM loader can load it.
'use strict';

const fs = require('node:fs');
const url = require('node:url');
const zlib = require('node:zlib');

/** The zstd level of committed data */
const LEVEL = 19;

// a URL from any realm (a test environment such as happy-dom has its own URL class) is read by its href
function pathOf(file) {
    return typeof file === 'string' ? file : url.fileURLToPath(file.href);
}

function checked(file) {
    const name = pathOf(file);
    if (!name.endsWith('.zst')) throw new Error(`Committed data is kept as zstd: ${name} does not end in .zst`);
    return name;
}

/** The bytes or text, compressed with zstd as one frame */
exports.compressed = function compressed(bytes) {
    return new Uint8Array(zlib.zstdCompressSync(bytes, { params: { [zlib.constants.ZSTD_c_compressionLevel]: LEVEL } }));
};

/** The bytes a `.zst` file holds */
exports.decompressedBytes = function decompressedBytes(file) {
    return new Uint8Array(zlib.zstdDecompressSync(fs.readFileSync(checked(file))));
};

/** The text a `.zst` file holds */
exports.decompressed = function decompressed(file) {
    return Buffer.from(exports.decompressedBytes(file)).toString('utf8');
};

/** The JSON a `.zst` file holds */
exports.readCommittedJson = function readCommittedJson(file) {
    return JSON.parse(exports.decompressed(file));
};

/** Writes the text or bytes to a `.zst` file */
exports.writeCommitted = function writeCommitted(file, text) {
    fs.writeFileSync(checked(file), exports.compressed(text));
};
