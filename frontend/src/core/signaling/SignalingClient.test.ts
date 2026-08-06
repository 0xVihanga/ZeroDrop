import { describe, expect, it } from "vitest";

import { SignalingClient } from "./SignalingClient";

class MockSocket {
  readyState = 0;
  onopen: WebSocket["onopen"] = null;
  onmessage: WebSocket["onmessage"] = null;
  onerror: WebSocket["onerror"] = null;
  onclose: WebSocket["onclose"] = null;
  sent: string[] = [];
  closeCode: number | undefined;

  send(data: string) { this.sent.push(data); }
  close(code?: number) { this.closeCode = code; this.readyState = 3; }
  open() {
    this.readyState = 1;
    this.onopen?.call(this as unknown as WebSocket, new Event("open"));
  }
}

describe("SignalingClient ownership", () => {
  it("deduplicates active connection and join attempts", async () => {
    const sockets: MockSocket[] = [];
    const client = new SignalingClient({ webSocketFactory: () => {
      const socket = new MockSocket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    } });
    const first = client.connect("ws://test/ws");
    const second = client.connect("ws://test/ws");
    expect(sockets).toHaveLength(1);
    sockets[0].open();
    await Promise.all([first, second]);
    client.join("room", "peer");
    client.join("room", "peer");
    expect(sockets[0].sent).toHaveLength(1);
    expect(JSON.parse(sockets[0].sent[0])).toEqual({ type: "join", payload: { roomId: "room", peerId: "peer" } });
  });

  it("prevents a stale callback from reporting an error after disconnect", async () => {
    const socket = new MockSocket();
    const client = new SignalingClient({ webSocketFactory: () => socket as unknown as WebSocket });
    const errors: string[] = [];
    client.subscribeToErrors((error) => errors.push(error.code));
    const connecting = client.connect("ws://test/ws");
    socket.open();
    await connecting;
    const staleError = socket.onerror;
    client.disconnect();
    staleError?.call(socket as unknown as WebSocket, new Event("error"));
    expect(errors).toEqual([]);
    expect(socket.closeCode).toBe(1000);
  });
});
