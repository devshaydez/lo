# Demo

Status: pre-deployment. The sign-in preview is live at https://private-lo.vercel.app and the staged probe passed all 8 steps, but there is no end to end demo yet and no video has been recorded. This page is the brief shot list adapted to honest status, ready to record after the approved deployment and end to end run. The app demo screen at #demo is a labeled walkthrough with unavailable states until contracts are deployed.

## Preconditions before recording

- One approved deployment done, deployments.json committed, `npm run verify` passing.
- End to end run recorded with transaction hashes in deployments.json.
- App and keeper hosted on the one Render instance with Postgres and Privy app id set, keeper running with approval flag, drip or sponsor gas path proven with a fresh embedded wallet. Required renounce stage done after the end to end run and verify, AuditorAccess not renounced.
- Demo accounts funded with test stablecoin and tBNB, credential issued, policy set, operator grants live.
- Leak audit regenerated from testnet transactions and linked from the public verify page.

## Shot list, 3 minutes

| Time | Shot | Proof on screen |
|---|---|---|
| 0:00 | Problem in one sentence: businesses pay contractors, and every amount is public on a normal chain | Title card with the one-line positioning |
| 0:15 | Email sign-in, no wallet | Privy email flow, embedded wallet created silently, role screen loads |
| 0:30 | Payer pays a contractor, show the explorer | Visibility panel, transaction link, explorer shows addresses and timing with no amount |
| 0:50 | Visibility panel from each role | Payer, contractor, lender, accountant and public views of the same payment |
| 1:15 | Over-cap payment clamps, same-looking transaction | Policy cap, payment event identical, contractor decrypts zero received |
| 1:35 | Contractor takes an advance, repayment from the next payment | Advance limit decrypted locally, advance lands, next payment splits repayment and net |
| 2:00 | Accountant invite with expiry, then expiry | Invite bind, delegated books read, expiry or revoke, read fails after |
| 2:20 | Public totals, pool snapshot and lender fee claim | Period total and epoch snapshot on the public verify page (lent-within-deposits flag, liquidity, accrued fees, utilisation), lender claims fee share, no line items |
| 2:35 | Leak audit table and verify | docs/LEAK_AUDIT.md with LEAKS rows visible, `npm run verify` passing in a terminal |
| 2:50 | Close | Repo link, honest limits, trust limit sentence |

## Recording rules

- Real testnet accounts and real transactions only. Label anything simulated on screen.
- Show the explorer for at least the payment and the advance.
- Keep the LEAKS rows in frame during the leak audit shot. Do not crop them out.
- State the trust limit in the close: the advance is only safe if the payer actually pays through Lo.
