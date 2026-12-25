"use strict";

const { parentPort, workerData } = require("node:worker_threads");
const { openNativeSession } = require("../../../dist/node");
const { withMakerLog } = require("../../../dist/crafting/run-log/maker-log");
const { currentRunBackend, runBackendCounts } = require("../../../dist/crafting/plan/run-backend");
const { withRunMemo } = require("../../../dist/crafting/plan/run-memo");
const { priceClockLedger } = require("../../../dist/crafting/trial/priced-proof");
const { restoreClockProofReplay } = require("../../../dist/crafting/assessment");

const { ledger, recipes } = workerData;
const events = [];
let reused_warm_up = 0;
const close = openNativeSession({ proof_cache_bytes: 0 });
try {
    const backend = currentRunBackend();
    const core = backend.core;
    backend.core = {
        run: request => {
            const answer = core.run(request);
            reused_warm_up += JSON.parse(answer).loop_ledger?.warm_up?.warmup_reused ?? 0;
            return answer;
        },
    };
    restoreClockProofReplay(ledger, recipes);
    const proof = withMakerLog(event => {
        if (event.event === "proof_cache" || event.event === "ticks") events.push(event);
    }, () => withRunMemo(() => priceClockLedger(ledger)));
    parentPort.postMessage({ proof, events, reused_warm_up, counts: runBackendCounts()?.proof_cache });
} finally {
    close();
}
