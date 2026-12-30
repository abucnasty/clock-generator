/** Numbers in a sentence, runs of three or more as "a to b": [1, 2, 4, 5, 6] is "1, 2 and 4 to 6" */
export function listed(numbers: readonly number[]): string {
    const parts: string[] = [];
    for (let at = 0; at < numbers.length;) {
        let end = at;
        while (end + 1 < numbers.length && numbers[end + 1] === numbers[end] + 1) end++;
        if (end - at >= 2) parts.push(`${numbers[at]} to ${numbers[end]}`);
        else for (let k = at; k <= end; k++) parts.push(String(numbers[k]));
        at = end + 1;
    }
    return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** "Group 3 (machine 3)", "groups 1, 2 and 4 (machines 1, 2 and 4 to 9)": units by their place in the order of their lowest machine */
export function unitsText(numbers: readonly number[], machines: readonly number[], capital: boolean): string {
    const word = numbers.length === 1 ? 'group' : 'groups';
    return `${capital ? word.charAt(0).toUpperCase() + word.slice(1) : word} ${listed(numbers)} (${machines.length === 1 ? 'machine' : 'machines'} ${listed(machines)})`;
}
