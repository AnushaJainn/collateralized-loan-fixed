// Deployment script for CollateralizedLoan.
// Usage:
//   Local (in-memory hardhat network):   npx hardhat run scripts/deploy.js
//   Sepolia testnet:                     npx hardhat run scripts/deploy.js --network sepolia
const hre = require("hardhat");

async function main() {
  const [deployer] = await hre.ethers.getSigners();

  console.log("Deploying CollateralizedLoan with account:", deployer.address);

  const balance = await hre.ethers.provider.getBalance(deployer.address);
  console.log("Account balance:", hre.ethers.formatEther(balance), "ETH");

  const CollateralizedLoan = await hre.ethers.getContractFactory("CollateralizedLoan");
  const collateralizedLoan = await CollateralizedLoan.deploy();

  await collateralizedLoan.waitForDeployment();

  const address = await collateralizedLoan.getAddress();
  console.log("CollateralizedLoan deployed to:", address);
  console.log(
    "Once the deployment transaction has a few confirmations, verify with:\n" +
      `  npx hardhat verify --network sepolia ${address}`
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
