type Task = { title: string; instructions: string; acceptance?: string };

function normalizeText(text: string): string {
  return text
    .normalize('NFC')
    .split(/\r\n?|[\n\u2028\u2029]/)
    .map(line => {
      const trimmed = line.trimEnd();
      let end = trimmed.length;
      while (end && (trimmed[end - 1] === '.' || trimmed[end - 1] === '。')) end--;
      return trimmed.slice(0, end);
    })
    .join(' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function duplicateTasks(a: Task, b: Task): boolean {
  const instructions = normalizeText(a.instructions);
  if (!instructions || instructions !== normalizeText(b.instructions)) return false;

  return normalizeText(a.acceptance ?? '') === normalizeText(b.acceptance ?? '');
}
