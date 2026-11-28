
const razorpay = require("../config/razorpay");
const { db } = require("../config/firebase_admin");

const {
  savePaymentRecord,
  getPaymentRecord,
  updatePaymentRecord,
  processWebhookEvent,
} = require("../services/payment_service");

const {
  verifyPaymentSignature,
  verifyWebhookSignature,
} = require("../utils/payment_utils");

const { sendNotification } = require("../services/notification_service");

// ==========================================
// 1. CREATE PAYMENT ORDER
// ==========================================

const createPaymentOrder = async (req, res) => {
  try {
    const { amount, appOrderId } = req.body;
    const userId = req.user.uid;

    // Validate request
    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      !appOrderId ||
      typeof appOrderId !== "string"
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid amount in paise and appOrderId are required",
      });
    }

    // Check whether payment order already exists
    const existing = await db
      .collection("payment_transactions")
      .where("appOrderId", "==", appOrderId)
      .limit(1)
      .get();

    if (!existing.empty) {
      const record = existing.docs[0].data();

      if (record.userId !== userId) {
        return res.status(403).json({
          success: false,
          message: "Order does not belong to this user",
        });
      }

      return res.status(409).json({
        success: false,
        message: "Payment order already exists for this app order",
      });
    }

    // Create Razorpay order
    const razorpayOrder = await razorpay.orders.create({
      amount,
      currency: "INR",
      receipt: `receipt_${Date.now()}`,
      notes: {
        firebaseUserId: userId,
        appOrderId,
      },
    });

    // Save payment record in Firestore
    await savePaymentRecord(
      razorpayOrder,
      userId,
      appOrderId
    );

    return res.status(201).json({
      success: true,
      message: "Payment order created",
      data: {
        razorpayOrderId: razorpayOrder.id,
        amount: razorpayOrder.amount,
        currency: razorpayOrder.currency,
        keyId: process.env.RAZORPAY_KEY_ID,
      },
    });
  } catch (error) {
    console.error("Create Order Error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to create payment order",
    });
  }
};

// ==========================================
// 2. VERIFY PAYMENT
// ==========================================

const verifyPayment = async (req, res) => {
  console.log("========== VERIFY PAYMENT API HIT ==========");

  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    } = req.body;

    const userId = req.user.uid;

    // Validate request
    if (
      !razorpay_order_id ||
      !razorpay_payment_id ||
      !razorpay_signature
    ) {
      return res.status(400).json({
        success: false,
        message: "Payment verification details are required",
      });
    }

    // Get payment record
    const record = await getPaymentRecord(razorpay_order_id);

    if (!record || record.userId !== userId) {
      return res.status(404).json({
        success: false,
        message: "Payment order not found",
      });
    }

    // Verify Razorpay payment signature
    const isValid = verifyPaymentSignature(
      record.razorpayOrderId,
      razorpay_payment_id,
      razorpay_signature
    );

    if (!isValid) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment signature",
      });
    }

    // Fetch payment details directly from Razorpay
    const payment = await razorpay.payments.fetch(
      razorpay_payment_id
    );

    // Validate payment details
    if (
      payment.order_id !== record.razorpayOrderId ||
      payment.amount !== record.amount ||
      payment.currency !== record.currency
    ) {
      return res.status(400).json({
        success: false,
        message: "Payment details do not match",
      });
    }

    // Payment must be captured
    if (payment.status !== "captured") {
      return res.status(202).json({
        success: true,
        message: "Payment is not captured yet",
        paymentStatus: payment.status,
      });
    }

    // Update Firestore payment record
    await updatePaymentRecord(razorpay_order_id, {
      paymentId: razorpay_payment_id,
      paymentStatus: "paid",
      verifiedBy: "checkout",
    });

    // ==========================================
    // SEND DUPLICATE-PROOF NOTIFICATION
    // ==========================================

    try {
      console.log("SENDING PAYMENT NOTIFICATION...");

      const notificationResult = await sendNotification({
        userId: userId,
        title: "Payment Successful!",
        body: "Your payment was successful. Your order has been confirmed.",
        type: "order",
        orderId: record.appOrderId,

        // Same payment order always gets the same notification ID
        notificationId: `payment_${razorpay_order_id}`,
      });

      console.log(
        "PAYMENT NOTIFICATION RESULT:",
        notificationResult
      );
    } catch (notificationError) {
      // Notification failure should not fail payment verification
      console.error(
        "Payment notification error:",
        notificationError
      );
    }

    // ==========================================
    // SUCCESS RESPONSE
    // ==========================================

    return res.status(200).json({
      success: true,
      message: "Payment verified successfully",
      data: {
        appOrderId: record.appOrderId,
        razorpayOrderId: razorpay_order_id,
        paymentId: razorpay_payment_id,
        paymentStatus: "paid",
      },
    });
  } catch (error) {
    console.error("Verify Payment Error:", error);

    return res.status(500).json({
      success: false,
      message: "Payment verification failed",
    });
  }
};

// ==========================================
// 3. RAZORPAY WEBHOOK
// ==========================================

const handleWebhook = async (req, res) => {
  console.log("========== RAZORPAY WEBHOOK HIT ==========");

  try {
    // 1. Read Razorpay headers
    const signature = req.headers["x-razorpay-signature"];
    const eventId = req.headers["x-razorpay-event-id"];

    // 2. Validate webhook request
    if (
      !signature ||
      !eventId ||
      !Buffer.isBuffer(req.body)
    ) {
      return res.status(400).send("Invalid webhook request");
    }

    // 3. Verify webhook signature
    const isValid = verifyWebhookSignature(
      req.body,
      signature
    );

    if (!isValid) {
      return res.status(400).send("Invalid webhook signature");
    }

    // 4. Parse webhook payload
    const event = JSON.parse(req.body.toString("utf8"));

    // Process only payment-level events
    if (
      event.event !== "payment.captured" &&
      event.event !== "payment.failed"
    ) {
      return res.status(200).json({
        received: true,
        message: "Event acknowledged",
      });
    }

    const paymentEntity = event.payload?.payment?.entity;

    if (!paymentEntity) {
      return res.status(400).send("Payment details missing");
    }

    const razorpayOrderId = paymentEntity.order_id;

    if (!razorpayOrderId) {
      return res.status(400).send("Razorpay order ID missing");
    }

    // 5. Get payment record
    const record = await getPaymentRecord(razorpayOrderId);

    if (!record) {
      console.error(
        "Payment record not found:",
        razorpayOrderId
      );

      return res.status(500).send("Payment record not found");
    }

    // 6. Validate payment details
    if (
      paymentEntity.amount !== record.amount ||
      paymentEntity.currency !== record.currency ||
      paymentEntity.order_id !== record.razorpayOrderId
    ) {
      return res.status(400).send("Payment details mismatch");
    }

    // 7. Prepare payment update
    let paymentData;

    if (event.event === "payment.captured") {
      if (paymentEntity.status !== "captured") {
        return res.status(400).send("Payment is not captured");
      }

      paymentData = {
        paymentStatus: "paid",
        paymentId: paymentEntity.id,
        verifiedBy: "webhook",
        webhookEvent: event.event,
      };
    } else {
      paymentData = {
        paymentStatus: "failed",
        paymentId: paymentEntity.id,
        webhookEvent: event.event,
      };
    }

    // 8. Process webhook event
    const result = await processWebhookEvent(
      eventId,
      razorpayOrderId,
      paymentData
    );

    console.log("Webhook processed:", {
      eventId,
      razorpayOrderId,
      result,
    });

    // ==========================================
    // 9. SEND PAYMENT SUCCESS NOTIFICATION
    // ==========================================

    if (event.event === "payment.captured") {
      try {
        console.log("SENDING WEBHOOK PAYMENT NOTIFICATION...");

        const notificationResult = await sendNotification({
          userId: record.userId,
          title: "Payment Successful!",
          body: "Your payment was successful. Your order has been confirmed.",
          type: "order",
          orderId: record.appOrderId,

          // Same ID as verifyPayment()
          notificationId: `payment_${razorpayOrderId}`,
        });

        console.log(
          "WEBHOOK NOTIFICATION RESULT:",
          notificationResult
        );
      } catch (notificationError) {
        console.error(
          "Webhook notification error:",
          notificationError
        );
      }
    }

    // 10. Webhook response
    return res.status(200).json({
      received: true,
      duplicate: result.duplicate === true,
    });

  } catch (error) {
    console.error("Webhook Error:", error);

    return res.status(500).send("Webhook processing failed");
  }
};

// ==========================================
// 4. EXPORT CONTROLLERS
// ==========================================

module.exports = {
  createPaymentOrder,
  verifyPayment,
  handleWebhook,
};
