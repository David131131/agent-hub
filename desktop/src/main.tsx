import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { languageOf, setLanguage } from './i18n';
import { applyWorkspacePreferences } from './workspaceMode';
import { getHubClient } from './services';
import './styles/index.css';

async function boot() {
  const client = getHubClient();
  void client.performanceSettings?.({type:'settings'}).then(applyWorkspacePreferences).catch(()=>{});
  const status = await client.desktop?.('status').catch(() => undefined);
  let saved = status?.language;
  if (!client.desktop) {
    try { saved = languageOf(localStorage.getItem('agent-hub-language')); } catch { /* storage unavailable */ }
  }
  setLanguage(languageOf(saved));
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App desktopStatus={status} />
    </StrictMode>,
  );
}
void boot();
