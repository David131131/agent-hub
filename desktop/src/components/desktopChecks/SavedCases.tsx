import { tr } from '../../i18n/index.js';
import { useEffect, useState } from 'react';
import { ListChecks, Trash2 } from 'lucide-react';
import type { DesktopCase } from '../../shared/desktopChecks';
import {
  MAX_CASE_NAME,
  MAX_SAVED_CASES,
  validCaseName,
  type DesktopCasesClient,
  type DesktopCaseChange,
  type SavedCase,
} from '../../shared/desktopCases';
import { Button } from '../ui/Button';
import { Panel } from '../deliverables/Panel';
import { failureMessage } from '../deliverables/model';
import { planOf, validStep } from './model';

interface Props {
  dir: string;
  client: DesktopCasesClient;
  steps: DesktopCase[];
  disabled: boolean;
  onLoad: (steps: DesktopCase[]) => void;
}

export function SavedCases(props: Props) {
  if (!props.client.desktopCases) return null;
  // Remount on project change so even a delayed read cannot populate the next list.
  return <Launcher key={props.dir} {...props} />;
}

function Launcher(props: Props) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (props.disabled) setOpen(false);
  }, [props.disabled]);
  return (
    <>
      <Button size="sm" type="button" disabled={props.disabled} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <ListChecks size={14} />
        {tr("项目用例")}
      </Button>
      {open && !props.disabled && <CasePanel {...props} close={() => setOpen(false)} />}
    </>
  );
}

function CasePanel({ dir, client, steps, onLoad, close }: Props & { close: () => void }) {
  const [rows, setRows] = useState<SavedCase[]>();
  const [input, setInput] = useState('');
  const [pending, setPending] = useState<DesktopCaseChange>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const name = input.trim().normalize('NFC');
  const plan = planOf(steps);
  const existing = rows?.find((row) => row.name === name);
  const valid = steps.length > 0 && steps.every(validStep);

  useEffect(() => {
    let live = true;
    client.desktopCases!(dir).then(
      (data) => {
        if (live) setRows(data);
      },
      (cause) => {
        if (live) setError(failureMessage(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [dir, client]);

  async function apply(change: DesktopCaseChange) {
    setSaving(true);
    setPending(undefined);
    setNotice('');
    setError('');
    try {
      setRows(await client.desktopCases!(dir, change));
      setNotice(('remove' in change ? tr("已删除") : tr("已保存")) + '「' + change.name + '」');
      setInput('');
    } catch (cause) {
      setError(failureMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Panel title={tr("项目用例")} close={close}>
      <p className="text-xs leading-5 text-ink-secondary">
        {tr("仅在本机保存本项目的检查步骤，不含截图和授权。载入后可修改，需确认后才会开始验收。")}
      </p>
      {error && (
        <p role="alert" className="break-all text-xs text-err">
          {error}
        </p>
      )}
      {!rows ? (
        !error && <span role="status">{tr("正在读取用例…")}</span>
      ) : pending ? (
        <>
          <p className="break-all">
            {tr("确定")}{'remove' in pending ? tr("删除") : tr("用当前步骤覆盖")}「{pending.name}{tr("」吗？此操作无法撤销。")}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => setPending(undefined)}>
              {tr("取消")}
            </Button>
            <Button type="button" variant="danger" onClick={() => void apply(pending)}>
              {'remove' in pending ? tr("确认删除") : tr("确认覆盖")}
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <input
                className="min-w-0 flex-1 h-8 rounded-lg px-2 border border-line bg-surface placeholder:text-ink-muted"
                aria-label={tr("用例名称")}
                maxLength={MAX_CASE_NAME}
                value={input}
                autoComplete="off"
                disabled={saving}
                onChange={(e) => {
                  setInput(e.target.value);
                  setNotice('');
                }}
                placeholder={tr("用例名称，例如账单搜索")}
              />
              <Button
                type="button"
                disabled={saving || !valid || !validCaseName(name)}
                onClick={() =>
                  existing
                    ? setPending({ name, steps: plan, expectedUpdatedAt: existing.updatedAt })
                    : void apply({ name, steps: plan })
                }
              >
                {existing ? tr("覆盖用例") : tr("保存当前步骤")}
              </Button>
            </div>
            <p role="status" className="text-xs break-all text-ink-muted">
              {saving
                ? tr("正在保存…")
                : notice ||
                  (!valid
                    ? tr("请先补全当前步骤再保存。")
                    : input && !validCaseName(name)
                      ? tr("请使用可见的用例名称。")
                      : tr("已保存 ") + rows.length + ' / ' + MAX_SAVED_CASES)}
            </p>
          </div>
          {rows.length > 0 && (
            <ul className="overflow-y-auto max-h-60 divide-y divide-line">
              {rows.map((row) => (
                <li key={row.name} className="flex items-center gap-2 py-2">
                  <span className="flex-1 min-w-0 truncate" title={row.name}>
                    {row.name}
                  </span>
                  <span className="text-ink-muted text-xs">{row.steps.length}{tr(" 步")}</span>
                  <Button
                    size="sm"
                    type="button"
                    aria-label={tr("载入 ") + row.name}
                    disabled={saving}
                    onClick={() => {
                      close();
                      onLoad(planOf(row.steps));
                    }}
                  >
                    {tr("载入")}
                  </Button>
                  <Button
                    size="sm"
                    type="button"
                    variant="ghost"
                    aria-label={tr("删除 ") + row.name}
                    disabled={saving}
                    onClick={() => setPending({ name: row.name, remove: true, expectedUpdatedAt: row.updatedAt })}
                  >
                    <Trash2 size={14} />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Panel>
  );
}
