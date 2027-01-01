// Client side of the tBNB drip request. After sign-in the app asks
// the drip route once per embedded wallet address so a fresh wallet
// holds gas before the first action. The wallet signs the ownership
// proof message the server recovers in lib/drip.ts; the format is
// duplicated here because lib/drip.ts is server code, and a test pins
// the two builders to the same exact string:
//
//   Lo drip proof
//   user:<Privy user id, the access token subject>
//   address:<lowercase wallet address>
//   issued:<unix seconds>

export function dripProofMessageClient(
  userId: string,
  address: string,
  issuedAt: number,
): string {
  return `Lo drip proof\nuser:${userId}\naddress:${address.toLowerCase()}\nissued:${issuedAt}`;
}

export type DripFetchFn = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
  },
) => Promise<{ status: number }>;

// Returns the HTTP status. 200 means dripped, 409 means the wallet
// already holds enough tBNB; the caller stays silent either way and
// no drip state is shown in the UI.
export async function requestDrip(args: {
  address: string;
  userId: string;
  accessToken: string;
  signMessage: (message: string) => Promise<string>;
  fetchFn?: DripFetchFn;
  nowSeconds?: number;
}): Promise<number> {
  const issuedAt = args.nowSeconds ?? Math.floor(Date.now() / 1000);
  const proofSignature = await args.signMessage(
    dripProofMessageClient(args.userId, args.address, issuedAt),
  );
  const fetchFn: DripFetchFn =
    args.fetchFn ?? ((url, init) => fetch(url, init) as Promise<{ status: number }>);
  const response = await fetchFn("/api/drip", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${args.accessToken}`,
    },
    body: JSON.stringify({
      address: args.address,
      proofIssuedAt: issuedAt,
      proofSignature,
    }),
  });
  return response.status;
}
