import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter,
  highlightSpecialChars, keymap, lineNumbers, rectangularSelection,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import {
  bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, syntaxHighlighting,
} from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { parser } from './languages';

const color = HighlightStyle.define([
  {tag:[tags.keyword, tags.modifier, tags.operatorKeyword, tags.controlKeyword], color:'var(--code-keyword)'},
  {tag:[tags.string, tags.regexp, tags.special(tags.string), tags.url], color:'var(--code-string)'},
  {tag:[tags.function(tags.variableName), tags.function(tags.propertyName), tags.attributeName], color:'var(--code-call)'},
  {tag:[tags.typeName, tags.className, tags.tagName, tags.heading, tags.namespace], color:'var(--code-type)'},
  {tag:[tags.number, tags.bool, tags.null, tags.atom, tags.constant(tags.name)], color:'var(--code-value)'},
  {tag:[tags.comment, tags.meta, tags.processingInstruction], color:'var(--text-muted)', fontStyle:'italic'},
  {tag:tags.link, textDecoration:'underline'},
  {tag:tags.strong,fontWeight:'bold'},
  {tag:tags.emphasis,fontStyle:'italic'},
  {tag:tags.strikethrough,textDecoration:'line-through'},
]);
const chinese = EditorState.phrases.of({
  Find:'查找', Replace:'替换', next:'下一个', previous:'上一个', all:'全部选择', close:'关闭',
  'match case':'区分大小写', 'by word':'全词匹配', regexp:'正则', replace:'替换', 'replace all':'全部替换',
  'Go to line':'跳转到行', go:'跳转', 'current match':'当前匹配', 'on line':'所在行',
  'folded code':'折叠的代码', unfold:'展开', 'Fold line':'折叠行', 'Unfold line':'展开行',
  'Control character':'控制字符', 'replaced $ matches':'已替换 $ 处', 'replaced match on line $':'已替换第 $ 行',
});
export const bindings = new Compartment();
const syntax = new Compartment();
export function decorations(zh: boolean, update: Extension) {
  return [zh ? chinese : [], update];
}
export function codeExtensions(path: string, readOnly: boolean, compare: boolean, dynamic: Extension): Extension {
  return [
    EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
    EditorView.contentAttributes.of({
      'aria-label':path, 'aria-readonly':String(readOnly), 'aria-multiline':'true',
      'autocapitalize':'off', autocorrect:'off', spellcheck:'false', tabindex:'0',
    }),
    EditorState.tabSize.of(2), lineNumbers(), highlightSpecialChars(), drawSelection(),
    syntax.of([]), syntaxHighlighting(color), bracketMatching(), search({top:true}), highlightSelectionMatches(),
    compare ? EditorView.lineWrapping : [foldGutter(),highlightActiveLine(),highlightActiveLineGutter()],
    readOnly ? [] : [history(),closeBrackets(),indentOnInput(),dropCursor(),rectangularSelection()],
    keymap.of([
      ...(readOnly ? [] : [...closeBracketsKeymap,...historyKeymap,indentWithTab]),
      ...defaultKeymap,...searchKeymap,...(compare ? [] : foldKeymap),
    ]), bindings.of(dynamic),
  ];
}
export function loadSyntax(path: string, views: EditorView[]) {
  let live = true;
  // Don't make large generated files wait for parsing.
  if (views.every(v=>v.state.doc.length <= 512 * 1024 && v.state.doc.lines < 25000)) {
    void parser(path).then(extension => {
      if (live) for (const view of views) view.dispatch({effects:syntax.reconfigure(extension)});
    }).catch(() => { /* text, selection and saving still work without a parser */ });
  }
  return () => { live = false; };
}
