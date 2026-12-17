#!/usr/bin/env node
"use strict";
const { dist, quiet, loadSample } = require("./lib.js");

async function main() {
    const key = process.argv[2];
    if (!key) {
        console.error("usage: node scripts/return-witness-cost.js <KEY>");
        process.exit(2);
    }
    const { generateClockAlternatives } = dist("index.js");
    const config = await loadSample(key);
    const { alternatives } = generateClockAlternatives(config, { logger: quiet });
    let proved_rows = 0;
    let witnesses = 0;
    for (const alt of alternatives) {
        for (const row of alt.assessment?.proof_ledger ?? []) {
            if (row.status === "proved") proved_rows++;
        }
        witnesses += (alt.return_witnesses ?? []).length;
    }
    const witness_bytes = Buffer.byteLength(JSON.stringify(alternatives.map(a => a.return_witnesses ?? [])));
    const max_rss_kib = process.resourceUsage().maxRSS;
    console.log(JSON.stringify({ key, proved_rows, witnesses, witness_bytes, max_rss_kib }));
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
