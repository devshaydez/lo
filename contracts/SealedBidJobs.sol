// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, eaddress, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {LoBase} from "./lib/LoBase.sol";

/// @title C7 SealedBidJobs
/// @notice A payer posts a job with an encrypted reserve ceiling. Vendors
/// submit encrypted quotes. Evaluation picks the lowest quote strictly
/// under the ceiling with FHE.lt and FHE.select. Losing bids are never
/// granted to the payer or anyone else. The winning quote handle is
/// granted to the payer and the winner only.
/// Winner identity: the winning bidder address is carried as an encrypted
/// address through evaluation, then award makes that one handle publicly
/// decryptable and finalizeAward verifies the KMS proof and stores the
/// plaintext winner. So the winner identity becomes public at award,
/// which the payer needs in order to hire them, while every quote amount
/// stays encrypted. If no bid is under the ceiling the winner is the
/// zero address.
/// Bids per job are capped in plaintext so evaluation HCU is bounded.
contract SealedBidJobs is LoBase {
    /// @notice Measured in the local mock: evaluating 20 bids used
    /// 5,680,672 global HCU and 4,048,000 max depth, inside the limits.
    uint256 public constant MAX_BIDS = 20;

    enum JobStatus {
        Open,
        Evaluated,
        Awarding,
        Awarded
    }

    struct Job {
        address payer;
        euint64 reserveCeiling;
        uint64 deadline;
        JobStatus status;
        address[] bidders;
        euint64 bestQuote;
        eaddress bestBidder;
        address winner;
        bool exists;
    }

    mapping(uint256 => Job) private _jobs;
    mapping(uint256 => mapping(address => euint64)) private _bids;
    mapping(uint256 => mapping(address => bool)) private _hasBid;
    uint256 public nextJobId;

    event JobPosted(uint256 indexed jobId, address indexed payer);
    event BidSubmitted(uint256 indexed jobId, address indexed bidder);
    event JobEvaluated(uint256 indexed jobId);
    event JobAwarding(uint256 indexed jobId);
    event JobAwarded(uint256 indexed jobId, address indexed winner);

    error NoJob();
    error BiddingClosed();
    error TooManyBids();
    error JobNotOpen();
    error JobNotEvaluated();
    error JobNotAwarding();
    error DeadlineNotReached();
    error PayerCannotBid();

    function postJob(externalEuint64 reserveCeilingInput, uint64 deadline, bytes calldata inputProof)
        external

        returns (uint256 jobId)
    {
        euint64 ceiling = FHE.fromExternal(reserveCeilingInput, inputProof);
        jobId = nextJobId++;
        Job storage job = _jobs[jobId];
        job.payer = msg.sender;
        job.reserveCeiling = ceiling;
        job.deadline = deadline;
        job.status = JobStatus.Open;
        job.exists = true;
        _grant64(ceiling, msg.sender);
        emit JobPosted(jobId, msg.sender);
    }

    /// @notice Submit or replace a quote before the deadline. The quote
    /// is granted to the bidder only. The payer cannot decrypt any bid.
    function submitBid(uint256 jobId, externalEuint64 quoteInput, bytes calldata inputProof)
        external

    {
        Job storage job = _jobs[jobId];
        if (!job.exists) revert NoJob();
        if (msg.sender == job.payer) revert PayerCannotBid();
        if (job.status != JobStatus.Open || block.timestamp >= job.deadline) revert BiddingClosed();
        if (!_hasBid[jobId][msg.sender]) {
            if (job.bidders.length >= MAX_BIDS) revert TooManyBids();
            job.bidders.push(msg.sender);
            _hasBid[jobId][msg.sender] = true;
        }
        euint64 quote = FHE.fromExternal(quoteInput, inputProof);
        _bids[jobId][msg.sender] = quote;
        _grant64(quote, msg.sender);
        emit BidSubmitted(jobId, msg.sender);
    }

    /// @notice Evaluate after the deadline. Anyone may call it. The loop
    /// is bounded by MAX_BIDS and every comparison stays encrypted, so
    /// evaluation reveals nothing about any quote or the current leader.
    function evaluate(uint256 jobId) external {
        Job storage job = _jobs[jobId];
        if (!job.exists) revert NoJob();
        if (job.status != JobStatus.Open) revert JobNotOpen();
        if (block.timestamp < job.deadline) revert DeadlineNotReached();
        euint64 bestQuote = job.reserveCeiling;
        eaddress bestBidder = FHE.asEaddress(address(0));
        for (uint256 i = 0; i < job.bidders.length; i++) {
            address bidder = job.bidders[i];
            euint64 quote = _bids[jobId][bidder];
            ebool isBetter = FHE.lt(quote, bestQuote);
            bestQuote = FHE.select(isBetter, quote, bestQuote);
            bestBidder = FHE.select(isBetter, FHE.asEaddress(bidder), bestBidder);
        }
        job.bestQuote = bestQuote;
        job.bestBidder = bestBidder;
        job.status = JobStatus.Evaluated;
        _grant64(bestQuote, job.payer);
        FHE.allowThis(bestBidder);
        emit JobEvaluated(jobId);
    }

    /// @notice First award step: make only the winning bidder handle
    /// publicly decryptable. Quotes stay encrypted.
    function award(uint256 jobId) external {
        Job storage job = _jobs[jobId];
        if (!job.exists) revert NoJob();
        if (job.status != JobStatus.Evaluated) revert JobNotEvaluated();
        job.status = JobStatus.Awarding;
        FHE.makePubliclyDecryptable(job.bestBidder);
        emit JobAwarding(jobId);
    }

    /// @notice Second award step: verify the KMS proof for the winner
    /// address, store it, and grant the winning quote to the winner. The
    /// payer already received the quote handle at evaluation.
    function finalizeAward(uint256 jobId, bytes calldata abiEncodedCleartexts, bytes calldata decryptionProof)
        external

    {
        Job storage job = _jobs[jobId];
        if (!job.exists) revert NoJob();
        if (job.status != JobStatus.Awarding) revert JobNotAwarding();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = eaddress.unwrap(job.bestBidder);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        address winner = abi.decode(abiEncodedCleartexts, (address));
        job.winner = winner;
        job.status = JobStatus.Awarded;
        if (winner != address(0)) {
            FHE.allow(job.bestQuote, winner);
        }
        emit JobAwarded(jobId, winner);
    }

    function jobInfo(uint256 jobId)
        external
        view
        returns (address payer, uint64 deadline, uint8 status, uint256 bidCount, address winner)
    {
        Job storage job = _jobs[jobId];
        if (!job.exists) revert NoJob();
        return (job.payer, job.deadline, uint8(job.status), job.bidders.length, job.winner);
    }

    function ceilingHandle(uint256 jobId) external view returns (euint64) {
        return _jobs[jobId].reserveCeiling;
    }

    function bidHandle(uint256 jobId, address bidder) external view returns (euint64) {
        return _bids[jobId][bidder];
    }

    function bestQuoteHandle(uint256 jobId) external view returns (euint64) {
        return _jobs[jobId].bestQuote;
    }

    function bestBidderHandle(uint256 jobId) external view returns (eaddress) {
        return _jobs[jobId].bestBidder;
    }
}
