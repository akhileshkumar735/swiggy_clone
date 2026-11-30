const { sendNotification } = require("../services/notification_service");

const sendTestNotification = async (req, res) => {
  try {
    const { title, body, orderId } = req.body;

    if (!title || !body) {
      return res.status(400).json({
        success: false,
        message: "Title and body are required",
      });
    }

    const userId = req.user.uid;

    const result = await sendNotification({
      userId,
      title,
      body,
      type: orderId ? "order" : "test",
      orderId: orderId || null,
    });

    return res.status(200).json({
      success: result.success,
      message: "Notification processing completed",
      data: result,
    });
  } catch (error) {
  console.error("Send Test Notification Error:", error);
  console.error("Error Message:", error.message);
  console.error("Error Stack:", error.stack);

  return res.status(500).json({
    success: false,
    message: "Failed to send notification",
    error: error.message,
  });
}
};

module.exports = {
  sendTestNotification,
};