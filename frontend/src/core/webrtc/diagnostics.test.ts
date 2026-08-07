import { describe, expect, it } from "vitest";

import { safeCandidateType, safeSelectedCandidateTypes, summarizeCapabilities } from "./diagnostics";

describe("network diagnostics privacy boundary", () => {
  it("summarizes runtime support without a user-agent string", () => {
    expect(summarizeCapabilities({
      secureContext: true,
      peerConnection: class {},
      createDataChannel: () => undefined,
      webSocket: class {},
      webCrypto: {},
      worker: class {},
      readableStream: class {},
      writableStream: class {},
      compressionStream: class {},
      showDirectoryPicker: () => undefined,
    })).toEqual({
      secureContext: true,
      peerConnectionSupported: true,
      dataChannelSupported: true,
      webSocketSupported: true,
      webCryptoSupported: true,
      workerSupported: true,
      streamsSupported: true,
      compressionStreamSupported: true,
      fileSystemAccessSupported: true,
    });
  });

  it("extracts only the candidate type and rejects arbitrary candidate text", () => {
    expect(safeCandidateType("candidate:1 1 UDP 1 192.0.2.1 5000 typ host")).toBe("host");
    expect(safeCandidateType("candidate:2 1 UDP 1 relay.example 5001 typ relay")).toBe("relay");
    expect(safeCandidateType("not-a-candidate 192.0.2.1")).toBeNull();
  });

  it("returns only selected candidate types from raw stats", () => {
    const selected = safeSelectedCandidateTypes([
      { id: "transport", type: "transport", selectedCandidatePairId: "pair" },
      { id: "pair", type: "candidate-pair", localCandidateId: "local", remoteCandidateId: "remote" },
      { id: "local", type: "local-candidate", candidateType: "relay", address: "192.0.2.1" },
      { id: "remote", type: "remote-candidate", candidateType: "host", address: "10.0.0.1" },
    ]);
    expect(selected).toEqual({ local: "relay", remote: "host" });
    expect(JSON.stringify(selected)).not.toMatch(/192\.0\.2\.1|10\.0\.0\.1/);
  });
});
