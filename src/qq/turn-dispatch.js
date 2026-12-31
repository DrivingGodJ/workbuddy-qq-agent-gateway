import { prepareLiveConversationPrompt } from "./live-conversation.js";

// One logical QQ job owns both channel and thread, including the async first
// page, engine handshake and the one permitted recovery. Linked chats share IDs.
export class TurnDispatch {
  #threads = new Set();
  #channels = new Map();
  #closed = false;
  constructor(cancelled) { this.cancelled = cancelled; }
  get closed() { return this.#closed; }
  hasThread(id) { return this.#threads.has(String(id)); }

  interrupt(channel) {
    const controller = this.#channels.get(String(channel));
    if (!controller) return false;
    controller.abort(this.cancelled());
    return true;
  }

  close() {
    this.#closed = true;
    for (const channel of this.#channels.keys()) this.interrupt(channel);
  }

  #opening = new Map();

  async run(request, submit) {
    if (this.#closed) throw this.cancelled();
    const thread = String(request.threadId);
    const channel = String(request.groupId);
    if (this.#threads.has(thread) || this.#channels.has(channel))
      throw new Error("QQ target already has a running turn");
    this.#threads.add(thread);
    const controller = new AbortController();
    this.#channels.set(channel, controller);
    try {
      const prepared = request.prefetchQqMessages === false ? request : {
        ...request, prefetchQqMessages: false,
        prompt: await prepareLiveConversationPrompt(request.qqToolContext, request.prompt, controller.signal)
      };
      controller.signal.throwIfAborted();
      return await submit({ ...prepared, recoverySignal: controller.signal });
    } catch (error) {
      controller.signal.throwIfAborted();
      throw error;
    } finally {
      this.#opening.delete(thread);
      this.#threads.delete(thread);
      this.#channels.delete(channel);
    }
  }

  // The start acknowledgement and first events can arrive in a single pipe
  // read, before the awaiting client has registered its turn ID.
  begin(thread) { this.#opening.set(String(thread), []); }
  abort(thread) { this.#opening.delete(String(thread)); }
  defer(message) {
    if (!message.method) return false;
    const queue = this.#opening.get(String(message.params?.threadId));
    if (!queue) return false;
    queue.push(message);
    return true;
  }
  ready(active, deliver) {
    const messages = this.#opening.get(active.threadId);
    this.#opening.delete(active.threadId);
    for (const message of messages || []) {
      const id = message.params.turnId ?? message.params.turn?.id;
      if (id == null || String(id) === active.turnId) deliver(message);
    }
  }
}

export async function readMcpRequest(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 256_000) throw new Error("MCP request too large");
    chunks.push(chunk);
  }
  // Decode once. Network chunks can split a Chinese character or emoji.
  const body = Buffer.concat(chunks, bytes).toString("utf8");
  if (body.length > 64_000) throw new Error("MCP request too large");
  return JSON.parse(body);
}
