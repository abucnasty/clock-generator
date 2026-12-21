import { admitBrowser, continueBrowser } from 'clock-generator/search-route';
import type { PlanRequest } from '../worker/types';

export function planAdmission(plan: PlanRequest) {
    const ticket = plan.ticket;
    if (!plan.binding || !ticket) throw new Error('Missing test request binding');
    const input = { run: ticket.run, stage: ticket.stage, pass: ticket.pass, original: plan.binding.original,
        effective: plan.config, normalized: plan.config, data: '{}', model: plan.binding.model,
        engine: ORDINARY_ENGINE_REVISION, available: true, verification: true,
        options: { streamLogs: plan.streamLogs }, wait: plan.outputSwingWait, listing: plan.outputSwingListing };
    const owner = plan.binding.continuing;
    return owner ? continueBrowser(input, owner) : admitBrowser(input);
}
