import { app, Notification } from 'electron';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tr } from '../../src/i18n/index.js';
import { goalInboxStore, type InboxHooks } from './store.js';

export function createGoalInbox(hooks: InboxHooks) {
  const file=join(app.getPath('userData'),'goal-notifications.json');
  let saved;
  try { saved=JSON.parse(readFileSync(file,'utf8')); } catch { /* First start or unreadable preferences. */ }
  return goalInboxStore({
    ...hooks,
    save(state) {
      try {
        const tmp=file+'.tmp';
        writeFileSync(tmp,JSON.stringify(state),{ mode:0o600 });
        renameSync(tmp,file);
      } catch { console.warn('Goal notification preferences are only available for this session.'); }
    },
    notify(n,click) {
      try {
        if (Notification.isSupported()) {
          const popup=new Notification({
            title: n.kind==='review'?tr("Agent Hub · 等待审阅"):tr("Agent Hub · 需要你处理"),
            body:tr("打开持续开发目标查看详情。点击通知不会授权或执行操作。"),
          });
          popup.once('click',click);
          popup.show();
          return ()=>{
            popup.removeListener('click',click);
            try { popup.close(); } catch { /* Already closed by the OS. */ }
          };
        }
      } catch { /* Keep the item available in the in-app inbox. */ }
      return ()=>{};
    },
  },saved);
}
