const driveAlertsCache = [];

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
