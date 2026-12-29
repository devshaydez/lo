// Zama FHE wiring against the deployed contracts, using @fhevm/sdk 0.14.x
// viem client and the bscTestnet chain definition from the SDK.
// Every entry point refuses plainly when contracts are not deployed, so the
// UI can show an unavailable state instead of placeholder numbers.
// The sender is always the signed in embedded wallet. Zama binds the
// encrypted input proof to the contract and the sending address.
import { createPublicClient, http, type PublicClient } from "viem";
import { bscTestnet as viemBscTestnet, sepolia as viemSepolia } from "viem/chains";

export type EncryptedInput = {
  encryptedValues: readonly string[];
  inputProof: string;
};

export function publicClient(rpcUrl?: string | null): PublicClient {
  return createPublicClient({
    chain: viemBscTestnet,
    transport: http(rpcUrl ?? undefined),
  }) as PublicClient;
}

async function fhevmClient(rpcUrl?: string | null) {
  const [{ createFhevmClient, hasFhevmRuntimeConfig, setFhevmRuntimeConfig }, { bscTestnet, sepolia }] =
    await Promise.all([import("@fhevm/sdk/viem"), import("@fhevm/sdk/chains")]);
  // The SDK refuses to build a client until runtime config is set once.
  // Empty config everywhere: a second differing call throws.
  if (!hasFhevmRuntimeConfig()) setFhevmRuntimeConfig({});
  // Chain 97 has no KMSGeneration contract, so the SDK verifies the FHE
  // public key and CRS against Sepolia, which shares the same relayer
  // and gateway. Without keyVerification client creation throws.
  return createFhevmClient({
    publicClient: publicClient(rpcUrl),
    chain: bscTestnet,
    options: {
      keyVerification: {
        chain: sepolia,
        client: createPublicClient({
          chain: viemSepolia,
          transport: http(
            process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL ??
              "https://ethereum-sepolia-rpc.publicnode.com",
          ),
        }),
      },
    },
  });
}

function requireDeployed(contractAddress: string | null | undefined): string {
  if (!contractAddress) {
    throw new Error(
      "Lo contracts are not deployed yet, so encrypted inputs are unavailable.",
    );
  }
  return contractAddress;
}

export async function encryptValuesFor(args: {
  contractAddress: string | null | undefined;
  userAddress: string;
  values: Array<{ type: string; value: boolean | bigint | number | string }>;
  rpcUrl?: string | null;
}): Promise<EncryptedInput> {
  const contractAddress = requireDeployed(args.contractAddress);
  const client: any = await fhevmClient(args.rpcUrl);
  const result = await client.encryptValues({
    values: args.values,
    contractAddress,
    userAddress: args.userAddress,
  });
  return {
    encryptedValues: result.encryptedValues as readonly string[],
    inputProof: result.inputProof as string,
  };
}

export async function encryptUint64For(args: {
  contractAddress: string | null | undefined;
  userAddress: string;
  value: bigint;
  rpcUrl?: string | null;
}): Promise<{ externalEuint64: string; inputProof: string }> {
  const result = await encryptValuesFor({
    ...args,
    values: [{ type: "euint64", value: args.value }],
  });
  return { externalEuint64: result.encryptedValues[0], inputProof: result.inputProof };
}

// User decryption. The embedded wallet signs the decryption permit
// silently; the UI shows the number, not a signature prompt. Signer is the
// viem wallet client backed by the Privy embedded wallet.
export async function userDecryptHandles(args: {
  contractAddress: string | null | undefined;
  handles: string[];
  signerAddress: string;
  signer: unknown;
  delegatorAddress?: string;
  rpcUrl?: string | null;
}): Promise<unknown[]> {
  const contractAddress = requireDeployed(args.contractAddress);
  const client: any = await fhevmClient(args.rpcUrl);
  const transportKeyPair = await client.generateTransportKeyPair();
  const signedPermit = await client.signDecryptionPermit({
    contractAddresses: [contractAddress],
    startTimestamp: Math.floor(Date.now() / 1000),
    durationSeconds: 24 * 3600,
    signerAddress: args.signerAddress,
    signer: args.signer,
    delegatorAddress: args.delegatorAddress,
    transportKeyPair,
  });
  const values = await client.decryptValues({
    encryptedValues: args.handles,
    contractAddress,
    transportKeyPair,
    signedPermit,
  });
  return values as unknown[];
}

// Public decryption for period totals and pool epoch snapshots once a close has
// made those handles publicly decryptable. No permit needed.
export async function publicDecryptHandles(args: {
  handles: string[];
  rpcUrl?: string | null;
}): Promise<unknown[]> {
  if (!args.handles.length) throw new Error("No public handles to decrypt.");
  const client: any = await fhevmClient(args.rpcUrl);
  const values = await client.decryptPublicValues({
    encryptedValues: args.handles,
  });
  return values as unknown[];
}

// Public decryption with the KMS signatures a finalize call needs
// (period totals, epoch snapshots, award, unwrap). Returns the clear
// values plus the abi encoded cleartexts and decryption proof exactly as
// the contracts verify them.
export type PublicDecryption = {
  clearValues: unknown[];
  abiEncodedCleartexts: string;
  decryptionProof: string;
};

export async function publicDecryptWithProof(args: {
  handles: string[];
  rpcUrl?: string | null;
}): Promise<PublicDecryption> {
  if (!args.handles.length) throw new Error("No public handles to decrypt.");
  const client: any = await fhevmClient(args.rpcUrl);
  const result = await client.decryptPublicValuesWithSignatures({
    encryptedValues: args.handles,
  });
  const clearValues = (result.clearValues as unknown[]).map((v) =>
    v && typeof v === "object" && "value" in (v as Record<string, unknown>)
      ? (v as Record<string, unknown>).value
      : v,
  );
  return {
    clearValues,
    abiEncodedCleartexts: result.checkSignaturesArgs.abiEncodedCleartexts as string,
    decryptionProof: result.checkSignaturesArgs.decryptionProof as string,
  };
}
