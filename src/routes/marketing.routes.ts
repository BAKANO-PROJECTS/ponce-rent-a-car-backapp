import { Router } from "express";
import * as controller from "../controllers/marketing.controller";
import { authMiddleware } from "../middlewares/auth.middleware";
import { staffMiddleware } from "../middlewares/staff.middleware";
import { adminMiddleware } from "../middlewares/admin.middleware";
import { auditMiddleware } from "../middlewares/audit.middleware";

const router = Router();
const admins = [authMiddleware, staffMiddleware, adminMiddleware];

router.post("/public/marketing/visit", controller.visit);
router.get("/admin/marketing", ...admins, controller.report);
router.post("/admin/marketing/spend", ...admins, auditMiddleware, controller.spend);

export default router;
