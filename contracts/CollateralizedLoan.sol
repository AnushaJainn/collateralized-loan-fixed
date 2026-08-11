// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title CollateralizedLoan
/// @notice A simple peer-to-peer lending contract where a borrower locks ETH
///         as collateral, a lender funds the loan in ETH, and the borrower
///         repays with interest before a deadline. If the borrower misses
///         the deadline, the lender may claim the collateral instead.
/// @dev    For simplicity, loanAmount == collateralAmount (100% LTV, 1:1 in ETH).
///         This keeps the contract self-contained (no price oracle / token needed)
///         while still demonstrating the full collateral -> fund -> repay/default flow.
contract CollateralizedLoan is ReentrancyGuard {
    /// @notice Basis-point denominator used for interest-rate math (100.00% = 10_000)
    uint256 private constant BASIS_POINTS = 10_000;

    /// @notice All the state a single loan needs, from creation through resolution.
    struct Loan {
        address payable borrower;   // who posted the collateral and receives the loan
        address payable lender;     // who funds the loan and earns interest (address(0) until funded)
        uint256 collateralAmount;   // ETH (wei) locked by the borrower
        uint256 loanAmount;         // ETH (wei) the lender must send to fund the loan
        uint256 interestRateBps;    // interest rate in basis points (e.g. 500 = 5.00%)
        uint256 dueDate;            // unix timestamp after which the loan is in default
        bool isFunded;              // true once a lender has funded the loan
        bool isRepaid;              // true once the borrower has repaid in full
        bool collateralClaimed;     // true once collateral has been returned or claimed
    }

    /// @notice loanId => Loan
    mapping(uint256 => Loan) public loans;

    /// @notice Auto-incrementing counter used to assign each loan a unique id.
    uint256 public nextLoanId;

    // ---------------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------------

    /// @notice Emitted when a borrower deposits collateral and requests a loan.
    event LoanRequested(
        uint256 indexed loanId,
        address indexed borrower,
        uint256 collateralAmount,
        uint256 loanAmount,
        uint256 interestRateBps,
        uint256 dueDate
    );

    /// @notice Emitted when a lender funds an existing loan request.
    event LoanFunded(uint256 indexed loanId, address indexed lender, uint256 loanAmount);

    /// @notice Emitted when a borrower repays a loan in full (principal + interest).
    event LoanRepaid(uint256 indexed loanId, address indexed borrower, uint256 amountRepaid);

    /// @notice Emitted when collateral is transferred out of the contract, either
    ///         back to the borrower (repayment) or to the lender (default).
    event CollateralClaimed(uint256 indexed loanId, address indexed claimant, uint256 amount);

    // ---------------------------------------------------------------------
    // Modifiers
    // ---------------------------------------------------------------------

    /// @dev Reverts unless `_loanId` refers to a loan that has actually been created.
    modifier loanExists(uint256 _loanId) {
        require(loans[_loanId].borrower != address(0), "CollateralizedLoan: loan does not exist");
        _;
    }

    /// @dev Reverts if the loan has already been funded by a lender.
    modifier notFunded(uint256 _loanId) {
        require(!loans[_loanId].isFunded, "CollateralizedLoan: loan already funded");
        _;
    }

    /// @dev Reverts unless the loan has been funded (i.e. is an active loan).
    modifier isFundedLoan(uint256 _loanId) {
        require(loans[_loanId].isFunded, "CollateralizedLoan: loan not funded");
        _;
    }

    /// @dev Reverts if the loan has already been repaid.
    modifier notRepaid(uint256 _loanId) {
        require(!loans[_loanId].isRepaid, "CollateralizedLoan: loan already repaid");
        _;
    }

    // ---------------------------------------------------------------------
    // Core functions
    // ---------------------------------------------------------------------

    /// @notice Deposit ETH as collateral and open a new loan request.
    /// @dev    The loan amount is set equal to the collateral deposited (1:1),
    ///         which keeps this reference implementation simple and self-contained.
    /// @param _interestRateBps Interest rate for the loan, in basis points (e.g. 500 = 5%).
    /// @param _durationSeconds How many seconds from now the loan is due to be repaid by.
    /// @return loanId The unique id assigned to the newly created loan.
    function depositCollateralAndRequestLoan(uint256 _interestRateBps, uint256 _durationSeconds)
        external
        payable
        returns (uint256 loanId)
    {
        require(msg.value > 0, "CollateralizedLoan: collateral must be > 0");
        require(_durationSeconds > 0, "CollateralizedLoan: duration must be > 0");

        loanId = nextLoanId;
        nextLoanId++;

        uint256 dueDate = block.timestamp + _durationSeconds;

        loans[loanId] = Loan({
            borrower: payable(msg.sender),
            lender: payable(address(0)),
            collateralAmount: msg.value,
            loanAmount: msg.value,
            interestRateBps: _interestRateBps,
            dueDate: dueDate,
            isFunded: false,
            isRepaid: false,
            collateralClaimed: false
        });

        emit LoanRequested(loanId, msg.sender, msg.value, msg.value, _interestRateBps, dueDate);
    }

    /// @notice Fund an outstanding loan request by sending exactly `loanAmount` in ETH.
    /// @dev    The sent ETH is forwarded straight to the borrower; the lender's
    ///         principal + interest is expected back later via `repayLoan`.
    /// @param _loanId The id of the loan to fund.
    function fundLoan(uint256 _loanId)
        external
        payable
        nonReentrant
        loanExists(_loanId)
        notFunded(_loanId)
    {
        Loan storage loan = loans[_loanId];

        require(msg.sender != loan.borrower, "CollateralizedLoan: borrower cannot fund own loan");
        require(msg.value == loan.loanAmount, "CollateralizedLoan: incorrect funding amount");

        loan.lender = payable(msg.sender);
        loan.isFunded = true;

        emit LoanFunded(_loanId, msg.sender, msg.value);

        // Send the loan principal to the borrower.
        (bool sent, ) = loan.borrower.call{value: msg.value}("");
        require(sent, "CollateralizedLoan: failed to send loan amount to borrower");
    }

    /// @notice Repay a funded loan with interest before the due date.
    /// @dev    On success, the lender receives principal + interest and the
    ///         borrower's collateral is released back to them.
    /// @param _loanId The id of the loan to repay.
    function repayLoan(uint256 _loanId)
        external
        payable
        nonReentrant
        loanExists(_loanId)
        isFundedLoan(_loanId)
        notRepaid(_loanId)
    {
        Loan storage loan = loans[_loanId];

        require(msg.sender == loan.borrower, "CollateralizedLoan: only borrower can repay");
        require(block.timestamp <= loan.dueDate, "CollateralizedLoan: loan is past due");

        uint256 interest = (loan.loanAmount * loan.interestRateBps) / BASIS_POINTS;
        uint256 totalDue = loan.loanAmount + interest;

        require(msg.value == totalDue, "CollateralizedLoan: incorrect repayment amount");

        loan.isRepaid = true;
        loan.collateralClaimed = true;

        emit LoanRepaid(_loanId, msg.sender, msg.value);

        // Pay the lender back principal + interest.
        (bool sentToLender, ) = loan.lender.call{value: msg.value}("");
        require(sentToLender, "CollateralizedLoan: failed to pay lender");

        // Return the collateral to the borrower.
        (bool sentToBorrower, ) = loan.borrower.call{value: loan.collateralAmount}("");
        require(sentToBorrower, "CollateralizedLoan: failed to return collateral");

        emit CollateralClaimed(_loanId, loan.borrower, loan.collateralAmount);
    }

    /// @notice Claim the borrower's collateral once the due date has passed
    ///         without repayment.
    /// @dev    Can be called on a funded, unpaid, overdue loan by its lender,
    ///         or on an unfunded loan (past its due date) by the borrower to
    ///         recover their own collateral.
    /// @param _loanId The id of the loan whose collateral is being claimed.
    function claimCollateral(uint256 _loanId)
        external
        nonReentrant
        loanExists(_loanId)
        notRepaid(_loanId)
    {
        Loan storage loan = loans[_loanId];

        require(!loan.collateralClaimed, "CollateralizedLoan: collateral already claimed");
        require(block.timestamp > loan.dueDate, "CollateralizedLoan: loan not yet due");

        address payable recipient;

        if (loan.isFunded) {
            // Loan defaulted: the lender gets the collateral.
            require(msg.sender == loan.lender, "CollateralizedLoan: only lender can claim");
            recipient = loan.lender;
        } else {
            // Loan was never funded: the borrower can reclaim their own collateral.
            require(msg.sender == loan.borrower, "CollateralizedLoan: only borrower can reclaim");
            recipient = loan.borrower;
        }

        loan.collateralClaimed = true;

        emit CollateralClaimed(_loanId, recipient, loan.collateralAmount);

        (bool sent, ) = recipient.call{value: loan.collateralAmount}("");
        require(sent, "CollateralizedLoan: failed to send collateral");
    }

    // ---------------------------------------------------------------------
    // View helpers
    // ---------------------------------------------------------------------

    /// @notice Returns the full stored details for a given loan.
    function getLoan(uint256 _loanId) external view returns (Loan memory) {
        return loans[_loanId];
    }

    /// @notice Returns the total ETH (principal + interest) required to repay a loan.
    function getRepaymentAmount(uint256 _loanId) external view returns (uint256) {
        Loan memory loan = loans[_loanId];
        uint256 interest = (loan.loanAmount * loan.interestRateBps) / BASIS_POINTS;
        return loan.loanAmount + interest;
    }
}
