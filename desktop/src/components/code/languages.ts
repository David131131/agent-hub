import type { Extension } from '@codemirror/state';
import { StreamLanguage } from '@codemirror/language';
import { tr } from '../../i18n';

function extension(path: string) {
  const name = path.toLowerCase().split('/').at(-1) ?? '';
  return name.startsWith('dockerfile') ? 'dockerfile' : name.split('.').at(-1) ?? '';
}

const titles = new Map(Object.entries({
  ts:'TypeScript', cts:'TypeScript', mts:'TypeScript', tsx:'TSX', js:'JavaScript', mjs:'JavaScript', cjs:'JavaScript', jsx:'JSX',
  html:'HTML', htm:'HTML', vue:'Vue', svelte:'Svelte', xml:'XML', svg:'SVG', css:'CSS', scss:'SCSS', less:'Less',
  sql:'SQL', json:'JSON', jsonc:'JSONC', py:'Python', pyw:'Python', pyi:'Python', md:'Markdown', mdx:'MDX', markdown:'Markdown',
  yml:'YAML', yaml:'YAML', toml:'TOML', ini:'INI', properties:'Properties', sh:'Shell', bash:'Bash', zsh:'Zsh', dockerfile:'Dockerfile',
  rs:'Rust', go:'Go', java:'Java', rb:'Ruby', kt:'Kotlin', kts:'Kotlin', swift:'Swift', scala:'Scala', dart:'Dart',
  c:'C', h:'C', hh:'C++', hpp:'C++', cpp:'C++', cc:'C++', cxx:'C++', cs:'C#', m:'Objective-C', mm:'Objective-C++',
}));
export const languageName = (path: string) => titles.get(extension(path)) ?? tr("纯文本");

// Each parser is loaded from the app bundle only when a matching document is opened.
export async function parser(path: string): Promise<Extension> {
  const ext = extension(path);
  switch (ext) {
    case 'ts': case 'tsx': case 'mts': case 'cts': case 'js': case 'jsx': case 'mjs': case 'cjs':
      return (await import('@codemirror/lang-javascript')).javascript({
        typescript: ext.includes('ts'), jsx: ext.endsWith('x'),
      });
    case 'md': case 'mdx': case 'markdown': return (await import('@codemirror/lang-markdown')).markdown();
    case 'htm': case 'html': case 'vue': case 'svelte': return (await import('@codemirror/lang-html')).html();
    case 'less': case 'css': case 'scss': return (await import('@codemirror/lang-css')).css();
    case 'py': case 'pyw': case 'pyi': return (await import('@codemirror/lang-python')).python();
    case 'rs': return (await import('@codemirror/lang-rust')).rust();
    case 'go': return (await import('@codemirror/lang-go')).go();
    case 'json': case 'jsonc': return (await import('@codemirror/lang-json')).json();
    case 'java': return (await import('@codemirror/lang-java')).java();
    case 'c': case 'cc': case 'cpp': case 'cxx': case 'h': case 'hh': case 'hpp':
      return (await import('@codemirror/lang-cpp')).cpp();
    case 'sql': return (await import('@codemirror/lang-sql')).sql();
    case 'yml': case 'yaml': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/yaml')).yaml);
    case 'swift': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/swift')).swift);
    case 'xml': case 'svg': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/xml')).xml);
    case 'rb': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/ruby')).ruby);
    case 'dockerfile': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/dockerfile')).dockerFile);
    case 'toml': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/toml')).toml);
    case 'sh': case 'bash': case 'zsh': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/shell')).shell);
    case 'ini': case 'properties': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/properties')).properties);
    case 'cs': case 'scala': case 'kt': case 'kts': case 'dart': case 'm': case 'mm': {
      const lib = await import('@codemirror/legacy-modes/mode/clike');
      return StreamLanguage.define(({cs:lib.csharp,kt:lib.kotlin,kts:lib.kotlin,scala:lib.scala,dart:lib.dart,m:lib.objectiveC,mm:lib.objectiveCpp})[ext]);
    }
    default: return [];
  }
}
