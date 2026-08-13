const verificationButton = document.querySelector("#run-verification");
const verificationStatus = document.querySelector("#verification-status");

if (verificationButton && verificationStatus) {
  verificationButton.addEventListener("click", () => {
    verificationStatus.textContent = "Verified";
    verificationStatus.classList.add("verified");
  });
}
