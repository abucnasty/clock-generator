"use strict";

const { parentPort, workerData } = require("node:worker_threads");
const { openNativeSession } = require("../../../dist/core-node");
const { withMakerLog } = require("../../../dist/crafting/maker-log");
const { runBackendCounts } = require("../../../dist/crafting/plan/run-backend");
const { withRunMemo } = require("../../../dist/crafting/plan/run-memo");
const { priceClockLedger } = require("../../../dist/crafting/priced-proof");
const { restoreClockProofReplay } = require("../../../dist/crafting/proof-ledger");

const { ledger, recipes } = workerData;
const events = [];
const close = openNativeSession({ proof_cache_bytes: 0 });
try {
    restoreClockProofReplay(ledger, recipes);
    const proof = withMakerLog(event => {
        if (event.event === "proof_cache" || event.event === "ticks") events.push(event);
    }, () => withRunMemo(() => priceClockLedger(ledger)));
    parentPort.postMessage({ proof, events, counts: runBackendCounts()?.proof_cache });
} finally {
    close();
}
