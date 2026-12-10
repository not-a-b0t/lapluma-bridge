import { EventEmitter } from 'node:events';

// The SDK retries on close, but a failed opening can emit only error.
export function boundedOneBotSocket(Native = globalThis.WebSocket, openingMs = 12_000) {
  return class extends EventEmitter {
    #socket;
    #done = false;
    #timer;
    constructor(url, protocols) {
      super();
      try {
        const socket = this.#socket = new Native(url, protocols);
        socket.binaryType = 'arraybuffer';
        socket.addEventListener('open', () => {
          if (this.#done) return;
          clearTimeout(this.#timer);
          this.#timer = undefined;
          this.emit('open');
        });
        socket.addEventListener('message', event => { if (!this.#done) this.emit('message', event); });
        socket.addEventListener('error', event => {
          if (this.#done) return;
          if (this.#timer) this.#finish(1006, 'handshake error', true);
          else if (this.listenerCount('error')) this.emit('error', event);
        });
        socket.addEventListener('close', event => this.#finish(event.code, event.reason));
        this.#timer = setTimeout(() => this.#finish(1006, 'handshake timeout', true), openingMs);
      } catch {
        queueMicrotask(() => this.#finish(1006, 'socket startup failure', true));
      }
    }
    get readyState() { return this.#done ? 3 : this.#socket?.readyState ?? 0; }
    send(value) { this.#socket.send(value); }
    close(code = 1000, reason = '') { this.#finish(code, reason, true); }
    #finish(code, reason, closeNative = false) {
      if (this.#done) return;
      this.#done = true;
      clearTimeout(this.#timer);
      if (closeNative) { try { this.#socket?.close(code === 1006 ? undefined : code, code === 1006 ? undefined : reason); } catch {} }
      this.emit('close', {code, reason});
    }
  };
}
