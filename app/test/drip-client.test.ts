import { describe, expect, it } from "vitest";
import { dripProofMessage } from "../lib/drip";
import { dripProofMessageClient, requestDrip } from "../lib/drip-client";

const ADDRESS = "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf";

describe("drip client request", () => {
  it("client proof message matches the server builder exactly", () => {
    expect(dripProofMessageClient("did:privy:user1", ADDRESS, 1_800_000_000)).toBe(
      dripProofMessage("did:privy:user1", ADDRESS, 1_800_000_000),
    );
    expect(dripProofMessageClient("did:privy:user1", ADDRESS, 1_800_000_000)).toBe(
      `Lo drip proof\nuser:did:privy:user1\naddress:${ADDRESS.toLowerCase()}\nissued:1800000000`,
    );
  });

  it("posts address, proof and bearer token, and returns 409 without throwing", async () => {
    const calls: Array<{ url: string; init: { headers: Record<string, string>; body: string } }> =
      [];
    let signedMessage = "";
    const status = await requestDrip({
      address: ADDRESS,
      userId: "did:privy:user1",
      accessToken: "token-1",
      nowSeconds: 1_800_000_000,
      signMessage: async (message) => {
        signedMessage = message;
        return "0x" + "ab".repeat(65);
      },
      fetchFn: async (url, init) => {
        calls.push({ url, init });
        return { status: 409 };
      },
    });
    expect(status).toBe(409);
    expect(signedMessage).toBe(
      `Lo drip proof\nuser:did:privy:user1\naddress:${ADDRESS.toLowerCase()}\nissued:1800000000`,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/drip");
    expect(calls[0].init.headers.authorization).toBe("Bearer token-1");
    expect(JSON.parse(calls[0].init.body)).toEqual({
      address: ADDRESS,
      proofIssuedAt: 1_800_000_000,
      proofSignature: "0x" + "ab".repeat(65),
    });
  });
});
