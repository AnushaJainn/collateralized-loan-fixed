const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

describe("CollateralizedLoan", function () {
  // Common values reused across tests.
  const COLLATERAL_AMOUNT = ethers.parseEther("1"); // 1 ETH collateral == 1 ETH loan
  const INTEREST_RATE_BPS = 500; // 5.00%
  const DURATION_SECONDS = 7 * 24 * 60 * 60; // 7 days

  /// Deploys a fresh contract before each test so tests don't leak state into each other.
  async function deployContractFixture() {
    const [deployer, borrower, lender, other] = await ethers.getSigners();

    const CollateralizedLoan = await ethers.getContractFactory("CollateralizedLoan");
    const collateralizedLoan = await CollateralizedLoan.deploy();
    await collateralizedLoan.waitForDeployment();

    return { collateralizedLoan, deployer, borrower, lender, other };
  }

  /// Helper: requests a loan from `borrower` and returns the loanId plus the tx.
  async function requestLoan(collateralizedLoan, borrower) {
    const tx = await collateralizedLoan
      .connect(borrower)
      .depositCollateralAndRequestLoan(INTEREST_RATE_BPS, DURATION_SECONDS, {
        value: COLLATERAL_AMOUNT,
      });
    const receipt = await tx.wait();
    // loanId 0 for the first loan created in a fresh contract
    return { tx, receipt, loanId: 0n };
  }

  // -----------------------------------------------------------------------
  // 1. Deployment
  // -----------------------------------------------------------------------
  describe("Deployment", function () {
    it("should deploy successfully and have a defined address", async function () {
      const { collateralizedLoan } = await deployContractFixture();
      const address = await collateralizedLoan.getAddress();
      expect(address).to.be.properAddress;
      expect(address).to.not.equal(ethers.ZeroAddress);
    });

    it("should start with nextLoanId at 0", async function () {
      const { collateralizedLoan } = await deployContractFixture();
      expect(await collateralizedLoan.nextLoanId()).to.equal(0);
    });
  });

  // -----------------------------------------------------------------------
  // 2. Deposit Collateral and Request a Loan
  // -----------------------------------------------------------------------
  describe("depositCollateralAndRequestLoan", function () {
    it("should record the loan and emit LoanRequested with correct parameters", async function () {
      const { collateralizedLoan, borrower } = await deployContractFixture();

      await expect(
        collateralizedLoan
          .connect(borrower)
          .depositCollateralAndRequestLoan(INTEREST_RATE_BPS, DURATION_SECONDS, {
            value: COLLATERAL_AMOUNT,
          })
      )
        .to.emit(collateralizedLoan, "LoanRequested")
        .withArgs(
          0,
          borrower.address,
          COLLATERAL_AMOUNT,
          COLLATERAL_AMOUNT,
          INTEREST_RATE_BPS,
          anyUint()
        );

      const loan = await collateralizedLoan.getLoan(0);
      expect(loan.borrower).to.equal(borrower.address);
      expect(loan.collateralAmount).to.equal(COLLATERAL_AMOUNT);
      expect(loan.loanAmount).to.equal(COLLATERAL_AMOUNT);
      expect(loan.isFunded).to.equal(false);
      expect(await collateralizedLoan.nextLoanId()).to.equal(1);
    });

    it("should revert if no collateral (msg.value) is sent", async function () {
      const { collateralizedLoan, borrower } = await deployContractFixture();
      await expect(
        collateralizedLoan
          .connect(borrower)
          .depositCollateralAndRequestLoan(INTEREST_RATE_BPS, DURATION_SECONDS, { value: 0 })
      ).to.be.revertedWith("CollateralizedLoan: collateral must be > 0");
    });
  });

  // -----------------------------------------------------------------------
  // 3. Fund a Loan
  // -----------------------------------------------------------------------
  describe("fundLoan", function () {
    it("should mark the loan as funded, record the lender, and forward funds to the borrower", async function () {
      const { collateralizedLoan, borrower, lender } = await deployContractFixture();
      const { loanId } = await requestLoan(collateralizedLoan, borrower);

      const borrowerBalanceBefore = await ethers.provider.getBalance(borrower.address);

      await expect(
        collateralizedLoan.connect(lender).fundLoan(loanId, { value: COLLATERAL_AMOUNT })
      )
        .to.emit(collateralizedLoan, "LoanFunded")
        .withArgs(loanId, lender.address, COLLATERAL_AMOUNT);

      const loan = await collateralizedLoan.getLoan(loanId);
      expect(loan.isFunded).to.equal(true);
      expect(loan.lender).to.equal(lender.address);

      const borrowerBalanceAfter = await ethers.provider.getBalance(borrower.address);
      expect(borrowerBalanceAfter - borrowerBalanceBefore).to.equal(COLLATERAL_AMOUNT);
    });

    it("should revert when funding a nonexistent loan", async function () {
      const { collateralizedLoan, lender } = await deployContractFixture();
      await expect(
        collateralizedLoan.connect(lender).fundLoan(999, { value: COLLATERAL_AMOUNT })
      ).to.be.revertedWith("CollateralizedLoan: loan does not exist");
    });

    it("should revert when funding with an incorrect amount", async function () {
      const { collateralizedLoan, borrower, lender } = await deployContractFixture();
      const { loanId } = await requestLoan(collateralizedLoan, borrower);

      await expect(
        collateralizedLoan
          .connect(lender)
          .fundLoan(loanId, { value: ethers.parseEther("0.5") })
      ).to.be.revertedWith("CollateralizedLoan: incorrect funding amount");
    });

    it("should revert when a loan is funded twice", async function () {
      const { collateralizedLoan, borrower, lender, other } = await deployContractFixture();
      const { loanId } = await requestLoan(collateralizedLoan, borrower);

      await collateralizedLoan.connect(lender).fundLoan(loanId, { value: COLLATERAL_AMOUNT });

      await expect(
        collateralizedLoan.connect(other).fundLoan(loanId, { value: COLLATERAL_AMOUNT })
      ).to.be.revertedWith("CollateralizedLoan: loan already funded");
    });
  });

  // -----------------------------------------------------------------------
  // 4. Repay a Loan
  // -----------------------------------------------------------------------
  describe("repayLoan", function () {
    it("should accept correct repayment, pay the lender, return collateral, and emit events", async function () {
      const { collateralizedLoan, borrower, lender } = await deployContractFixture();
      const { loanId } = await requestLoan(collateralizedLoan, borrower);
      await collateralizedLoan.connect(lender).fundLoan(loanId, { value: COLLATERAL_AMOUNT });

      const repaymentAmount = await collateralizedLoan.getRepaymentAmount(loanId);
      const borrowerCollateralBefore = await ethers.provider.getBalance(borrower.address);

      const tx = await collateralizedLoan
        .connect(borrower)
        .repayLoan(loanId, { value: repaymentAmount });
      const receipt = await tx.wait();
      const gasCost = receipt.gasUsed * receipt.gasPrice;

      await expect(tx)
        .to.emit(collateralizedLoan, "LoanRepaid")
        .withArgs(loanId, borrower.address, repaymentAmount)
        .and.to.emit(collateralizedLoan, "CollateralClaimed")
        .withArgs(loanId, borrower.address, COLLATERAL_AMOUNT);

      const loan = await collateralizedLoan.getLoan(loanId);
      expect(loan.isRepaid).to.equal(true);
      expect(loan.collateralClaimed).to.equal(true);

      // Borrower paid `repaymentAmount` + gas, but got `COLLATERAL_AMOUNT` back.
      const borrowerCollateralAfter = await ethers.provider.getBalance(borrower.address);
      const expectedDelta = COLLATERAL_AMOUNT - repaymentAmount - gasCost;
      expect(borrowerCollateralAfter - borrowerCollateralBefore).to.equal(expectedDelta);
    });

    it("should revert on incorrect repayment amount", async function () {
      const { collateralizedLoan, borrower, lender } = await deployContractFixture();
      const { loanId } = await requestLoan(collateralizedLoan, borrower);
      await collateralizedLoan.connect(lender).fundLoan(loanId, { value: COLLATERAL_AMOUNT });

      await expect(
        collateralizedLoan.connect(borrower).repayLoan(loanId, { value: COLLATERAL_AMOUNT }) // missing interest
      ).to.be.revertedWith("CollateralizedLoan: incorrect repayment amount");
    });

    it("should revert if someone other than the borrower tries to repay", async function () {
      const { collateralizedLoan, borrower, lender, other } = await deployContractFixture();
      const { loanId } = await requestLoan(collateralizedLoan, borrower);
      await collateralizedLoan.connect(lender).fundLoan(loanId, { value: COLLATERAL_AMOUNT });

      const repaymentAmount = await collateralizedLoan.getRepaymentAmount(loanId);
      await expect(
        collateralizedLoan.connect(other).repayLoan(loanId, { value: repaymentAmount })
      ).to.be.revertedWith("CollateralizedLoan: only borrower can repay");
    });

    it("should revert if repayment is attempted after the due date", async function () {
      const { collateralizedLoan, borrower, lender } = await deployContractFixture();
      const { loanId } = await requestLoan(collateralizedLoan, borrower);
      await collateralizedLoan.connect(lender).fundLoan(loanId, { value: COLLATERAL_AMOUNT });

      await time.increase(DURATION_SECONDS + 1);

      const repaymentAmount = await collateralizedLoan.getRepaymentAmount(loanId);
      await expect(
        collateralizedLoan.connect(borrower).repayLoan(loanId, { value: repaymentAmount })
      ).to.be.revertedWith("CollateralizedLoan: loan is past due");
    });
  });

  // -----------------------------------------------------------------------
  // 5. Claim Collateral
  // -----------------------------------------------------------------------
  describe("claimCollateral", function () {
    it("should let the lender claim collateral after default (funded, unpaid, past due)", async function () {
      const { collateralizedLoan, borrower, lender } = await deployContractFixture();
      const { loanId } = await requestLoan(collateralizedLoan, borrower);
      await collateralizedLoan.connect(lender).fundLoan(loanId, { value: COLLATERAL_AMOUNT });

      await time.increase(DURATION_SECONDS + 1);

      const lenderBalanceBefore = await ethers.provider.getBalance(lender.address);

      const tx = await collateralizedLoan.connect(lender).claimCollateral(loanId);
      const receipt = await tx.wait();
      const gasCost = receipt.gasUsed * receipt.gasPrice;

      await expect(tx)
        .to.emit(collateralizedLoan, "CollateralClaimed")
        .withArgs(loanId, lender.address, COLLATERAL_AMOUNT);

      const lenderBalanceAfter = await ethers.provider.getBalance(lender.address);
      expect(lenderBalanceAfter - lenderBalanceBefore).to.equal(COLLATERAL_AMOUNT - gasCost);

      const loan = await collateralizedLoan.getLoan(loanId);
      expect(loan.collateralClaimed).to.equal(true);
    });

    it("should let the borrower reclaim collateral on an unfunded, expired loan", async function () {
      const { collateralizedLoan, borrower } = await deployContractFixture();
      const { loanId } = await requestLoan(collateralizedLoan, borrower);

      await time.increase(DURATION_SECONDS + 1);

      await expect(collateralizedLoan.connect(borrower).claimCollateral(loanId))
        .to.emit(collateralizedLoan, "CollateralClaimed")
        .withArgs(loanId, borrower.address, COLLATERAL_AMOUNT);
    });

    it("should revert if collateral is claimed before the due date", async function () {
      const { collateralizedLoan, borrower, lender } = await deployContractFixture();
      const { loanId } = await requestLoan(collateralizedLoan, borrower);
      await collateralizedLoan.connect(lender).fundLoan(loanId, { value: COLLATERAL_AMOUNT });

      await expect(
        collateralizedLoan.connect(lender).claimCollateral(loanId)
      ).to.be.revertedWith("CollateralizedLoan: loan not yet due");
    });

    it("should revert if a non-lender tries to claim a funded, defaulted loan", async function () {
      const { collateralizedLoan, borrower, lender, other } = await deployContractFixture();
      const { loanId } = await requestLoan(collateralizedLoan, borrower);
      await collateralizedLoan.connect(lender).fundLoan(loanId, { value: COLLATERAL_AMOUNT });

      await time.increase(DURATION_SECONDS + 1);

      await expect(
        collateralizedLoan.connect(other).claimCollateral(loanId)
      ).to.be.revertedWith("CollateralizedLoan: only lender can claim");
    });
  });

  // -----------------------------------------------------------------------
  // 6. General error handling
  // -----------------------------------------------------------------------
  describe("Error handling", function () {
    it("should revert repaying a nonexistent loan", async function () {
      const { collateralizedLoan, borrower } = await deployContractFixture();
      await expect(
        collateralizedLoan.connect(borrower).repayLoan(42, { value: COLLATERAL_AMOUNT })
      ).to.be.revertedWith("CollateralizedLoan: loan does not exist");
    });

    it("should revert claiming collateral on a nonexistent loan", async function () {
      const { collateralizedLoan, lender } = await deployContractFixture();
      await expect(
        collateralizedLoan.connect(lender).claimCollateral(42)
      ).to.be.revertedWith("CollateralizedLoan: loan does not exist");
    });

    it("should revert claiming collateral twice", async function () {
      const { collateralizedLoan, borrower } = await deployContractFixture();
      const { loanId } = await requestLoan(collateralizedLoan, borrower);

      await time.increase(DURATION_SECONDS + 1);
      await collateralizedLoan.connect(borrower).claimCollateral(loanId);

      await expect(
        collateralizedLoan.connect(borrower).claimCollateral(loanId)
      ).to.be.revertedWith("CollateralizedLoan: collateral already claimed");
    });
  });
});

/// Small helper matcher for the `dueDate` argument in event assertions, since its
/// exact value depends on the block timestamp at test-run time.
function anyUint() {
  return (value) => typeof value === "bigint" && value > 0n;
}
