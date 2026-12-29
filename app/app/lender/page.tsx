import { getAppConfig } from "../../lib/deployments";
import { RoleScreen } from "../../components/RoleScreen";

export default function LenderPage() {
  const config = getAppConfig();
  return (
    <RoleScreen
      title="Lender"
      intro="Deposit to the advance pool, withdraw, and claim your pro-rata share of epoch fees, seeing only your own position and pending fees. Pool health is the public lent-within-deposits flag, liquidity, cumulative accrued fees and utilisation after an epoch is finalised. The flag measures lent out within deposits only and cannot detect a defaulting payer."
      config={config}
      actionIds={["fund", "operator-pool", "lender-deposit", "lender-withdraw", "lender-claim-fees", "lender-finalize-epoch", "operator-factoring", "invoice-lender-deposit", "invoice-lender-withdraw", "unwrap"]}
      readPanels={[
        { title: "Your position", description: "Principal claim, decrypted for you. The position held at epoch close is the record position for that epoch fees: depositing during an epoch shares it, withdrawing during an epoch forfeits the unfinalized share, and settled pending fees are preserved either way.", action: "lender-deposit", unavailableText: "Unavailable: contracts are not deployed yet, so there is no position." },
        { title: "Pending fees", description: "Settled pending fee share, decrypted for you. Claiming settles any new share first, then pays the smaller of pending fees, fee reserve and liquidity. A claim while fee cash is lent out pays partly and the rest stays pending. Only deposit waits while a closed epoch is unfinalized. Withdraw and claim stay open and settle finalized epochs only, and anyone signed in can finalise the waiting epoch from the Finalise closed epoch card.", action: "lender-claim-fees", unavailableText: "Unavailable: contracts are not deployed yet, so there are no pending fees." },
        { title: "Pool health", description: "Lent within deposits flag, outstanding, deposited, available liquidity, cumulative accrued fees and utilisation once an epoch is finalised. It does not detect a defaulting payer. Epochs finalize in close order.", action: "public-verify", unavailableText: "Unavailable: no epoch has been finalised because contracts are not deployed yet." },
      ]}
    />
  );
}
