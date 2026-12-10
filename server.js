const http = require("http");
const fs = require("fs");
const path = require("path");
const tiktokPkg = require("tiktok-live-connector");
const WebcastPushConnection =
  tiktokPkg.WebcastPushConnection ||
  tiktokPkg.TikTokLiveConnection ||
  tiktokPkg.default ||
  tiktokPkg;

const PORT = Number(process.env.PORT) || 3000;
const TIKTOK_USERNAME = process.env.TIKTOK_USERNAME || "3gb00";
const PUSH_SECRET = process.env.PUSH_SECRET || "";
const CACHE_DIR = path.join(__dirname, "drive-cache");

if (!fs.existsSync(CACHE_DIR)) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

let currentConfig = { channel: TIKTOK_USERNAME, rules: [] };
let currentAccessToken = null;
let lastLikesTotal = 0;
let isTikTokConnected = false;
let currentRoomId = null;
const lastTriggeredMap = new Map();
const sseClients = new Set();

function broadcastToClients(dataObj) {
  const payload = JSON.stringify(dataObj);
  for (const res of sseClients) {
    res.write(`data: ${payload}\n\n`);
  }
}

function canTriggerRule(rule) {
  const cooldownSec = Number(rule.cooldown || 0);
  if (cooldownSec <= 0) return true;
  const now = Date.now();
  const lastTime = lastTriggeredMap.get(rule.id) || 0;
  if (now - lastTime < cooldownSec * 1000) {
    return false;
  }
  lastTriggeredMap.set(rule.id, now);
  return true;
}

function broadcastAlert(rule) {
  if (!canTriggerRule(rule)) return;
  const ext = path.extname(rule.fileName || ".webm") || ".webm";
  broadcastToClients({
    type: "alert",
    ruleId: rule.id,
    duration: Number(rule.duration) || 5,
    position: rule.position || "center",
    videoUrl: `/api/media/${rule.fileId}?ext=${encodeURIComponent(ext)}`
  });
}

async function ensureCachedVideo(fileId, fileName) {
  const ext = path.extname(fileName || ".webm") || ".webm";
  const localFile = path.join(CACHE_DIR, `${fileId}${ext}`);
  if (fs.existsSync(localFile) && fs.statSync(localFile).size > 0) {
    return localFile;
  }
  if (!currentAccessToken) {
    throw new Error("لا يوجد رمز وصول نشط لتحميل الفيديو من Google Drive");
  }
  const driveUrl = `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`;
  const resp = await fetch(driveUrl, {
    headers: { Authorization: `Bearer ${currentAccessToken}` }
  });
  if (!resp.ok) {
    throw new Error(`فشل تحميل الفيديو من Drive (${resp.status})`);
  }
  const arrayBuf = await resp.arrayBuffer();
  fs.writeFileSync(localFile, Buffer.from(arrayBuf));
  return localFile;
}

function handleTikTokEvent(eventType, eventData) {
  const rules = Array.isArray(currentConfig.rules) ? currentConfig.rules : [];

  for (const rule of rules) {
    if (rule.type === "join" && eventType === "member") {
      const incomingUser = String(eventData.uniqueId || "").trim().toLowerCase();
      const targetUser = String(rule.value || "").trim().replace(/^@/, "").toLowerCase();
      if (incomingUser && incomingUser === targetUser) {
        broadcastAlert(rule);
      }
    }

    if (rule.type === "likes" && eventType === "like") {
      const totalLikes = Number(eventData.totalLikeCount || 0);
      const targetLikes = Number(rule.value || 0);
      if (targetLikes > 0 && lastLikesTotal < targetLikes && totalLikes >= targetLikes) {
        broadcastAlert(rule);
      }
      if (totalLikes > lastLikesTotal) lastLikesTotal = totalLikes;
    }

    if (rule.type === "gift" && eventType === "gift") {
      const giftName = String(eventData.giftName || "").trim().toLowerCase();
      const targetGift = String(rule.value || "").trim().toLowerCase();
      if (giftName && giftName === targetGift) {
        broadcastAlert(rule);
      }
    }
  }
}

function startTikTokListener() {
  if (typeof WebcastPushConnection !== "function") {
    console.error("تعذر تهيئة WebcastPushConnection من مكتبة tiktok-live-connector");
    return;
  }

  const connection = new WebcastPushConnection(TIKTOK_USERNAME, {
    processInitialData: true
  });

  connection.connect().then(state => {
    isTikTokConnected = true;
    currentRoomId = state.roomId;
    lastLikesTotal = 0;
    console.log(`Connected to TikTok LIVE: @${TIKTOK_USERNAME} (Room ID: ${state.roomId})`);
    broadcastToClients({ type: "tiktok-status", connected: true, roomId: state.roomId });
  }).catch(err => {
    isTikTokConnected = false;
    currentRoomId = null;
    console.log(`Waiting for @${TIKTOK_USERNAME} LIVE... (${err.message || err})`);
    broadcastToClients({ type: "tiktok-status", connected: false });
    setTimeout(startTikTokListener, 15000);
  });

  connection.on("member", (data) => handleTikTokEvent("member", data));
  connection.on("like", (data) => handleTikTokEvent("like", data));
  connection.on("gift", (data) => handleTikTokEvent("gift", data));

  connection.on("disconnected", () => {
    isTikTokConnected = false;
    currentRoomId = null;
    console.log("Disconnected from TikTok LIVE. Retrying in 10s...");
    broadcastToClients({ type: "tiktok-status", connected: false });
    setTimeout(startTikTokListener, 10000);
  });

  connection.on("error", (err) => {
    console.error("TikTok connector error:", err.message || err);
  });
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => { body += chunk.toString("utf8"); });
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); }
      catch (e) { reject(e); }
    });
  });
}

function setCorsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-push-secret");
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(res);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || `localhost:${PORT}`}`);
  const pathname = parsedUrl.pathname;

  if (pathname === "/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive"
    });
    res.write(`data: ${JSON.stringify({ type: "tiktok-status", connected: isTikTokConnected, roomId: currentRoomId })}\n\n`);
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
    return;
  }

  if (pathname === "/api/status") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({
      ok: true,
      channel: TIKTOK_USERNAME,
      tiktokConnected: isTikTokConnected,
      roomId: currentRoomId,
      rulesCount: (currentConfig.rules || []).length
    }));
  }

  if (pathname === "/api/sync-config" && req.method === "POST") {
    try {
      const body = await parseJsonBody(req);
      if (body.accessToken) currentAccessToken = body.accessToken;
      if (body.config) currentConfig = body.config;

      for (const rule of (currentConfig.rules || [])) {
        ensureCachedVideo(rule.fileId, rule.fileName).catch(() => {});
      }

      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: false, message: err.message }));
    }
  }

  if (pathname === "/api/push-event" && req.method === "POST") {
    if (PUSH_SECRET && req.headers["x-push-secret"] !== PUSH_SECRET) {
      res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: false, message: "مفتاح التحقق غير صحيح" }));
    }
    try {
      const body = await parseJsonBody(req);
      handleTikTokEvent(body.eventType, body.data || {});
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: false, message: err.message }));
    }
  }

  if (pathname === "/api/test-alert") {
    const firstRule = (currentConfig.rules || [])[0];
    if (!firstRule) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: false, message: "لا يوجد أمر محفوظ في القائمة." }));
    }
    try {
      await ensureCachedVideo(firstRule.fileId, firstRule.fileName);
      const ext = path.extname(firstRule.fileName || ".webm") || ".webm";
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({
        ok: true,
        duration: Number(firstRule.duration) || 5,
        position: firstRule.position || "center",
        videoUrl: `/api/media/${firstRule.fileId}?ext=${encodeURIComponent(ext)}`
      }));
    } catch (err) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: false, message: err.message }));
    }
  }

  if (pathname.startsWith("/api/media/")) {
    const fileId = pathname.replace("/api/media/", "").trim();
    const ext = parsedUrl.searchParams.get("ext") || ".webm";
    const localFile = path.join(CACHE_DIR, `${fileId}${ext}`);

    try {
      if (!fs.existsSync(localFile)) {
        await ensureCachedVideo(fileId, `video${ext}`);
      }
      const mimeTypes = {
        ".webm": "video/webm",
        ".mov": "video/quicktime",
        ".mp4": "video/mp4"
      };
      res.writeHead(200, { "Content-Type": mimeTypes[ext.toLowerCase()] || "application/octet-stream" });
      return fs.createReadStream(localFile).pipe(res);
    } catch (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("تعذر تحميل ملف الفيديو");
    }
  }

  const targetPage = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.join(__dirname, targetPage);
  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
      return res.end("<h1>الصفحة غير موجودة</h1>");
    }
    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes = {
      ".html": "text/html; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8"
    };
    res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
    res.end(content);
  });
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`المنفذ ${PORT} مستخدم حالياً.`);
  } else {
    console.error("Server error:", err.message || err);
  }
});

server.listen(PORT, () => {
  console.log(`3gb اليرت يعمل على المنفذ ${PORT}`);
  startTikTokListener();
});