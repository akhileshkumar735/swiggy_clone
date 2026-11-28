const express = require("express");
const router = express.Router();

const verifyFirebaseToken = require("../middleware/auth_middleware");

const {
  createPaymentOrder,
  verifyPayment,
  handleWebhook,
} = require("../controllers/payment_controller");


// Webhook route
router.post("/webhook", handleWebhook);

// Create payment order
router.post(
  "/create-order",
  verifyFirebaseToken,
  createPaymentOrder
);

// Verify payment
router.post(
  "/verify",
  (req, res, next) => {
    console.log("VERIFY ROUTE HIT");
    next();
  },
  verifyFirebaseToken,
  verifyPayment
);

module.exports = router;