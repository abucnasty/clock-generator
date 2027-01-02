/** Gives the user a text, as it is, as a file (JSON by default) */
export function downloadText(text: string, file_name: string, type = 'application/json'): void {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = file_name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}
