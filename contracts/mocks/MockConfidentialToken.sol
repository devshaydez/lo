// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {LoBase} from "../lib/LoBase.sol";
import {IERC7984Wrapper} from "../LoToken.sol";
import {MockUSD} from "./MockUSD.sol";

/// @title MockConfidentialToken
/// @notice TEST ONLY local stand-in for the deployed cUSDCMock wrapper so
/// Lo transfers can be exercised in the FHE mock. It implements the same
/// interface and the same clamp semantics: a transfer above the sender
/// balance moves zero and returns an encrypted zero, operators can move
/// any amount while valid, and the calling operator gets transient access
/// to the transferred handle. Operator boundary follows current
/// OpenZeppelin source: valid at block.timestamp == until. The deployed
/// wrapper boundary is untested, so Lo code does not rely on it.
/// Never deploy this as part of Lo. Deployment uses cUSDCMock.
contract MockConfidentialToken is LoBase, IERC7984Wrapper {
    string public name = "Confidential USD (Mock)";
    string public symbol = "cUSDCMock";
    uint8 public decimals = 6;

    address private _underlying;
    mapping(address => euint64) private _balances;
    mapping(address => mapping(address => uint48)) private _operators;
    mapping(address => bool) private _observers;
    euint64 private _totalSupply;
    uint256 private _unwrapNonce;

    struct UnwrapRequest {
        address to;
        euint64 amount;
        bool exists;
    }

    mapping(bytes32 => UnwrapRequest) private _unwrapRequests;

    error NotOperator();
    error AmountTooLarge();
    error NoUnwrapRequest();
    error SenderNotAllowed();

    constructor(address underlying_) {
        _underlying = underlying_;
        _totalSupply = _zero64();
        FHE.allowThis(_totalSupply);
    }

    function underlying() external view returns (address) {
        return _underlying;
    }

    function rate() external pure returns (uint256) {
        return 1;
    }

    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balances[account];
    }

    function confidentialTotalSupply() external view returns (euint64) {
        return _totalSupply;
    }

    function isOperator(address holder, address spender) public view returns (bool) {
        if (holder == spender) return true;
        return _operators[holder][spender] >= block.timestamp && _operators[holder][spender] != 0;
    }

    function setOperator(address operator, uint48 until) external {
        _operators[msg.sender][operator] = until;
        emit OperatorSet(msg.sender, operator, until);
    }

    function addObserver(address observer) external onlyOwner {
        _observers[observer] = true;
    }

    function removeObserver(address observer) external onlyOwner {
        _observers[observer] = false;
    }

    function isObserver(address observer) external view returns (bool) {
        return _observers[observer];
    }

    function wrap(address to, uint256 amount) external returns (euint64 minted) {
        if (amount > type(uint64).max) revert AmountTooLarge();
        MockUSD(_underlying).transferFrom(msg.sender, address(this), amount);
        minted = FHE.asEuint64(uint64(amount));
        _balances[to] = _clampAdd(_ensure64(_balances[to]), minted);
        _grant64(_balances[to], to);
        _totalSupply = _clampAdd(_totalSupply, minted);
        FHE.allowThis(_totalSupply);
        FHE.allowTransient(minted, msg.sender);
        emit ConfidentialTransfer(address(0), to, minted);
    }

    function unwrap(address from, address to, externalEuint64 amountInput, bytes calldata inputProof)
        external
        returns (bytes32 requestId)
    {
        if (from != msg.sender && !isOperator(from, msg.sender)) revert NotOperator();
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        euint64 balance = _ensure64(_balances[from]);
        euint64 burned = FHE.select(FHE.le(amount, balance), amount, _zero64());
        _balances[from] = FHE.sub(balance, burned);
        _grant64(_balances[from], from);
        _totalSupply = _subFloor(_totalSupply, burned);
        FHE.allowThis(_totalSupply);
        FHE.allowThis(burned);
        FHE.makePubliclyDecryptable(burned);
        requestId = keccak256(abi.encodePacked(address(this), from, to, _unwrapNonce++));
        _unwrapRequests[requestId] = UnwrapRequest({to: to, amount: burned, exists: true});
        emit ConfidentialTransfer(from, address(0), burned);
    }

    function finalizeUnwrap(bytes32 requestId, uint64 cleartextAmount, bytes calldata decryptionProof) external {
        UnwrapRequest storage request = _unwrapRequests[requestId];
        if (!request.exists) revert NoUnwrapRequest();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint64.unwrap(request.amount);
        FHE.checkSignatures(handles, abi.encode(cleartextAmount), decryptionProof);
        address to = request.to;
        delete _unwrapRequests[requestId];
        MockUSD(_underlying).transfer(to, cleartextAmount);
    }

    function confidentialTransfer(address to, externalEuint64 amountInput, bytes calldata inputProof)
        external
        returns (euint64 transferred)
    {
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        transferred = _transfer(msg.sender, to, amount);
    }

    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred) {
        if (!FHE.isSenderAllowed(amount)) revert SenderNotAllowed();
        transferred = _transfer(msg.sender, to, amount);
    }

    function confidentialTransferFrom(address from, address to, externalEuint64 amountInput, bytes calldata inputProof)
        external
        returns (euint64 transferred)
    {
        if (from != msg.sender && !isOperator(from, msg.sender)) revert NotOperator();
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        transferred = _transfer(from, to, amount);
    }

    function confidentialTransferFrom(address from, address to, euint64 amount)
        external
        returns (euint64 transferred)
    {
        if (from != msg.sender && !isOperator(from, msg.sender)) revert NotOperator();
        if (!FHE.isSenderAllowed(amount)) revert SenderNotAllowed();
        transferred = _transfer(from, to, amount);
    }

    function _transfer(address from, address to, euint64 amount) internal returns (euint64 transferred) {
        euint64 fromBalance = _ensure64(_balances[from]);
        euint64 toBalance = _ensure64(_balances[to]);
        // Clamp to zero above the sender balance, like ERC-7984. The
        // recipient add cannot overflow while total supply stays within
        // euint64, which wrap enforces with a clamped mint. This mirrors
        // the deployed wrapper shape and keeps HCU depth low.
        transferred = FHE.select(FHE.le(amount, fromBalance), amount, _zero64());
        _balances[from] = FHE.sub(fromBalance, transferred);
        _balances[to] = FHE.add(toBalance, transferred);
        _grant64(_balances[from], from);
        _grant64(_balances[to], to);
        FHE.allowThis(transferred);
        FHE.allowTransient(transferred, msg.sender);
        emit ConfidentialTransfer(from, to, transferred);
    }
}
