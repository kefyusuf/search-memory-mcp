import assert from "node:assert/strict";

// Test-only transport latency: the real read-only handler completes first.
export class ResponseGate {
  constructor({ emit, onHold, delayMs, schedule = setTimeout, cancelSchedule = clearTimeout }) {
    assert(Number.isSafeInteger(delayMs) && delayMs >= 100 && delayMs <= 60000);
    Object.assign(this, { emit, onHold, delayMs, schedule, cancelSchedule });
    this.requests = new Map();
    this.queue = [];
    this.used = false;
    this.closed = false;
  }
  client(message) {
    if (message.id !== undefined) this.requests.set(message.id, message);
    if (message.method === "notifications/cancelled" && message.params?.requestId === this.heldId) {
      this.queue = this.queue.filter((line) => JSON.parse(line).id !== this.heldId);
      this.flush();
    }
  }
  server(line) {
    if (this.closed) return;
    const message = JSON.parse(line);
    const request = this.requests.get(message.id);
    this.requests.delete(message.id);
    if (!this.used && request?.method === "tools/call" && request.params?.name === "server_status") {
      this.used = true;
      this.heldId = message.id;
      this.timer = this.schedule(() => this.flush(), this.delayMs);
      this.onHold(message.id);
    }
    if (this.heldId !== undefined) this.queue.push(line);
    else this.emit(line);
  }
  flush() {
    this.cancelSchedule(this.timer);
    this.heldId = undefined;
    const lines = this.queue.splice(0);
    if (!this.closed) for (const line of lines) this.emit(line);
  }
  close() {
    this.closed = true;
    this.cancelSchedule(this.timer);
    return this.queue.splice(0).length;
  }
}
