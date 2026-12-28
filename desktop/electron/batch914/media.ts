import { guardedReader } from './closedHelp.js';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents } from 'electron';
import type { Check } from '../../../src/core/verification.js';
import type { BrowserProbe } from '../checks/contract.js';
import { playerButton } from './results.js';
import type { Interactions } from '../validation915/index.js';
import { intercepted } from '../validation915/occlusion.js';

const name = '页面验收 · 播放';
const skipped = (detail: string): Check => ({ name, state: 'skipped', detail });
const uncertain = '未取得完整的播放、暂停与声音活动证据。';

// Run in a separate world. Return no URLs, script variables, track titles,
// element text, file names or microphone data. Never unmute any output.
function readMedia(closedHelp: boolean) {
  const elements = document.querySelectorAll('audio,video');
  const one = elements.length === 1 ? elements[0] as HTMLMediaElement : undefined;
  return {
    count: elements.length,
    paused: one?.paused,
    time: one?.currentTime,
    interactive: (closedHelp || !document.querySelector('form')) &&
      !document.querySelector('input[type=file], [contenteditable=true], dialog[open]'),
  };
}
const media = (wc: WebContents): Promise<ReturnType<typeof readMedia>> =>
  wc.executeJavaScriptInIsolatedWorld(17414, [{ code: guardedReader(readMedia) + '()' }]);

export async function checkPlayer(wc: WebContents, probe: BrowserProbe, signal: AbortSignal,
  activity: () => Promise<number>, extra?: Interactions): Promise<Check | undefined> {
  const before = await media(wc);
  const page = await probe.observe();
  if (page.sensitive) return skipped('敏感页面未操作。');
  const play = playerButton(page.controls, false);
  if (!play && !before.count && !page.controls.some(c => /播放|^play$/i.test(c.name))) return;
  if (!play || !before.interactive || before.count > 1 || before.paused === false || wc.isCurrentlyAudible())
    return skipped(uncertain);

  let audible = false;
  const notice = (e: Electron.Event<Electron.WebContentsAudioStateChangedEventParams>) => { audible ||= e.audible; };
  wc.on('audio-state-changed', notice);
  try {
    signal.throwIfAborted();
    const idle = await activity();
    if (!wc.isAudioMuted() || idle === 2) return skipped(uncertain);
    if (extra) {
      const blocked = await intercepted(wc, signal);
      if (blocked) return blocked;
    }
    await probe.perform({ type: 'click', id: play });
    await delay(120, undefined, { signal });
    let first = await activity();
    await delay(200, undefined, { signal });
    let second = await activity();
    // Buffer preparation can outlast the first two samples. Observe the
    // original click only, for at most another 1.28 s. Require consecutive
    // live samples and never retry an untrusted signal or a control.
    if (!before.count && (first !== 2 || second !== 2)) {
      const listening = AbortSignal.any([signal, probe.signal]);
      for (let n = 0; n < 8 && first >= 0 && second >= 0 && (first !== 2 || second !== 2); n++) {
        await delay(160, undefined, { signal: listening });
        if (wc.isDestroyed() || !wc.isAudioMuted()) return skipped(uncertain);
        first = second;
        second = await activity();
      }
    }
    if (extra && first === 2 && second === 2) await extra.audio();
    if (extra && !await extra.ready()) return skipped(uncertain);
    const controls = await probe.observe();
    const pause = playerButton(controls.controls, true);
    // A volume/mute probe may have already silenced the page. Require fresh
    // playback evidence after those controls and directly before Pause.
    const current = await media(wc);
    if (!pause || controls.sensitive || !current.interactive || !wc.isAudioMuted()) return skipped(uncertain);
    const active = wc.isCurrentlyAudible();
    const sampled = first === 2 && second === 2;
    const playingAtPause = sampled && await activity() === 2;
    signal.throwIfAborted();
    if (probe.signal.aborted || !wc.isAudioMuted()) return skipped(uncertain);
    await probe.perform({ type: 'click', id: pause });
    if (sampled && !playingAtPause) return skipped(uncertain);
    await delay(150, undefined, { signal });
    let ending = await activity();
    // A player may ramp its output down before suspending the audio clock.
    // Observe the same pause, still muted, for up to 800 ms more. Require
    // two separate quiet samples; a label change alone is never sufficient.
    for (let i = 0; i < 5 && ending === 2 && first === 2 && second === 2; i++) {
      if (probe.signal.aborted || !wc.isAudioMuted()) return skipped(uncertain);
      await delay(160, undefined, { signal });
      ending = await activity();
    }
    await delay(180, undefined, { signal });
    const ended = await activity();
    for (let i = 0; i < 12 && wc.isCurrentlyAudible(); i++) await delay(80, undefined, { signal });
    const after = await media(wc);
    const advanced = before.count === 1 && current.paused === false && after.paused === true &&
      typeof before.time === 'number' && typeof current.time === 'number' && current.time > before.time;
    const stopped = (audible || active) && !wc.isCurrentlyAudible();
    const restored = await probe.observe();
    if (!after.interactive || restored.sensitive || !wc.isAudioMuted()) return skipped(uncertain);
    if (idle >= 0 && playingAtPause && ending === 1 && ended === 1 &&
        playerButton(restored.controls, false))
      return { name, state: 'passed', detail: '页面已静音。播放时检测到音频信号，暂停后信号消失，未验证听感。' };
    if (advanced && !stopped) return skipped('已观察到媒体时间推进并暂停，未核实声音活动。');
    if (!stopped || !advanced || !playerButton(restored.controls, false))
      return skipped(uncertain);
    return { name, state: 'passed', detail: '静音窗口中观察到播放后的音频活动与暂停后的停止，未验证听感。' };
  } catch {
    signal.throwIfAborted();
    return skipped(uncertain);
  } finally {
    wc.off('audio-state-changed', notice);
  }
}
