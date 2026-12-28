// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

/// @title C1 LoToken wrapper interface
/// @notice Minimal ERC-7984 wrapper interface matching the deployed
/// cUSDCMock on BSC testnet at 0xbD875FBC6048461f703691793049Da082CeF9e78
/// (underlying USDCMock 0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC,
/// 6 decimals, rate 1). The deployed wrapper is the source of truth:
/// every selector below was confirmed present in its implementation
/// bytecode by a read-only probe on 2026-12-28, and name, symbol,
/// decimals, underlying, rate, confidentialBalanceOf, isOperator,
/// confidentialTotalSupply, owner and paused were read back with eth_call.
/// OpenZeppelin confidential contracts are not imported because they
/// peer-pin fhevm solidity 0.11.1 while BSC testnet needs 0.14.9.
///
/// Usage rules for Lo:
/// - Wrap, unwrap and setOperator are called by the user wallet directly
///   on the wrapper. Lo contracts never custody the underlying token.
/// - Lo contracts move funds only as operators: the holder calls
///   setOperator(routerOrPool, until) and the Lo contract calls
///   confidentialTransferFrom. An operator can move any amount while the
///   grant is valid. There is no amount cap in ERC-7984, so operators
///   must only ever be Lo contracts, never arbitrary spenders.
/// - Operator expiry boundary: current OpenZeppelin source treats the
///   operator as still valid at block.timestamp == until. The deployed
///   wrapper was not transaction-tested for the boundary (no testnet
///   transactions in this phase), so Lo code checks isOperator in
///   plaintext before every transferFrom and clamps to zero when it
///   returns false, and keepers must execute strictly before until.
/// - addObserver is deliberately not used for auditors. It has no expiry
///   and exposes every holder and the total supply. Auditor access uses
///   ACL delegation with expiry instead (see AuditorAccess).
interface IERC7984Wrapper {
    event ConfidentialTransfer(address indexed from, address indexed to, euint64 amount);
    event OperatorSet(address indexed holder, address indexed operator, uint48 until);

    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
    function underlying() external view returns (address);
    function rate() external view returns (uint256);
    function confidentialBalanceOf(address account) external view returns (euint64);
    function confidentialTotalSupply() external view returns (euint64);
    function isOperator(address holder, address spender) external view returns (bool);
    function setOperator(address operator, uint48 until) external;
    function wrap(address to, uint256 amount) external returns (euint64);
    function unwrap(address from, address to, externalEuint64 amount, bytes calldata inputProof)
        external
        returns (bytes32);
    function finalizeUnwrap(bytes32 requestId, uint64 cleartextAmount, bytes calldata decryptionProof) external;
    function confidentialTransfer(address to, externalEuint64 amount, bytes calldata inputProof)
        external
        returns (euint64 transferred);
    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred);
    function confidentialTransferFrom(address from, address to, externalEuint64 amount, bytes calldata inputProof)
        external
        returns (euint64 transferred);
    function confidentialTransferFrom(address from, address to, euint64 amount)
        external
        returns (euint64 transferred);
}

/// @notice Internal helpers so every Lo contract grants transient access to
/// the token in exactly the same way before a transfer, and accounts from
/// the transferred handle the token returns. The token clamps a transfer
/// to zero when the sender balance is too low, so the returned handle,
/// never the requested amount, is what accounting must use. ERC-7984
/// grants the calling operator transient access to the returned handle,
/// which is what makes same-transaction accounting possible.
library LoToken {
    function transferFrom(address token, address from, address to, euint64 amount)
        internal
        returns (euint64 transferred)
    {
        FHE.allowTransient(amount, token);
        transferred = IERC7984Wrapper(token).confidentialTransferFrom(from, to, amount);
    }

    function transfer(address token, address to, euint64 amount) internal returns (euint64 transferred) {
        FHE.allowTransient(amount, token);
        transferred = IERC7984Wrapper(token).confidentialTransfer(to, amount);
    }

    function operatorActive(address token, address holder, address spender) internal view returns (bool) {
        return IERC7984Wrapper(token).isOperator(holder, spender);
    }
}
