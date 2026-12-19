import { contextBridge, ipcRenderer } from 'electron';
import type { HubClient } from '../src/shared/client.js';
import type { HubEvent, MeetingEvent } from '../src/shared/types.js';

const api: HubClient = {
  getMeta: () => ipcRenderer.invoke('hub:getMeta'),
  listProjects: () => ipcRenderer.invoke('hub:listProjects'),
  openProject: (dir) => ipcRenderer.invoke('hub:openProject', dir),
  pickFolder: () => ipcRenderer.invoke('hub:pickFolder'),
  createProject: (input) => ipcRenderer.invoke('hub:createProject', input),
  updateProject: (input) => ipcRenderer.invoke('hub:updateProject', input),
  deleteProject: (dir, moveToTrash) => ipcRenderer.invoke('hub:deleteProject', dir, moveToTrash),
  detectAgents: (ping) => ipcRenderer.invoke('hub:detectAgents', ping),
  getQuotas: (force?: boolean) => ipcRenderer.invoke('hub:getQuotas', force),
  listModels: () => ipcRenderer.invoke('hub:listModels'),
  launchInstall: (agent) => ipcRenderer.invoke('hub:launchInstall', agent),
  launchLogin: (agent) => ipcRenderer.invoke('hub:launchLogin', agent),
  chat: (message, opts) => ipcRenderer.invoke('hub:chat', message, opts),
  resetSession: () => ipcRenderer.invoke('hub:resetSession'),
  executePlan: (plan, opts) => ipcRenderer.invoke('hub:executePlan', plan, opts),
  abortExecution: () => ipcRenderer.invoke('hub:abortExecution'),
  listRuns: (filterCwd) => ipcRenderer.invoke('hub:listRuns', filterCwd),
  getRunDetail: (runId) => ipcRenderer.invoke('hub:getRunDetail', runId),
  getConfig: (projectDir) => ipcRenderer.invoke('hub:getConfig', projectDir),
  saveConfig: (scope, data, projectDir) => ipcRenderer.invoke('hub:saveConfig', scope, data, projectDir),
  loadWorkspace: (projectDir) => ipcRenderer.invoke('hub:loadWorkspace', projectDir),
  saveWorkspace: (projectDir, data) => ipcRenderer.invoke('hub:saveWorkspace', projectDir, data),
  openPath: (target) => ipcRenderer.invoke('hub:openPath', target),
  onHubEvent: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, event: HubEvent) => cb(event);
    ipcRenderer.on('hub:event', listener);
    return () => ipcRenderer.removeListener('hub:event', listener);
  },
  onMeetingEvent: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, event: MeetingEvent) => cb(event);
    ipcRenderer.on('hub:meeting-event', listener);
    return () => ipcRenderer.removeListener('hub:meeting-event', listener);
  },
};

contextBridge.exposeInMainWorld('agentHub', api);
