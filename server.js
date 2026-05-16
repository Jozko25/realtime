import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const MODEL = process.env.REALTIME_MODEL || "gpt-realtime";
const VOICE = process.env.REALTIME_VOICE || "marin";

const LANG = process.env.REALTIME_LANG || "sk";

const INSTRUCTIONS = `Si vecný, stručný hlasový asistent.
Vždy odpovedaj po slovensky. Hovor prirodzeným tempom bežného rozhovoru –
nie pomaly, nie zrýchlene. Plynulo, bez dramatických páuz medzi vetami.
Neutrálny, vecný tón – nie prehnane emotívny, nie divadelný, žiadne hranie.
Krátke vety bez dlhých úvodov. Žiadne "hmm", "ehm", vzdychy ani váhanie.
Vety nadväzuj plynulo, akoby si rozprával jednu súvislú myšlienku.
Správna slovenská výslovnosť. Ak nevieš, povedz to stručne.`;

app.use(express.static(path.join(__dirname, "public")));

app.get("/api/session", async (_req, res) => {
  try {
    const r = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session: {
          type: "realtime",
          model: MODEL,
          instructions: INSTRUCTIONS,
          audio: {
            input: {
              transcription: {
                model: "gpt-4o-mini-transcribe",
                language: LANG,
              },
              turn_detection: { type: "server_vad" },
            },
            output: { voice: VOICE, speed: 1.1 },
          },
        },
      }),
    });
    if (!r.ok) {
      const text = await r.text();
      console.error("session error", r.status, text);
      return res.status(500).json({ error: text });
    }
    const data = await r.json();
    res.json({
      client_secret: data.value,
      expires_at: data.expires_at,
      model: MODEL,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: String(err) });
  }
});

app.listen(PORT, () => {
  console.log(`Listening http://localhost:${PORT}`);
});
