import { createHash } from 'node:crypto';
import { Script } from 'node:vm';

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
    // Hash the exact code units consumed by Script, with a length-framed
    // relative path. Retain neither filenames nor script bodies.
    const digest = createHash('sha256')
      .update('classic-v1:' + file.length + ':' + file, 'utf16le')
      .update(source, 'utf16le').digest('hex');
    if (this.passed.has(digest)) {
      this.hits++;
      return;
    }
    this.compiled++;
    compileClassic(source);
    if (this.passed.size >= 256) this.passed.delete(this.passed.values().next().value!);
    this.passed.add(digest);
  }
}
