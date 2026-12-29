import { contextBridge, ipcRenderer } from 'electron';
import type { HubClient } from '../src/shared/client.js';
import type { WorkspaceUpdate } from '../src/shared/types.js';

import type { UpdateState } from '../src/shared/updates.js';

ipcRenderer.on('hub:fullscreen', (_event, enabled: boolean) => {
  document.documentElement.toggleAttribute('data-fullscreen', enabled);
});

// A result row also contains presentation metadata. Send only its versioned reference.
function artifactRef({
  dir,
  runId,
  conversationId,
  name,
  source,
  assetId,
  revision,
}: import('../src/shared/artifacts.js').ArtifactRef) {
  return { dir, runId, conversationId, name, source, assetId, revision };
}
const api: HubClient = {
  connectionAction: (id, action, key) => ipcRenderer.invoke('hub:connectionAction', id, action, key),
  connectionProgress: id => ipcRenderer.invoke('hub:connectionProgress', id),
  onConnectionChange: fn => {
    const listener = (_e: Electron.IpcRendererEvent, id: import('../src/shared/types.js').ProviderId, disabled: boolean) => fn(id, disabled);
    ipcRenderer.on('hub:connectionChange', listener);
    return () => ipcRenderer.removeListener('hub:connectionChange', listener);
  },
  currentWork: () => ipcRenderer.invoke('hub:currentWork'),
  goalInbox: action => ipcRenderer.invoke('hub:goalInbox',action),
  onGoalInbox: fn => {
    const listener=(_:Electron.IpcRendererEvent,state:import('../src/shared/goals.js').GoalInboxState)=>fn(state);
    ipcRenderer.on('hub:goalInboxChanged',listener);
    return ()=>ipcRenderer.removeListener('hub:goalInboxChanged',listener);
  },
  onOpenGoal: fn => {
    const listener=(_:Electron.IpcRendererEvent,notice:import('../src/shared/goals.js').GoalNotice)=>fn(notice);
    ipcRenderer.on('hub:openGoal',listener);
    return ()=>ipcRenderer.removeListener('hub:openGoal',listener);
  },
  coordinate: (dir,cid,mid,command)=>ipcRenderer.invoke('hub:coordinate',dir,cid,mid,command),
  workSessions: (dir,command)=>ipcRenderer.invoke('hub:workSessions',dir,command),
  onWorkSessions: fn=>{
    const listener=(_e:Electron.IpcRendererEvent,dir:string,progress?:import('../src/shared/workSessions.js').WorkProgress)=>fn(dir,progress);
    ipcRenderer.on('hub:workChanged',listener);
    return ()=>ipcRenderer.removeListener('hub:workChanged',listener);
  },
  consultations: (dir, command) => ipcRenderer.invoke('hub:consultations',dir,command),
  leadDraft: (dir,cid,value) => ipcRenderer.invoke('hub:leadDraft',dir,cid,value),
  onConsultations: fn => {
    const listener = (_event:Electron.IpcRendererEvent, dir:string) => fn(dir);
    ipcRenderer.on('hub:consultationsChanged',listener);
    return () => ipcRenderer.removeListener('hub:consultationsChanged',listener);
  },
  listArtifacts: query=>ipcRenderer.invoke('hub:listArtifacts',query),
  artifactAttachment: item=>ipcRenderer.invoke('hub:artifactAttachment',artifactRef(item)),
  getArtifact: item=>ipcRenderer.invoke('hub:getArtifact',artifactRef(item)),
  exportArtifacts: options=>ipcRenderer.invoke('hub:exportArtifacts',{...options, items:options.items.map(artifactRef)}),
  artifactSnapshots: dir=>ipcRenderer.invoke('hub:artifactSnapshots',dir),
  manageSnapshot: (dir,id,action)=>ipcRenderer.invoke('hub:manageSnapshot',dir,id,action),
  startBrowserCheck: request => ipcRenderer.invoke('hub:startBrowserCheck', request),
  browserReplay: (dir, change) => ipcRenderer.invoke('hub:browserReplay', dir, change),
  browserCheckStatus: id => ipcRenderer.invoke('hub:browserCheckStatus', id),
  controlBrowserCheck: (id, command) => ipcRenderer.invoke('hub:controlBrowserCheck', id, command),
  browserCheckShot: (id, shot) => ipcRenderer.invoke('hub:browserCheckShot', id, shot),
  latestBrowserCheck: source => ipcRenderer.invoke('hub:latestBrowserCheck', source),
  startDesktopCheck: request => ipcRenderer.invoke('hub:startDesktopCheck', request),
  desktopCheckStatus: id => ipcRenderer.invoke('hub:desktopCheckStatus', id),
  controlDesktopCheck: (id, command) => ipcRenderer.invoke('hub:controlDesktopCheck', id, command),
  desktopCheckShot: (id, shot) => ipcRenderer.invoke('hub:desktopCheckShot', id, shot),
  desktopCheckHistory: source => ipcRenderer.invoke('hub:desktopCheckHistory', source),
  desktopCases: (dir, change) => ipcRenderer.invoke('hub:desktopCases', dir, change),
  prepareDesktopRepair: request => ipcRenderer.invoke('hub:prepareDesktopRepair', request),
  startDesktopRepair: request => ipcRenderer.invoke('hub:startDesktopRepair', request),
  desktopRepairs: scope => ipcRenderer.invoke('hub:desktopRepairs', scope),
  replayDesktopRepair: (scope,id,failedOnly) => ipcRenderer.invoke('hub:replayDesktopRepair', scope, id, failedOnly),
  controlDesktopRepair: (scope,id,command) => ipcRenderer.invoke('hub:controlDesktopRepair', scope, id, command),
  desktopCheckPlan: (source, save) => ipcRenderer.invoke('hub:desktopCheckPlan', source, save),
  detectRuntime: source=>ipcRenderer.invoke('hub:detectRuntime',source),
  startRuntime: request=>ipcRenderer.invoke('hub:startRuntime',request),
  getRuntimeStatus: id=>ipcRenderer.invoke('hub:getRuntimeStatus',id),
  stopRuntime: id=>ipcRenderer.invoke('hub:stopRuntime',id),
  showRuntime: (id,token,bounds,docs)=>ipcRenderer.invoke('hub:showRuntime',id,token,bounds,docs),
  desktop: command => ipcRenderer.invoke('hub:desktop',command),
  onDesktopStatus: fn => {
    const listener = (_event: Electron.IpcRendererEvent, value: import('../src/shared/desktop.js').DesktopStatus) => fn(value);
    ipcRenderer.on('hub:desktopStatus', listener);
    return () => ipcRenderer.removeListener('hub:desktopStatus', listener);
  },
  onProgress: fn => {
    const listener = (_event: Electron.IpcRendererEvent, update: import('../src/shared/desktop.js').ProgressUpdate) => fn(update);
    ipcRenderer.on('hub:progress', listener);
    return () => ipcRenderer.removeListener('hub:progress', listener);
  },
  appUpdate: (action) => ipcRenderer.invoke('hub:appUpdate', action),
  onUpdateState: (fn) => {
    const listener = (_event: Electron.IpcRendererEvent, state: UpdateState) => fn(state);
    ipcRenderer.on('hub:updateState', listener);
    return () => ipcRenderer.removeListener('hub:updateState', listener);
  },
  changeList: (id, task) => ipcRenderer.invoke('hub:changeList', id, task),
  filePatch: (id, file, task) => ipcRenderer.invoke('hub:filePatch', id, file, task),
  reviewRecovery: id => ipcRenderer.invoke('hub:reviewRecovery', id),
  decideReview: (id, head, action) => ipcRenderer.invoke('hub:decideReview', id, head, action),
  projectPreviews:source=>ipcRenderer.invoke('hub:projectPreviews',source),
  projectMedia:(source,name)=>ipcRenderer.invoke('hub:projectMedia',source,name),
  startDevPage: request => ipcRenderer.invoke('hub:startDevPage', request),
  devPageStatus: token => ipcRenderer.invoke('hub:devPageStatus', token),
  capturePage: token => ipcRenderer.invoke('hub:capturePage', token),
  openPage:req=>ipcRenderer.invoke('hub:openPage',req),
  resizePage:(token,bounds)=>ipcRenderer.invoke('hub:resizePage',token,bounds),
  closePage:token=>ipcRenderer.invoke('hub:closePage',token),
  savePage:token=>ipcRenderer.invoke('hub:savePage',token),
  onPageExit:fn=>{
    const listener=(_e:Electron.IpcRendererEvent,token:string,error:string)=>fn(token,error);
    ipcRenderer.on('hub:pageExit',listener);
    return ()=>ipcRenderer.removeListener('hub:pageExit',listener);
  },
  previewFile: (id, file) => ipcRenderer.invoke('hub:previewFile', id, file),
  editResult: (id,file)=>ipcRenderer.invoke('hub:editResult',id,file),
  resultFolder: id=>ipcRenderer.invoke('hub:resultFolder',id),
  testAgent: (agent,dir)=>ipcRenderer.invoke('hub:testAgent',agent,dir),
  takeNotification: ()=>ipcRenderer.invoke('hub:takeNotification'),
  onNotification: fn=>{
    const listener=()=>fn();
    ipcRenderer.on('hub:notification',listener);
    return ()=>ipcRenderer.removeListener('hub:notification',listener);
  },
  revealFile: (id, file) => ipcRenderer.invoke('hub:revealFile', id, file),
  getConnections: () => ipcRenderer.invoke('hub:getConnections'),
  saveApi: (form) => ipcRenderer.invoke('hub:saveApi', form),
  localAction: (action) => ipcRenderer.invoke('hub:localAction', action),
  getMemory: (dir) => ipcRenderer.invoke('hub:getMemory', dir),
  changeMemory: (dir, change) => ipcRenderer.invoke('hub:changeMemory', dir, change),
  getStorage: (dir, days) => ipcRenderer.invoke('hub:getStorage', dir, days),
  cleanStorage: (dir, days, ids) => ipcRenderer.invoke('hub:cleanStorage', dir, days, ids),
  onUsageChanged: fn => {
    const listener = (_event: Electron.IpcRendererEvent, dir: string) => fn(dir);
    ipcRenderer.on('hub:usageChanged', listener);
    return () => ipcRenderer.removeListener('hub:usageChanged', listener);
  },
  leadSkills: value => ipcRenderer.invoke('hub:leadSkills',value),
  getUsage: (dir, period) => ipcRenderer.invoke('hub:getUsage', dir, period),
  saveUsage: (dir, settings) => ipcRenderer.invoke('hub:saveUsage', dir, settings),
  setHubEngine: (dir, agent, enabled) => ipcRenderer.invoke('hub:setHubEngine', dir, agent, enabled),
  saveTeam: (dir, team, inherited) => ipcRenderer.invoke('hub:saveTeam', dir, team, inherited),
  windowsGit: (action) => ipcRenderer.invoke('hub:windowsGit', action),
  getMeta: () => ipcRenderer.invoke('hub:getMeta'),
  retryNode: () => ipcRenderer.invoke('hub:retryNode'),
  listProjects: () => ipcRenderer.invoke('hub:listProjects'),
  openingDraft: (dir,key) => ipcRenderer.invoke('hub:openingDraft', dir, key),
  projectIndex: () => ipcRenderer.invoke('hub:projectIndex'),
  onProjectReply: fn => {
    const listener = (_event: Electron.IpcRendererEvent, dir: string) => fn(dir);
    ipcRenderer.on('hub:projectReply', listener);
    return () => ipcRenderer.removeListener('hub:projectReply', listener);
  },
  ...(process.platform === 'darwin' ? {
    confirmProjectFolder: (dir:string,key:string) => ipcRenderer.invoke('hub:confirmProjectFolder',dir,key),
  } : {}),
  projectStatus: (dir,key) => ipcRenderer.invoke('hub:projectStatus', dir, key),
  projectOverview: () => ipcRenderer.invoke('hub:projectOverview'),
  projectEnvironment: source=>ipcRenderer.invoke('hub:projectEnvironment',source),
  repository: (source,command) => ipcRenderer.invoke('hub:repository',source,command),
  previewVisible: (token,visible) => ipcRenderer.invoke('hub:previewVisible',token,visible),
  onDebugChanged: fn=>{
    const listener=(_e:Electron.IpcRendererEvent, token:string)=>fn(token);
    ipcRenderer.on('hub:debugChanged',listener);
    return ()=>ipcRenderer.removeListener('hub:debugChanged',listener);
  },
  debugPage: (source,token,command) => ipcRenderer.invoke('hub:debugPage',source,token,command),
  terminal: command => ipcRenderer.invoke('hub:terminal',command),
  onTerminal: fn => {
    const listener = (_: Electron.IpcRendererEvent, value: import('../src/shared/development.js').TerminalEvent) => fn(value);
    ipcRenderer.on('hub:terminalOutput',listener);
    return () => ipcRenderer.removeListener('hub:terminalOutput',listener);
  },
  editor: command => ipcRenderer.invoke('hub:editor', command),
  cancelEditorSearch: ticket=>ipcRenderer.invoke('hub:cancelEditorSearch',ticket),
  onEditorProgress: fn=>{
    const listener=(_:Electron.IpcRendererEvent,value:import('../src/shared/editor.js').SearchProgress)=>fn(value);
    ipcRenderer.on('hub:editorProgress', listener);
    return ()=>ipcRenderer.removeListener('hub:editorProgress', listener);
  },
  editorRecovery: input => ipcRenderer.invoke('hub:editorRecovery',input),
  communityInfo: () => ipcRenderer.invoke('hub:communityInfo'),
  communityStorage: input => ipcRenderer.invoke('hub:communityStorage', input),
  communityOpen: link => ipcRenderer.invoke('hub:communityOpen', link),
  communityExport: text => ipcRenderer.invoke('hub:communityExport', text),
  performanceSettings: input => ipcRenderer.invoke('hub:performanceSettings',input),
  editorDirty: dirty => ipcRenderer.invoke('hub:editorDirty', dirty),
  workspaceSearch: query => ipcRenderer.invoke('hub:workspaceSearch', query),
  openProject: (dir, reuseOverview, key, teamFirst) => ipcRenderer.invoke('hub:openProject', dir, reuseOverview, key, teamFirst),
  reopenProject: (dir, reuse, key, known)=>ipcRenderer.invoke('hub:openProject',dir,reuse,key,true,known),
  completeAccounts: (dir, key) => ipcRenderer.invoke('hub:completeAccounts', dir, key),
  pickFolder: () => ipcRenderer.invoke('hub:pickFolder'),
  gitAvailable: () => ipcRenderer.invoke('hub:gitAvailable'),
  setupCheck: () => ipcRenderer.invoke('hub:setupCheck'),
  gitInstructions: () => ipcRenderer.invoke('hub:gitInstructions'),
  createStarter: () => ipcRenderer.invoke('hub:createStarter'),
  createProject: (input, team) => ipcRenderer.invoke('hub:createProject', input, team),
  updateProject: (input) => ipcRenderer.invoke('hub:updateProject', input),
  deleteProject: (dir, moveToTrash) => ipcRenderer.invoke('hub:deleteProject', dir, moveToTrash),
  detectAgents: (ping, dir) => ipcRenderer.invoke('hub:detectAgents', ping, dir),
  getRouting: (dir) => ipcRenderer.invoke('hub:getRouting', dir),
  getQuotas: (force, dir, providers) => ipcRenderer.invoke('hub:getQuotas', force, dir, providers),
  listModels: (dir) => ipcRenderer.invoke('hub:listModels', dir),
  launchInstall: (agent, dir) => ipcRenderer.invoke('hub:launchInstall', agent, dir),
  launchLogin: (agent, dir) => ipcRenderer.invoke('hub:launchLogin', agent, dir),
  listConversations: (dir, query) => ipcRenderer.invoke('hub:listConversations', dir, query),
  setPermissionMode: (dir, mode) => ipcRenderer.invoke('hub:setPermissionMode', dir, mode),
  helpRecipient:(dir,cid,id)=>ipcRenderer.invoke('hub:helpRecipient',dir,cid,id),
  respond:(dir,cid,input,confirmation)=>ipcRenderer.invoke('hub:respond',dir,cid,input,confirmation),
  direct: (dir, message, cid) => ipcRenderer.invoke('hub:direct', dir, message, cid),
  chat: (dir, message, reviseId, conversationId, media) =>
    ipcRenderer.invoke('hub:chat', dir, message, reviseId, conversationId, media),
  references: (dir, command) => ipcRenderer.invoke('hub:references', dir, command),
  recoverImagePlan: (dir,cid,mid,file) => ipcRenderer.invoke('hub:recoverImagePlan',dir,cid,mid,file),
  readAsset: (dir, cid, id) => ipcRenderer.invoke('hub:readAsset', dir, cid, id),
  saveAsset: (dir, cid, id) => ipcRenderer.invoke('hub:saveAsset', dir, cid, id),
  controlTask: (dir, cid, command) => ipcRenderer.invoke('hub:controlTask', dir, cid, command),
  executePlan: (dir, messageId, resumeId, retryId) =>
    ipcRenderer.invoke('hub:executePlan', dir, messageId, resumeId, retryId),
  workspaceAction: (dir, action) => ipcRenderer.invoke('hub:workspaceAction', dir, action),
  getOpenWorkspaces: dir => ipcRenderer.invoke('hub:getOpenWorkspaces',dir),
  onTranscript: fn=>{
    const listener=(_e:Electron.IpcRendererEvent, delta:import('../src/shared/transcript.js').TranscriptChange)=>fn(delta);
    ipcRenderer.on('hub:transcript',listener);
    return ()=>ipcRenderer.removeListener('hub:transcript',listener);
  },
  listRuns: (filterCwd) => ipcRenderer.invoke('hub:listRuns', filterCwd),
  readRunLog: (runId, name) => ipcRenderer.invoke('hub:readRunLog',runId,name),
  getRunDetail: (runId) => ipcRenderer.invoke('hub:getRunDetail', runId),
  reviewConfig: (dir,fingerprint)=>ipcRenderer.invoke('hub:reviewConfig',dir,fingerprint),
  getConfig: (projectDir) => ipcRenderer.invoke('hub:getConfig', projectDir),
  saveConfig: (scope, data, projectDir) => ipcRenderer.invoke('hub:saveConfig', scope, data, projectDir),
  openPath: (target) => ipcRenderer.invoke('hub:openPath', target),
  onWorkspace: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, update: WorkspaceUpdate) => cb(update);
    ipcRenderer.on('hub:workspace', listener);
    return () => ipcRenderer.removeListener('hub:workspace', listener);
  },
};

contextBridge.exposeInMainWorld('agentHub', api);
