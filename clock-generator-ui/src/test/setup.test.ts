// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ANNOUNCER_ATTRIBUTE, announceText } from '@/utils/announcer';

const regions = () => document.querySelectorAll(`[${ANNOUNCER_ATTRIBUTE}]`);

// In this order: the second test sees what the setup left of the first
describe('the announcer between two tests', () => {
    beforeAll(() => { vi.useFakeTimers(); });
    afterAll(() => { vi.useRealTimers(); });

    it('has a region and its timers when a test ends right after an announcement', () => {
        announceText(null, 'Build exported.');
        expect(regions()).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(2);
    });

    it('has neither in the next test, so no timer outlives the DOM of the file', () => {
        expect(vi.getTimerCount()).toBe(0);
        expect(regions()).toHaveLength(0);
    });
});
