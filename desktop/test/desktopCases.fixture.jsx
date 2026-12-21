import { createRoot } from 'react-dom/client';
import { useState, useRef, useEffect } from 'react';
import { SavedCases } from '../src/components/desktopChecks/SavedCases';

const steps = [
  { action: 'window', shot: 'private', capture: true },
  { action: 'tab', target: '账单' },
  { action: 'search', expected: '测试记录' },
];
const items = new Map();
const calls = [];
const loads = [];
const client = {
  async desktopCases(dir, change) {
    if (dir === 'slow')
      return new Promise((resolve) => {
        window.deliver = () => resolve([{ name: '旧项目', steps, updatedAt: 1 }]);
      });
    if (change) {
      calls.push(change);
      items.set(dir, change.remove ? [] : [{ name: change.name, steps: change.steps, updatedAt: calls.length }]);
    }
    return items.get(dir) || [];
  },
};
const field = () => document.querySelector('[aria-label="用例名称"]');
Object.assign(window, {
  calls,
  loads,
  field,
  button: (label) =>
    [...document.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') || b.innerText.trim()) === label,
    ),
  typeName: (name) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field(), name);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  },
});
function Fixture() {
  const ref = useRef(null);
  const [dir, change] = useState('a');
  const [disabled, disable] = useState(false);
  useEffect(() => {
    Object.assign(window, { change, disable });
    ref.current.showModal();
  }, []);
  return (
    <dialog ref={ref} className="m-auto bg-surface text-ink p-4 w-[720px] rounded-2xl">
      <SavedCases dir={dir} client={client} steps={steps} disabled={disabled} onLoad={(data) => loads.push(data)} />
    </dialog>
  );
}
createRoot(document.getElementById('root')).render(<Fixture />);
