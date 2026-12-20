// Parse Git's unified hunk coordinates, not file content that happens to start with +++ or ---.
export function diffLines(text: string) {
  const lines = text.replace(/\n$/, '').split('\n');
  let left = 0,
    right = 0,
    inHunk = false;
  return lines.slice(0, 3000).flatMap((line) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    let before: number | undefined, after: number | undefined;
    if (hunk) {
      left = Number(hunk[1]);
      right = Number(hunk[2]);
      inHunk = true;
    } else if (!inHunk && /^(diff --git |index |--- |\+\+\+ )/.test(line)) return [];
    else if (inHunk) {
      if (line[0] === '-' || line[0] === ' ') before = left++;
      if (line[0] === '+' || line[0] === ' ') after = right++;
    }
    return [
      {
        line,
        before,
        after,
        kind:
          before === undefined && after === undefined
            ? 'meta'
            : line[0] === '+'
              ? 'add'
              : line[0] === '-'
                ? 'remove'
                : 'context',
      },
    ];
  });
}
