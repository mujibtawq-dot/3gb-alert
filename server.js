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
      String(item.giftName || "").trim().toLowerCase() === incomingGiftName &&
      repeatCount >= Number(item.minCount || 1)
  );

  if (matchedSpecific) {
    broadcastAlert({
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
    broadcastAlert({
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

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function handleApiRequest(req, res, pathname) {
  if (pathname === "/api/alerts" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({ alerts: driveAlertsCache }));
  }

  if (pathname === "/api/alerts" && req.method === "POST") {
    try {
      const raw = await readRawBody(req);
      const bodyStr = raw.toString("utf8");

      let newAlert = null;
      if ((req.headers["content-type"] || "").includes("application/json")) {
        newAlert = JSON.parse(bodyStr || "{}");
      } else {
        const textMatches = [...bodyStr.matchAll(/name="([^"]+)"\r?\n\r?\n([\s\S]*?)\r?\n--/g)];
        const fields = {};
        for (const m of textMatches) {
          fields[m[1]] = m[2].trim();
        }
        const fileMatch = bodyStr.match(/filename="([^"]+)"/);
        newAlert = {
          id: "alert_" + Date.now(),
          eventType: fields.eventType || "join_user",
          targetUsername: fields.targetUsername || "",
          giftName: fields.giftName || "",
          minCount: Number(fields.minCount || 1),
          durationSec: Number(fields.durationSec || 5),
          position: fields.position || "center",
          cooldownSec: Number(fields.cooldownSec || 0),
          fileName: fileMatch ? fileMatch[1] : "alert.mov"
        };
      }

      if (newAlert) {
        driveAlertsCache.unshift(newAlert);
      }

      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: true, alert: newAlert, alerts: driveAlertsCache }));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ error: "تعذر قراءة بيانات الأمر: " + err.message }));
    }
  }

  const deleteMatch = pathname.match(/^\/api\/alerts\/([^/]+)$/);
  if (deleteMatch && req.method === "DELETE") {
    const targetId = decodeURIComponent(deleteMatch[1]);
    const idx = driveAlertsCache.findIndex((a) => String(a.id) === targetId);
    if (idx !== -1) driveAlertsCache.splice(idx, 1);
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({ ok: true }));
  }

  if (pathname === "/api/overlay/hide" && req.method === "POST") {
    broadcastAlert({ type: "hideAlert" });
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({ ok: true }));
  }

  return false;
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(reqUrl.pathname);

  const handledApi = await handleApiRequest(req, res, pathname);
  if (handledApi !== false) return;

  if (pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({ ok: true, channel: TIKTOK_USERNAME }));
  }

  const targetPage = pathname === "/" ? "/index.html" : pathname;
  const rootDir = path.resolve(__dirname);
  const filePath = path.resolve(rootDir, "." + targetPage);

  if (!filePath.startsWith(rootDir + path.sep) && filePath !== rootDir) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Forbidden");
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
      return res.end("<h1>الصفحة غير موجودة</h1>");
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": mimeTypes[ext] || "application/octet-stream"
    });
    res.end(content);
  });
});

const wss = new WebSocketServer({ server });

wss.on("connection", (ws) => {
  ws.on("message", (rawMessage) => {
    try {
      const msg = JSON.parse(rawMessage.toString());
      if (msg.type === "testAlert" && msg.alert) {
        broadcastAlert({
          type: "alert",
          alert: msg.alert,
          isTest: true
        });
      } else if (msg.type === "hideAlert") {
        broadcastAlert({
          type: "hideAlert"
        });
      }
    } catch (_) {}
  });
});

let tiktokConnection = null;
let reconnectTimer = null;

function scheduleReconnect(delayMs = 20000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startTikTokListener();
  }, delayMs);
}

function startTikTokListener() {
  if (!TIKTOK_USERNAME) return;

  if (typeof TikTokClient !== "function") {
    console.warn(
      "TikTok connector export not a constructor. Available keys:",
      Object.keys(tiktokPkg || {})
    );
    return;
  }

  try {
    if (tiktokConnection && typeof tiktokConnection.disconnect === "function") {
      tiktokConnection.disconnect();
    }
  } catch (_) {}

  try {
    tiktokConnection = new TikTokClient(TIKTOK_USERNAME, {
      processInitialData: false,
      enableExtendedGiftInfo: true
    });
  } catch (err) {
    console.warn("Failed to initialize TikTok client:", err.message || err);
    scheduleReconnect(20000);
    return;
  }

  if (typeof tiktokConnection.connect === "function") {
    tiktokConnection
      .connect()
      .then((state) => {
        const roomId = state && state.roomId ? state.roomId : "unknown";
        console.log(`Connected to TikTok LIVE @${TIKTOK_USERNAME} (roomId: ${roomId})`);
        broadcastAlert({ type: "liveStatus", isLive: true });
      })
      .catch((err) => {
        console.warn(
          `TikTok LIVE @${TIKTOK_USERNAME} not live or unreachable yet:`,
          err && err.message ? err.message : err
        );
        broadcastAlert({ type: "liveStatus", isLive: false });
        scheduleReconnect(20000);
      });
  }

  if (typeof tiktokConnection.on === "function") {
    tiktokConnection.on("disconnected", () => {
      console.warn(`Disconnected from TikTok LIVE @${TIKTOK_USERNAME}, retrying...`);
      broadcastAlert({ type: "liveStatus", isLive: false });
      scheduleReconnect(15000);
    });

    tiktokConnection.on("error", (err) => {
      console.warn("TikTok listener warning:", err && err.message ? err.message : err);
    });

    tiktokConnection.on("member", (data) => {
      broadcastAlert({
        type: "join",
        username: data.uniqueId,
        nickname: data.nickname
      });
    });

    tiktokConnection.on("like", (data) => {
      broadcastAlert({
        type: "like",
        username: data.uniqueId,
        likeCount: data.likeCount,
        totalLikeCount: data.totalLikeCount
      });
    });

    tiktokConnection.on("gift", (data) => {
      if (data.giftType === 1 && !data.repeatEnd) return;
      matchAndTriggerGiftAlert(data, driveAlertsCache);
    });

    tiktokConnection.on("follow", (data) => {
      broadcastAlert({
        type: "follow",
        username: data.uniqueId,
        nickname: data.nickname
      });
    });
  }
}

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`المنفذ ${PORT} مستخدم حالياً.`);
  } else {
    console.error("Server error:", err.message || err);
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`3gb اليرت يعمل على المنفذ ${PORT}`);
  setImmediate(() => {
    startTikTokListener();
  });
});
