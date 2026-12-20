import { describe, expect, it } from 'vitest';
import type { Artifact, ArtifactSource } from '../desktop/src/shared/artifacts.js';
import { dateLabel, lineChanges, readTable, sizeLabel } from '../desktop/src/components/deliverables/format.js';
import { filterFiles, groupFiles, toRef } from '../desktop/src/components/deliverables/model.js';

function file(name: string, source: ArtifactSource, extra: Partial<Artifact> = {}): Artifact {
  return { id: name + source, dir: 'demo', source, name, type: 'code', availability: 'available', ...extra };
}

describe('deliverables', () => {
  it('keeps the selected version evidence without passing display metadata to IPC', () => {
    const chosen = file('src/index.html', 'candidate', { runId: 'run', revision: 'selected', agents: ['codex'] });
    expect(toRef(chosen)).toEqual({ dir: 'demo', name: chosen.name, source: 'candidate', runId: 'run', revision: 'selected' });
    expect(toRef(file('x.png', 'generated', { conversationId: 'c1', assetId: 'a1' })))
      .toEqual({ dir: 'demo', name: 'x.png', source: 'generated', conversationId: 'c1', assetId: 'a1' });
  });

  it('does not substitute current bytes for a missing historical file or changed candidate', () => {
    const files = [file('main.ts','current'),file('main.ts','before'),file('main.ts','snapshot',{availability:'missing'}),
      file('main.ts','candidate',{availability:'changed'})];
    expect(groupFiles(files, false)[0].file.availability).toBe('missing');
    expect(groupFiles(files, true)[0].file.availability).toBe('changed');
    expect(files[0].source).toBe('current');
  });

  it('retains distinct assets with identical file names', () => {
    const files = [file('a.png','generated',{assetId:'first'}),file('a.png','generated',{assetId:'second'}),file('a.png','current')];
    expect(groupFiles(files,false)).toHaveLength(3);
  });

  it('ranks the web entry first and filters by relative path, agent and task', () => {
    const files = groupFiles([
      file('src/Foo.ts','current',{size:67, agents:['codex'], taskIds:['API']}),
      file('about.html','current',{type:'web',size:12}), file('index.html','current',{type:'web'}),
    ],false);
    expect(filterFiles(files, '', '', 'default')[0].file.name).toBe('index.html');
    expect(filterFiles(files, '', '', 'size')[0].file.name).toBe('src/Foo.ts');
    for (const term of [' SRC/ ', 'codEX', 'api']) expect(filterFiles(files,term,'code','name')).toHaveLength(1);
    expect(filterFiles(files,'api','web','name')).toHaveLength(0);
  });

  it('parses BOM, escaped quotes, CRLF, embedded separators and newlines, and empty cells', () => {
    expect(readTable('\ufeffregion,description,\r\nwest,"wind, ""rain""\ncloud",\r\n',',').rows)
      .toEqual([['region','description',''],['west','wind, "rain"\ncloud','']]);
    expect(readTable('1\t2\t3\n4\t5\n7','\t',2,2)).toMatchObject({rows:[['1','2'],['4','5']],limited:true});
    expect(readTable('"unclosed',',').quoted).toBe(true);
  });

  it('keeps original line numbers and explicitly limits large comparisons', () => {
    const { lines } = lineChanges('a\r\nold\r\nb','a\nnew\nb');
    expect(lines).toEqual([{content:'a',before:1,after:1},{content:'old',before:2},{content:'new',after:2},{content:'b',before:3,after:3}]);
    expect(lineChanges('','X').lines).toEqual([{content:'X',after:1}]);
    expect(lineChanges('a\n'.repeat(10000),'b').limited).toBe(true);
  });

  it('distinguishes missing metadata from zero', () => {
    expect(sizeLabel(0)).toBe('0 B');
    expect(sizeLabel()).toContain('未记录');
    expect(sizeLabel(1536)).toBe('1.5 KB');
    expect(dateLabel(Number.NaN)).toContain('未记录');
  });
});
