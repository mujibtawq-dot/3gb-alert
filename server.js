const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");
const tiktokPkg = require("tiktok-live-connector");

const PORT = process.env.PORT || 3000;
const TIKTOK_USERNAME = process.env.TIKTOK_USERNAME || "3gb00";

const TikTokClient =
  tiktokPkg.WebcastPushConnection ||
  tiktokPkg.TikTokLiveConnection ||
  tiktokPkg.default ||
  tiktokPkg;

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml"
};

const driveAlertsCache = [];

function broadcastAlert(payload) {
  const message = JSON.stringify(payload);
  wss.clients.forEach((client) => {
    if (client.readyState === 1) {
      client.send(message);
    }
  });
}

function matchAndTriggerGiftAlert(data, savedAlerts = []) {
  const incomingGiftName = String(data.giftName || "").trim().toLowerCase();
  const repeatCount = Number(data.repeatCount || 1);

  const matchedSpecific = savedAlerts.find(
    (item) =>
      item &&
      item.eventType === "specific_gift" &&
      String(item.giftName || "").trim().
