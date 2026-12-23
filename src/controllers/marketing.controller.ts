import { Request, Response } from "express";
import { AuthRequest } from "../types/AuthRequest";
import { recordVisit, saveSpend } from "../services/marketing.service";
import { marketingReport } from "../services/marketingReport.service";

export async function visit(req: Request, res: Response) {
  if (Buffer.byteLength(JSON.stringify(req.body || {})) > 8192) {
    res.status(413).end();
    return;
  }
  await recordVisit(req.body, req.ip || "");
  res.status(204).end();
}

export async function report(req: Request, res: Response) {
  res.set("Cache-Control", "private, no-store");
  res.json(await marketingReport(req.query.from, req.query.to));
}

export async function spend(req: AuthRequest, res: Response) {
  res.json(await saveSpend(req.body, req.user!.userId));
}
