import { canonicalRate, withConfigFormat, withoutPastedBuild } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The base64url data of a share link that holds this text */
export async function shareLinkData(text: string): Promise<string> {
    const bytes = await deflate(new TextEncoder().encode(text));
    let binary = '';
    // in chunks, as an argument list has a limit
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A share link as the page made them, for the tests of opening one; `base` is the page's address without its hash */
export async function encodeShareLink(payload: { name: string | null; config: Config }, base: string): Promise<string> {
    const json = JSON.stringify({ name: payload.name, config: withConfigFormat(withoutPastedBuild(canonicalRate(payload.config))) });
    return `${base}#build=1.${await shareLinkData(json)}`;
}
