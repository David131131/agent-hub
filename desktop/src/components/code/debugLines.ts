import { Compartment } from '@codemirror/state';
import { Decoration, EditorView, GutterMarker, gutter } from '@codemirror/view';

export const debugLines = new Compartment();
export type LineMarkers = {
  enabled: boolean;
  points: { line: number; resolved: boolean }[];
  stopped?: number;
  toggle: (line: number) => void;
  hint: string;
};
class Dot extends GutterMarker {
  constructor(
    readonly className: string,
    readonly hint: string,
  ) {
    super();
  }
  eq(other: Dot) {
    return this.className === other.className && this.hint === other.hint;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'hub-stop-dot ' + this.className;
    el.title = this.hint;
    return el;
  }
}

export function markerExtension(opts?: LineMarkers) {
  if (!opts?.enabled) return [];
  const line = opts.stopped;
  const mark = Decoration.line({ class: 'hub-break-line' });
  return [
    gutter({
      class: 'hub-break-column',
      lineMarker(view, block) {
        const number = view.state.doc.lineAt(block.from).number;
        const bp = opts!.points.find((p) => p.line === number);
        return new Dot(
          (bp ? (bp.resolved ? 'solid' : 'pending') : '') + (line === number ? ' stopped' : ''),
          opts!.hint,
        );
      },
      domEventHandlers: {
        mousedown(view, block, event) {
          if ((event as MouseEvent).button !== 0) return false;
          event.preventDefault();
          opts!.toggle(view.state.doc.lineAt(block.from).number);
          return true;
        },
      },
    }),
    EditorView.decorations.compute(['doc'], (state) =>
      line && line > 0 && line <= state.doc.lines
        ? Decoration.set([mark.range(state.doc.line(line).from)])
        : Decoration.none,
    ),
  ];
}
