import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { toUSVString } from 'node:util';

/** A syntax check only. Never run a script or keep the compiled object. */
export function compileClassic(source: string) {
  new Script(source, { filename: 'local-script.js' });
}

/**
 * Owned by a single authorization's SiteCache. HTML edits invalidate its
 * outer parse but do not necessarily change the embedded classic scripts.
 * A hit means only that this exact source passed this one parser rule.
 */
export class ClassicScriptChecks {
  private readonly passed = new Set<string>();
  hits = 0;
  compiled = 0;

  check(file: string, source: string) {
    // Workspace text is valid UTF-8. Do not cache unpaired surrogates:
    // the UTF-8 encoder would conflate these with the replacement character.
    const digest = toUSVString(source) === source && toUSVString(file) === file
      ? createHash('sha256').update('classic-v1:' + file.length + ':' + file).update(source).digest('hex')
      : undefined;
    if (digest && this.passed.has(digest)) {
      this.hits++;
      return;
    }
    this.compiled++;
    compileClassic(source);
    if (!digest) return;
    if (this.passed.size >= 256) this.passed.delete(this.passed.values().next().value!);
    this.passed.add(digest);
  }
}
