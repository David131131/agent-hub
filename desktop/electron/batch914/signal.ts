import type { WebContents } from 'electron';

// Serialized once via the local debugger BEFORE any page scripts. No preload,
// IPC, Node, media devices, file access, recording or external requests.
// An isolated world cannot observe connections made in the document world.
// Keep all handles lexical, including the native operations used for evidence.
function monitor(key: string) {
  if (typeof AudioContext !== 'function') return;
  const apply = Reflect.apply;
  const descriptor = Object.getOwnPropertyDescriptor;
  const proto = AudioNode.prototype;
  const connect = proto.connect, disconnect = proto.disconnect;
  const contextOf = descriptor(proto, 'context')!.get!;
  const outputOf = descriptor(BaseAudioContext.prototype, 'destination')!.get!;
  const stateOf = descriptor(BaseAudioContext.prototype, 'state')!.get!;
  const realtime = descriptor(AudioContext.prototype, 'baseLatency')!.get!;
  const offlineLength = typeof OfflineAudioContext === 'function'
    ? descriptor(OfflineAudioContext.prototype, 'length')?.get : undefined;
  const analyser = BaseAudioContext.prototype.createAnalyser;
  const read = AnalyserNode.prototype.getFloatTimeDomainData;
  const buffer = new Float32Array(2048);
  const taps = Object.create(null) as Record<number, {
    node: AudioNode; ctx: AudioContext; meter: AnalyserNode; attached: boolean;
  }>;
  let n = 0, uncertain = false;
  function add(this: AudioNode, ...args: unknown[]) {
    const result = apply(connect, this, args);
    try {
      const ctx = apply(contextOf, this, []);
      if (args[0] !== apply(outputOf, ctx, [])) return result;
      // A song can be synthesized offline before being routed to the
      // speakers. A genuine offline graph is neither audible nor a reason
      // to discard evidence from a different, realtime graph. Use captured
      // native getters for both brand checks. Unknown contexts fail closed.
      try { apply(realtime, ctx, []); }
      catch (error) {
        if (!offlineLength) throw error;
        apply(offlineLength, ctx, []);
        return result;
      }
      if (n >= 16 || (args[1] ?? 0) !== 0 || (args[2] ?? 0) !== 0) uncertain = true;
      else {
        const meter = apply(analyser, ctx, []);
        apply(connect, this, [meter]); // A parallel read-only tap, no output.
        taps[n++] = { node: this, ctx, meter, attached: true };
      }
    } catch { uncertain = true; }
    return result;
  }
  function remove(this: AudioNode, ...args: unknown[]) {
    const result = apply(disconnect, this, args);
    try {
      for (let i = 0; i < n; i++) {
        const t = taps[i];
        if (t.node !== this || !t.attached) continue;
        if (args.length === 0 || args[0] === 0) t.attached = false;
        else if (args[0] === apply(outputOf, t.ctx, [])) {
          apply(disconnect, this, [t.meter]);
          t.attached = false;
        } else if (typeof args[0] !== 'object') uncertain = true;
      }
    } catch { uncertain = true; }
    return result;
  }
  Object.defineProperty(proto, 'connect', { value: add });
  Object.defineProperty(proto, 'disconnect', { value: remove });
  Object.defineProperty(globalThis, key, {
    configurable: false, writable: false, enumerable: false,
    value: () => {
      if (uncertain || descriptor(proto, 'connect')?.value !== add || descriptor(proto, 'disconnect')?.value !== remove)
        return -1;
      let active = false;
      for (let i = 0; i < n; i++) {
        const t = taps[i];
        if (!t.attached || apply(stateOf, t.ctx, []) !== 'running') continue;
        apply(read, t.meter, [buffer]);
        // Compare mean square to RMS 0.0001 squared. The temporary slice
        // never crosses worlds and is cleared as each sample is consumed.
        let sum = 0;
        for (let j = 0; j < 2048; j++) {
          sum += buffer[j] * buffer[j];
          buffer[j] = 0;
        }
        if (!(sum >= 0 && sum < Infinity)) return -1;
        if (sum > 2048e-8) active = true;
      }
      return active ? 2 : n ? 1 : 0;
    },
  });
}

export async function installMonitor(wc: WebContents, key: string) {
  await wc.debugger.sendCommand('Page.enable');
  await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
    source: '(' + monitor.toString() + ')(' + JSON.stringify(key) + ')',
  });
  return async (): Promise<number> => {
    // Top-level 'this' cannot be replaced by a page assigning window.globalThis.
    const { result, exceptionDetails } = await wc.debugger.sendCommand('Runtime.evaluate', {
      expression: 'this[' + JSON.stringify(key) + ']()', silent: true, returnByValue: true,
    });
    return !exceptionDetails && result?.type === 'number' && [0, 1, 2].includes(result.value) ? result.value : -1;
  };
}
