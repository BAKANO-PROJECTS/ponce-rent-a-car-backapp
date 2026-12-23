import express from "express";
import cors from "cors";
import http from "http";
import routerApi from "./routes";
import { env } from "./config/env";
import { globalErrorHandler } from "./middlewares/globalErrorHandler.middleware";

const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    // Sin Origin (curl, server-to-server, Vercel Cron) se deja pasar.
    if (!origin || origin === env.FRONTEND_URL.replace(/\/+$/, "")) {
      callback(null, true);
    } else {
      callback(null, false);
    }
  },
  credentials: true,
};

export function createApp() {
  const app = express();
  // Vercel termina TLS en su proxy: sin esto req.protocol sería "http" y las URLs de /public/media saldrían mal.
  app.set("trust proxy", 1);

  app.use(cors(corsOptions));
  app.use("/api/public/marketing", express.json({ limit: "4kb" }));
  // Se guarda el cuerpo crudo: Meta firma el webhook de WhatsApp sobre los bytes exactos.
  app.use(
    express.json({
      limit: "50mb",
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  app.get("/", (_req, res) => {
    res.send("Server is alive");
  });

  routerApi(app);

  app.use(globalErrorHandler);

  const server = http.createServer(app);

  return { app, server };
}
