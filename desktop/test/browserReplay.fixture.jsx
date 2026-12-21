import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { ChecksPanel } from '../src/components/checks/ChecksPanel';

const client = window.checks;
const drafts = [];
function Example() {
  const [source, change] = useState({ dir: '/demo', token: 'before' });
  window.change = change;
  return (
    <div className="flex h-screen">
      <div className="flex-1" />
      <ChecksPanel
        source={{ dir: source.dir, runId: source.runId }}
        token={source.token}
        client={client}
        close={() => {}}
        onFeedback={async (draft) => {
          drafts.push(draft);
        }}
      />
    </div>
  );
}
const access = (sel) => document.querySelector(sel);
Object.assign(window, {
  drafts,
  access,
  btn: (name) => [...document.querySelectorAll('button')].find((button) => button.innerText.trim() === name),
  box: (text) =>
    [...document.querySelectorAll('label')].find((l) => l.innerText.includes(text))?.querySelector('input'),
  typeGoal: (text) => {
    const area = access('textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  },
});
createRoot(document.getElementById('root')).render(<Example />);
