
const { db, messaging } = require("../config/firebase_admin");

const sendNotification = async ({
  userId,
  title,
  body,
  type,
  orderId = null,
  imageUrl = null,
  promoCode = null,
  notificationId = null,
}) => {
  // 1. Use fixed ID if provided, otherwise generate a new ID
 const notificationsRef = db
  .collection("users")
  .doc(userId)
  .collection("notifications");

const notificationRef = notificationId
  ? notificationsRef.doc(notificationId)
  : notificationsRef.doc();

  // 2. Create notification only if it does not already exist
  const wasCreated = await db.runTransaction(async (transaction) => {
    const notificationDoc = await transaction.get(notificationRef);

    if (notificationDoc.exists) {
      return false;
    }

    transaction.create(notificationRef, {
      id: notificationRef.id,
      title,
      body,
      type,
      orderId,
      imageUrl,
      promoCode,
      isRead: false,
      timestamp: new Date(),
      pushStatus: "pending",
    });

    return true;
  });

  // 3. Stop if this notification was already created
  if (!wasCreated) {
    console.log("Duplicate notification skipped:", notificationRef.id);

    return {
      success: true,
      duplicate: true,
      notificationId: notificationRef.id,
    };
  }

  // 4. Get user's FCM tokens
  const tokensSnapshot = await db
    .collection("users")
    .doc(userId)
    .collection("fcmTokens")
    .get();

  if (tokensSnapshot.empty) {
    await notificationRef.update({
      pushStatus: "failed",
      pushError: "No FCM tokens found",
    });

    return {
      success: false,
      message: "No FCM tokens found",
    };
  }

  const tokenDocs = tokensSnapshot.docs;

  const tokens = tokenDocs
    .map((doc) => doc.data().deviceToken)
    .filter((token) => typeof token === "string" && token.length > 0);

  if (tokens.length === 0) {
    await notificationRef.update({
      pushStatus: "failed",
      pushError: "No valid FCM tokens found",
    });

    return {
      success: false,
      message: "No valid FCM tokens found",
    };
  }

  // 5. Send push notification
  const response = await messaging.sendEachForMulticast({
    tokens,
    notification: {
      title,
      body,
    },
    data: {
      notificationId: notificationRef.id,
      type: String(type),
      orderId: orderId ? String(orderId) : "",
    },
    android: {
      priority: "high",
      notification: {
        channelId: "order_notifications",
        sound: "default",
      },
    },
  });

  // 6. Remove invalid tokens
  const invalidTokenErrors = [
    "messaging/invalid-registration-token",
    "messaging/registration-token-not-registered",
  ];

  const deleteTasks = [];

  response.responses.forEach((result, index) => {
    if (
      !result.success &&
      invalidTokenErrors.includes(result.error?.code)
    ) {
      deleteTasks.push(tokenDocs[index].ref.delete());
    }
  });

  await Promise.all(deleteTasks);

  // 7. Update push delivery status
  await notificationRef.update({
    pushStatus: response.successCount > 0 ? "sent" : "failed",
    pushSuccessCount: response.successCount,
    pushFailureCount: response.failureCount,
  });

  return {
    success: response.successCount > 0,
    successCount: response.successCount,
    failureCount: response.failureCount,
    notificationId: notificationRef.id,
  };
};

module.exports = {
  sendNotification,
};
