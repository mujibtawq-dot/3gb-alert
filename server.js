function broadcastAlertPayload(payload) {
  broadcastAlert(payload);
}

function matchAndTriggerGiftAlert(data, savedAlerts = []) {
  const incomingGiftName = String(data.giftName || "").trim().toLowerCase();
  const repeatCount = Number(data.repeatCount || 1);

  const matchedSpecific = savedAlerts.find(
    (item) =>
      item &&
      item.eventType === "specific_gift" &&
      String(item.giftName || "").trim().toLowerCase() === incomingGiftName &&
      repeatCount >= Number(item.minCount || 1)
  );

  if (matchedSpecific) {
    broadcastAlertPayload({
      type: "alert",
      alert: matchedSpecific,
      meta: {
        username: data.uniqueId || "",
        nickname: data.nickname || "",
        giftName: data.giftName || "",
        repeatCount
      }
    });
    return true;
  }

  const matchedGeneral = savedAlerts.find((item) => item && item.eventType === "gift");
  if (matchedGeneral) {
    broadcastAlertPayload({
      type: "alert",
      alert: matchedGeneral,
      meta: {
        username: data.uniqueId || "",
        nickname: data.nickname || "",
        giftName: data.giftName || "",
        repeatCount
      }
    });
    return true;
  }

  return false;
}
