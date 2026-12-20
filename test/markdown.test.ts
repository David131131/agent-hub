import { describe, expect, it } from 'vitest';
import { markdownBlocks, markdownInline } from '../desktop/src/shared/markdown.js';
import { agentShortName } from '../desktop/src/shared/routing.js';

describe('desktop Markdown', () => {
  it('preserves indentation, blank lines and literal Markdown in code', () => {
    expect(markdownBlocks('### Demo\r\n```ts\r\n  **test**\r\n\r\n- item\r\n```\r\nend')).toEqual([
      { kind: 'heading', text: 'Demo' },
      { kind: 'code', language: 'ts', text: '  **test**\n\n- item' },
      { kind: 'paragraph', text: 'end' },
    ]);
  });
  it('keeps an unfinished answer inside the fence', () => {
    expect(markdownBlocks('````\n```\n  x ')).toEqual([{ kind: 'code', language: '', text: '```\n  x ' }]);
  });
  it('groups consecutive lists by kind and respects the first number', () => {
    expect(markdownBlocks('3. apples\n4) pears\n* tea\n- coffee\n\n1. more')).toEqual([
      { kind: 'list', start: 3, items: ['apples', 'pears'] },
      { kind: 'list', items: ['tea', 'coffee'] },
      { kind: 'paragraph', text: '' },
      { kind: 'list', start: 1, items: ['more'] },
    ]);
  });
  it('supports safe links and keeps code literal', () => {
    expect(markdownInline('**hi**`[a](https://a.com)`[x](https://example.com)<http://localhost:3000>')).toEqual([
      { kind: 'strong', text: 'hi' },
      { kind: 'code', text: '[a](https://a.com)' },
      { kind: 'link', href: 'https://example.com/', text: 'x' },
      { kind: 'link', href: 'http://localhost:3000/', text: 'http://localhost:3000' },
    ]);
  });
  it('links plain web URLs without swallowing the following sentence', () => {
    expect(markdownInline('看 https://example.com/demo。继续')).toEqual([
      { kind: 'text', text: '看 ' },
      { kind: 'link', text: 'https://example.com/demo', href: 'https://example.com/demo' },
      { kind: 'text', text: '。继续' },
    ]);
  });
  it.each([
    'javascript:alert(1)',
    'data:text/html,test',
    'file:///tmp/test',
    '//example.com',
    'https://a@b.com',
    'https://',
  ])('renders %s as text', (url) => {
    expect(markdownInline('[x](' + url + ')').every((part) => part.kind === 'text')).toBe(true);
  });
  it('formats known provider names and preserves unknown IDs', () => {
    expect(['claude', 'codex', 'gemini', 'legacy'].map(agentShortName)).toEqual([
      'Claude',
      'Codex',
      'Gemini',
      'legacy',
    ]);
  });
});
