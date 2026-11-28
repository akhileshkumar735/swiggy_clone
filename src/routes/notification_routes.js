
const express = require("express");
const router = express.Router();

const verifyFirebaseToken = require("../middleware/auth_middleware");

const {
  sendTestNotification,
} = require("../controllers/notification_controller");

// Test notification API
router.post("/test", verifyFirebaseToken, sendTestNotification);

module.exports = router;
