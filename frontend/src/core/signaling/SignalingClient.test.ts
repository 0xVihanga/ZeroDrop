import { afterEach, describe, expect, it, vi } from "vitest";

import { SignalingClient, validateSignalingUrl } from "./SignalingClient";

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
  fail(code = 1006) {
    this.readyState = 3;
    this.onclose?.call(this as unknown as WebSocket, { code } as CloseEvent);
  }
}

afterEach(() => vi.useRealTimers());

describe("SignalingClient ownership", () => {
  it("rejects insecure signaling from an HTTPS page without trying a fallback", () => {
    expect(() => validateSignalingUrl("ws://signal.example/ws", "https:"))
      .toThrow(/mixed content/i);
    expect(validateSignalingUrl("wss://signal.example/ws", "https:").protocol).toBe("wss:");
  });

  it("rejects non-WebSocket URLs and embedded credentials", () => {
    expect(() => validateSignalingUrl("https://signal.example/ws", "https:"))
      .toThrow(/ws:\/\/ or wss:\/\//i);
    expect(() => validateSignalingUrl("wss://user:secret@signal.example/ws", "https:"))
      .toThrow(/credentials/i);
  });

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

  it("reconnects after an abnormal close and rejoins once with the same room policy", async () => {
    vi.useFakeTimers();
    const sockets: MockSocket[] = [];
    const client = new SignalingClient({
      reconnectBaseDelayMs: 25,
      webSocketFactory: () => {
        const socket = new MockSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    });
    const connecting = client.connect("ws://test/ws");
    sockets[0].open();
    await connecting;
    client.join("room", "peer", { expiresAt: 4_000_000_000_000, oneTime: true });

    sockets[0].fail();
    await vi.advanceTimersByTimeAsync(25);
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    await vi.runAllTimersAsync();

    expect(sockets[1].sent.map((message) => JSON.parse(message))).toEqual([{
      type: "join",
      payload: { roomId: "room", peerId: "peer", expiresAt: 4_000_000_000_000, oneTime: true },
    }]);
    expect(client.getState()).toBe("joined");
  });
});
