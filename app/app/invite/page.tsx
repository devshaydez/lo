import { Suspense } from "react";
import { InviteBind } from "../../components/InviteBind";
import { getAppConfig } from "../../lib/deployments";

export default function InvitePage() {
  const config = getAppConfig();
  return (
    <>
      <h1>Accept invite</h1>
      <p>
        Sign in with the invited email, then bind the invite to your new
        account. The token works once. The on chain step follows binding.
      </p>
      <Suspense fallback={<p role="status">Loading invite.</p>}>
        <InviteBind config={config} />
      </Suspense>
    </>
  );
}
