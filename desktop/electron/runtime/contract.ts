import type { DesktopProbe } from '../desktopChecks/contract.js';
import type { RuntimeDetection, RuntimeRequest, RuntimeStatus } from '../../src/shared/runtime.js';
import type { PreviewSource } from '../../src/shared/previews.js';

export interface RuntimeContext {
  desktop?:boolean;
  root:string;
  host:'127.0.0.1';
  port:number;
  home:string;
  signal:AbortSignal;
}
export interface RuntimeLaunchPlan {
  executable:string;
  args:string[];
  cwd:string;
  env?:Record<string,string>;
  ready:'ipc'|'http'|'process'|'exit';
  path?:string;
  docsPath?:string;
  fingerprint:string;
  timeoutMs?:number;
  windowBridge?:boolean;
}
export interface RuntimeProvider {
  inspect(root:string): Promise<RuntimeDetection[]>;
  prepare(ctx:RuntimeContext, detection:RuntimeDetection): Promise<RuntimeLaunchPlan>;
}
export interface RuntimeOptions {
  providers:RuntimeProvider[];
  root:(source:PreviewSource)=>Promise<string>;
  permission:(source:PreviewSource)=>string|undefined;
  confirm:(target:RuntimeRequest, detection:RuntimeDetection, plan:RuntimeLaunchPlan)=>Promise<boolean>;
}
export interface RuntimeManagerApi {
  detect(source:PreviewSource):Promise<RuntimeDetection[]>;
  start(request:RuntimeRequest):Promise<RuntimeStatus>;
  status(id:string):RuntimeStatus;
  stop(id:string):Promise<void>;
  stopProject(dir:string):Promise<void>;
  dispose():void;
  windowProbe(id:string):DesktopProbe;
  webEndpoint(id:string, docs?:boolean):{url:string;port:number};
}
