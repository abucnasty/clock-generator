// a view saved before the clocks were a list keeps `comparison` (the table's columns and fold) and the section
// 'comparison-open': both are dropped as unknown, so the page opens with the list and the compare table closed
const SECTIONS = ['advanced', 'transfer-plan', 'insights-build', 'model-assumptions'];

/** Only these real disclosures may be stored. Entity/insight keys are further checked against the loaded build. */
export function knownSection(key: string): boolean {
    return SECTIONS.includes(key) || /^machine-facts:[1-9]\d{0,5}$/.test(key) || /^insight:[a-zA-Z0-9_-]{1,100}$/.test(key);
}
