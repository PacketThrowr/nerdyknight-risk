import { EventEmitter } from "node:events";

// In-process notifications for the live stream: "something on the board
// changed" (clients refetch) and new feed events. One server process.
export type LiveMessage = { kind: "board" } | { kind: "event"; event: unknown };

export class LiveBus {
  private emitter = new EventEmitter();
  constructor() {
    this.emitter.setMaxListeners(1000);
  }
  publish(msg: LiveMessage) {
    this.emitter.emit("msg", msg);
  }
  subscribe(fn: (msg: LiveMessage) => void): () => void {
    this.emitter.on("msg", fn);
    return () => this.emitter.off("msg", fn);
  }
}
