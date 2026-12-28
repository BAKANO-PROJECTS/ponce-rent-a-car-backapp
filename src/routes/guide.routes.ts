import { Router } from "express";
import { adminMiddleware } from "../middlewares/admin.middleware";
import { AuthRequest } from "../types/AuthRequest";
import { guide, guideAccounts } from "../services/guide";

const router = Router();

router.get("/guia", adminMiddleware, (req: AuthRequest, res) => {
  res.set("Cache-Control", "private, no-store");
  res.set("X-Robots-Tag", "noindex, nofollow");
  if (!guideAccounts.includes(req.user?.email.toLowerCase() ?? "")) {
    res.status(403).json({ message: "Esta guía requiere acceso autorizado." });
    return;
  }
  res.json(guide);
});

export default router;
