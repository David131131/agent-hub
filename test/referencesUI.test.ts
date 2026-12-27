import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { FORMATS } from '../src/core/mediaTypes.js';
import { acceptsReference } from '../src/core/references/capabilities.js';
import { checkFiles } from '../desktop/src/components/consultations/model.js';
import { atTrigger, asFile, extensions, fileAccept, formats, memberKinds, pinKey, sameFiles,
  libraryMessage, selectionIssue, sizeLabel, uploads, visibleItem } from '../desktop/src/components/references/model.js';
import type { ReferenceItem } from '../desktop/src/shared/references.js';
import { language, setLanguage } from '../desktop/src/i18n/index.js';
import { english } from '../desktop/src/i18n/strings.js';
import { references913 } from '../desktop/src/i18n/references913.js';

const original = language();
afterEach(() => setLanguage(original));
const MiB = 1024 * 1024;
const file = (name: string, size = 10) => ({ name, size });
const pin: ReferenceItem = {
  id: 'sample.png', name: '示例.PNG', scope: 'project', size: 3, created: 111, revision: 'r1', kind: 'image'
};

describe('reference choices', () => {
  it.each(['codex', 'claude', 'gemini@design', 'dsh', 'ollama', 'compatible@home', 'kimi'] as const)
    ('shows only the formats that %s can use natively', member => {
      const allowed = extensions({ member });
      for (const ext of Object.values(FORMATS).flat()) {
        const name = '测试.' + ext.toUpperCase();
        const supports = acceptsReference(member, name);
        expect(allowed.includes(ext), ext).toBe(supports);
        expect(!selectionIssue([file(name)], { member }), name).toBe(supports);
      }
    });

  it('respects an additional image restriction without hiding text files', () => {
    const allowed = extensions({ member: 'codex', kinds: memberKinds(false) });
    expect(fileAccept(allowed)).not.toContain('.png');
    expect(allowed).toContain('obj');
    expect(formats(allowed)).toBe('文本');
    expect(formats(extensions({ member: 'claude' }))).toContain('PDF');
    expect(formats(extensions({ member: 'gemini' }))).toContain('Office');
  });

  it('supports selected members without expanding legacy consultations', () => {
    expect(() => checkFiles([file('a.PDF')], true, 'claude@one')).not.toThrow();
    expect(() => checkFiles([file('a.pdf')], true, 'gemini')).toThrow();
    expect(() => checkFiles([file('a.pdf')], true)).toThrow();
    expect(() => checkFiles([file('a.MOV'),file('b.m4a'),file('c.xlsx'),file('d.pptx')], true, 'gemini')).not.toThrow();
    expect(() => checkFiles([file('a.png')], false, 'codex')).toThrow();
    expect(() => checkFiles(Array(5).fill(file('a.txt')), true, 'gemini')).toThrow();
  });

  it('filters by creation mode and local-only override', () => {
    expect(extensions({ mode: 'gemini-image' })).toEqual(FORMATS.image);
    expect(extensions({ mode: 'compose' })).toEqual(FORMATS.audio);
    expect(extensions({ mode: 'google-music' })).toEqual(FORMATS.audio);
    expect(extensions({ mode: 'openai-image' })).toEqual([]);
    expect(extensions({ mode: 'chat', kinds: ['text'] })).toEqual(FORMATS.text);
    expect(extensions({ mode: 'animation', kinds: ['text'] })).toEqual([]);
  });

  it('counts existing uploads and reserved screenshots at each limit', () => {
    const full = [file('screenshot.png', 8*MiB), file('a.jpg', 20*MiB), file('b.png', 4*MiB-49152),
      file('c.txt', 49000), file('d.log', 152)];
    expect(selectionIssue(full, { member: 'codex' })).toBe('');
    expect(selectionIssue(full, { limit: 4 })).toContain('4');
    expect(selectionIssue([...full, file('e.txt',1)], {})).toContain('5');
    expect(selectionIssue([...full.slice(0, 4),file('e.jpg',153)], {})).toContain('32');
    expect(selectionIssue([file('a.jpg',20*MiB+1)], {})).toContain('20');
    expect(selectionIssue([file('a.txt',49000), file('b.obj',153)], {})).toContain('48');
  });

  it('rejects invalid local names, misleading extensions, non-integral sizes and empty data', () => {
    for (const name of ['.env', '../secret.txt', '.hidden.png', 'file.exe', 'a.txt\u0000.jpg'])
      expect(selectionIssue([file(name)], {})).toBeTruthy();
    for (const size of [NaN, Infinity, 1.5, -1, 0])
      expect(selectionIssue([file('a.md', size)], {})).toBeTruthy();
    expect(sizeLabel(1)).toBe('1 B');
    expect(sizeLabel(1024)).toBe('1 KiB');
    expect(sizeLabel(MiB)).toBe('1.0 MiB');
  });

  it('distinguishes same-name files across chat, revision and project collections', () => {
    const second = { ...pin, scope: 'chat' as const, conversationId: 'chat-1' };
    expect(new Set([pin, second, { ...second, conversationId:'chat-2' }, { ...pin, revision:'r2' }].map(pinKey)).size).toBe(4);
    const allowed = extensions({});
    expect(visibleItem(pin, 'project', allowed)).toBe(true);
    expect(visibleItem(pin, 'chat', allowed)).toBe(false);
    expect(visibleItem(second, 'chat', allowed)).toBe(true);
    expect(visibleItem({ ...second, conversationId: undefined }, 'chat', allowed)).toBe(false);
    expect(visibleItem({ ...pin, revision:'' }, 'project', allowed)).toBe(false);
    expect(visibleItem({ ...pin, name:'example.md' }, 'project', allowed)).toBe(false);
    expect(visibleItem({ ...pin, name:'part.obj', kind:'model' }, 'project', allowed)).toBe(false);
    expect(visibleItem(pin, 'project', extensions({member:'dsh'}))).toBe(false);
  });

  it('passes the original bytes once, with no file path, and rejects a mismatched read', async () => {
    const bytes = new Uint8Array([1,2,3]);
    const image = asFile(pin,{items:[pin],bytes});
    bytes[0] = 8;
    expect(image.type).toBe('image/png');
    expect((await uploads([image]))[0]).toEqual({name:'示例.PNG', bytes:new Uint8Array([1,2,3])});
    expect(() => asFile(pin,{items:[],bytes:new Uint8Array(2)})).toThrow();
    expect(() => asFile(pin,{items:[]})).toThrow();
    expect(() => asFile(pin,{items:[{...pin,revision:'changed'}],bytes})).toThrow();
    expect(() => asFile(pin,{items:[{...pin,name:'swapped.png'}],bytes})).toThrow();
    expect(sameFiles([image],[image])).toBe(true);
    expect(sameFiles([image],[asFile(pin,{items:[],bytes})])).toBe(false);
    await expect(uploads([{name:'x.txt',size:2,arrayBuffer:async()=>new ArrayBuffer(1)} as File])).rejects.toThrow();
  });

  it('shows safe library causes, stripping error wrappers, stack details and private file paths', () => {
    const safe = '项目素材索引损坏，已保留原文件。';
    expect(libraryMessage(new Error('IPC error: ' + safe),'retry')).toBe(safe);
    expect(libraryMessage(new Error('/some/private/file.txt'),'retry')).toBe('retry');
    expect(libraryMessage(new Error(safe+'\n at /tmp/secret.txt'),'retry')).toBe('retry');
  });

  it('reserves @ only at a word boundary with no selection or input method in progress', () => {
    const at = (value = '', event = {}, input = {}) => atTrigger({key:'@',...event} as KeyboardEvent,
      {value,selectionStart:value.length,selectionEnd:value.length,...input} as HTMLTextAreaElement);
    expect(at()).toBe(true);
    expect(at('see\n')).toBe(true);
    expect(at('a ')).toBe(true);
    expect(at('a')).toBe(false);
    for (const event of [{key:'a'},{isComposing:true},{keyCode:229},{ctrlKey:true},{metaKey:true},{repeat:true}])
      expect(at('',event)).toBe(false);
    expect(at('',{},{readOnly:true})).toBe(false);
    expect(at('x',{},{selectionStart:0})).toBe(false);
  });

  it('has both language labels and preserves placeholder counts', () => {
    const dictionary = { ...english, ...references913 };
    const root = 'desktop/src/components/references/';
    for (const file of readdirSync(root)) {
      for (const [,key] of readFileSync(root + file, 'utf8').matchAll(/\btr\(\s*("(?:[^"\\]|\\.)*")/g))
        expect(dictionary[JSON.parse(key)], key).toBeTruthy();
    }
    for (const [source, target] of Object.entries(references913)) {
      const tokens = (s: string) => s.match(/\{\d+\}/g)?.sort();
      expect(tokens(target),source).toEqual(tokens(source));
      expect(target).not.toMatch(/[\u4e00-\u9fff]/);
    }
  });
});
