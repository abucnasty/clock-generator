import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerRequest, WorkerResponse } from './types';

/** Stands in for the query worker: it answers 'initialize' when told to, and never answers a query */
class FakeWorker {
    static last: FakeWorker;
    static starts_up = true;
    onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
    onerror: ((event: { message?: string }) => void) | null = null;
    requests: WorkerRequest[] = [];
    terminated = false;

    constructor() {
        FakeWorker.last = this;
    }

    postMessage(request: WorkerRequest) {
        this.requests.push(request);
        if (request.type === 'initialize' && FakeWorker.starts_up) {
            queueMicrotask(() => this.onmessage?.({ data: { type: 'initialized' } }));
        }
    }

    terminate() {
        this.terminated = true;
    }

    crash(message?: string) {
        this.onerror?.({ message });
    }
}

async function freshEngineClient() {
    vi.resetModules();
    return import('./engineClient');
}

/** Lets the worker get the data, start up and receive the query */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    FakeWorker.starts_up = true;
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('askEngine', () => {
    it('fails the queries waiting for an answer when the worker crashes after it started', async () => {
        const { askEngine } = await freshEngineClient();
        const answer = askEngine({ kind: 'lookups' });
        await settle();
        expect(FakeWorker.last.requests.map((request) => request.type)).toEqual(['initialize', 'query']);

        FakeWorker.last.crash('out of memory');
        await expect(answer).rejects.toThrow('out of memory');
        expect(FakeWorker.last.terminated).toBe(true);

        // and the next query starts a new worker
        const crashed = FakeWorker.last;
        void askEngine({ kind: 'lookups' });
        await settle();
        expect(FakeWorker.last).not.toBe(crashed);
    });

    it('fails when the worker cannot start', async () => {
        FakeWorker.starts_up = false;
        const { askEngine } = await freshEngineClient();
        const answer = askEngine({ kind: 'lookups' });
        await settle();
        FakeWorker.last.crash();
        await expect(answer).rejects.toThrow('Engine worker failed');
    });

    it('fails when the game data cannot be fetched', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('missing', { status: 404 })));
        const { askEngine } = await freshEngineClient();
        await expect(askEngine({ kind: 'lookups' })).rejects.toThrow('HTTP 404');
    });

    it('sends the compiled core once to the query worker on preflight queries so paste, limits and Generate agree', async () => {
        const fake_core = { module: 'fake-wasm' as unknown as WebAssembly.Module };
        const loadCore = vi.fn(async () => fake_core);
        vi.doMock('./coreClient', () => ({ generationCore: loadCore }));
        const { askEngine } = await freshEngineClient();

        void askEngine({ kind: 'lookups' });
        await settle();
        const first_query = FakeWorker.last.requests.at(-1);
        expect(first_query).toMatchObject({ type: 'query', query: { kind: 'lookups' } });
        expect('core' in first_query! && first_query.core).toBeFalsy();
        expect(loadCore).not.toHaveBeenCalled();

        void askEngine({ kind: 'target-rate-max', config: {} as never });
        await settle();
        const second_query = FakeWorker.last.requests.at(-1);
        expect(second_query).toMatchObject({ type: 'query', query: { kind: 'target-rate-max' }, core: fake_core });
        expect(loadCore).toHaveBeenCalledTimes(1);

        // Subsequent preflight query does not resend core
        void askEngine({ kind: 'pasted-blueprint', text: '0e', inputs: {} as never });
        await settle();
        const third_query = FakeWorker.last.requests.at(-1);
        expect(third_query).toMatchObject({ type: 'query', query: { kind: 'pasted-blueprint' } });
        expect('core' in third_query! && third_query.core).toBeFalsy();
        vi.doUnmock('./coreClient');
    });

    it('sends the compiled core on layout-paste so output-line preflight runs on the first paste', async () => {
        const fake_core = { module: 'fake-wasm' as unknown as WebAssembly.Module };
        const loadCore = vi.fn(async () => fake_core);
        vi.doMock('./coreClient', () => ({ generationCore: loadCore }));
        const { askEngine } = await freshEngineClient();

        void askEngine({ kind: 'layout-paste', text: '0e', research: {} as never });
        await settle();
        const query = FakeWorker.last.requests.at(-1);
        expect(query).toMatchObject({ type: 'query', query: { kind: 'layout-paste' }, core: fake_core });
        expect(loadCore).toHaveBeenCalledTimes(1);
        vi.doUnmock('./coreClient');
    });
});
