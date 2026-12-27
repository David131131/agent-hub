type Packet = Record<string,unknown>;
const object = (v: unknown): v is Packet => !!v && typeof v==='object' && !Array.isArray(v);

// agy 1.6 prints an event stream distinct from its regular --output-format
// json response. Only unwrap official envelope positions, never arbitrary
// nested keys, step text, tool output, or an assistant-provided path.
export function agyImagePacket(frame: Packet): Packet | undefined {
  if (!Object.hasOwn(frame, 'event')) return frame;
  if (frame.type !== undefined) return;
  if (frame.event === 'init' && object(frame.init)) {
    return {type: 'init', conversation_id: frame.conversation_id, cwd:frame.init.cwd};
  }
  if (frame.event === 'result' && object(frame.result)) {
    return {...frame.result, type: 'result'};
  }
  if (frame.event === 'error') {
    return {type: 'error', error:frame.error, conversation_id:frame.conversation_id};
  }
}
