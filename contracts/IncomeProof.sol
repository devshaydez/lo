// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {LoBase} from "./lib/LoBase.sol";
import {IPayrollRouterView} from "./interfaces/ILo.sol";

/// @title C9 IncomeProof
/// @notice A contractor proves to one named verifier that income from one
/// payer meets a threshold. The contract computes FHE.ge on the encrypted
/// running total and stores the encrypted yes or no, granted to the
/// verifier only. The amount and the threshold are never revealed. Label
/// and expiry are plaintext so the verifier knows what the proof claims
/// and until when.
/// Expiry and revocation limit, stated plainly: an ACL allow has no
/// expiry, so a verifier who saved the result handle can still decrypt
/// that handle after expiry or revocation. Expiry and revocation are
/// enforced as validity state that the verifier must check with isValid
/// before relying on the proof. They stop the proof being presented as
/// current, they do not erase a handle already granted. Auditor access,
/// which needs hard expiry, uses ACL delegation instead.
contract IncomeProof is LoBase {
    struct Proof {
        address contractor;
        address payer;
        address verifier;
        ebool meetsThreshold;
        uint64 expiry;
        string label;
        bool revoked;
        bool exists;
    }

    address public router;
    mapping(uint256 => Proof) private _proofs;
    uint256 public nextProofId;

    event RouterSet(address indexed router);
    event ProofCreated(uint256 indexed proofId, address indexed contractor, address indexed verifier);
    event ProofRevoked(uint256 indexed proofId, address indexed contractor);

    error NotContractor();
    error NoProof();
    error ExpiryNotInFuture();

    constructor(address router_) {
        if (router_ == address(0)) revert ZeroAddress();
        router = router_;
    }

    function setRouter(address newRouter) external onlyOwner {
        if (newRouter == address(0)) revert ZeroAddress();
        router = newRouter;
        emit RouterSet(newRouter);
    }

    /// @notice Create a proof. The threshold is encrypted by the
    /// contractor and bound to this contract. The router grants this
    /// contract persistent access to running total handles when wired.
    function prove(
        address payer,
        address verifier,
        externalEuint64 thresholdInput,
        uint64 expiry,
        string calldata label,
        bytes calldata inputProof
    ) external returns (uint256 proofId) {
        if (payer == address(0) || verifier == address(0)) revert ZeroAddress();
        if (expiry <= block.timestamp) revert ExpiryNotInFuture();
        euint64 threshold = FHE.fromExternal(thresholdInput, inputProof);
        euint64 runningTotal = _ensure64(IPayrollRouterView(router).runningTotalHandle(payer, msg.sender));
        ebool meets = FHE.ge(runningTotal, threshold);
        proofId = nextProofId++;
        Proof storage proof = _proofs[proofId];
        proof.contractor = msg.sender;
        proof.payer = payer;
        proof.verifier = verifier;
        proof.meetsThreshold = meets;
        proof.expiry = expiry;
        proof.label = label;
        proof.exists = true;
        FHE.allowThis(meets);
        FHE.allow(meets, verifier);
        emit ProofCreated(proofId, msg.sender, verifier);
    }

    function revoke(uint256 proofId) external {
        Proof storage proof = _proofs[proofId];
        if (!proof.exists) revert NoProof();
        if (proof.contractor != msg.sender) revert NotContractor();
        proof.revoked = true;
        emit ProofRevoked(proofId, msg.sender);
    }

    /// @notice Validity the verifier must check before relying on a proof.
    function isValid(uint256 proofId) external view returns (bool) {
        Proof storage proof = _proofs[proofId];
        return proof.exists && !proof.revoked && block.timestamp < proof.expiry;
    }

    function proofInfo(uint256 proofId)
        external
        view
        returns (
            address contractor,
            address payer,
            address verifier,
            uint64 expiry,
            string memory label,
            bool revoked
        )
    {
        Proof storage proof = _proofs[proofId];
        if (!proof.exists) revert NoProof();
        return (proof.contractor, proof.payer, proof.verifier, proof.expiry, proof.label, proof.revoked);
    }

    function resultHandle(uint256 proofId) external view returns (ebool) {
        return _proofs[proofId].meetsThreshold;
    }
}
