/**
 * The two unchanged worker archives predate Find. Supplement their exact messages with the expected
 * task order and verdicts, without regenerating any of their clocks. A refreshed archive stands alone.
 */
export function withFindExpectations(name: string, messages: unknown): unknown {
    if ((name !== 'chemical' && name !== 'electromagnetic') || !Array.isArray(messages)
        || messages[0]?.context?.initial_task_ids !== undefined) return messages;
    messages[0].context.initial_task_ids = name === 'chemical'
        ? ['fractional', 'even-hands', 'swings-3', 'swings-4', 'swings-1', 'lcm-4', 'lcm-6']
        : ['fractional', 'even-hands', 'swings-4', 'swings-5', 'swings-6', 'swings-2', 'swings-1'];
    for (const message of messages) {
        for (const clock of (message.primary ?? message.run)?.alternatives ?? []) {
            const meets_rate = name === 'chemical'
                ? !['takt_batches_observed_swings_3', 'takt_batches_observed_swings_4'].includes(clock.id)
                : clock.id === 'takt_batches_observed';
            clock.qualification = meets_rate ? { qualifies: true, labels: [] }
                : { qualifies: false, failed_clause: 'target_rate', labels: [] };
        }
    }
    return messages;
}
