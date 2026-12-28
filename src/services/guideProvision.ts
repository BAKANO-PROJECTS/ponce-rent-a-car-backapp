import { env } from "../config/env";
import { User } from "../models/user.model";
import { guideAccounts } from "./guide";

// Alta única de las dos cuentas autorizadas. La versión evita rotar la clave
// dos veces en arranques concurrentes y revoca las sesiones anteriores.
export async function provisionGuideAccounts() {
  if (!env.GUIDE_SETUP) return;
  const hashes: unknown = JSON.parse(env.GUIDE_SETUP);
  if (!Array.isArray(hashes) || hashes.length !== guideAccounts.length ||
      !hashes.every(hash => typeof hash === "string" && /^\$2b\$12\$[./A-Za-z0-9]{53}$/.test(hash))) {
    throw new Error("Configuración de alta inválida");
  }
  for (const [index, email] of guideAccounts.entries()) {
    const existing = await User.findOne({ email }).select("accountType sessionVersion");
    if (existing?.sessionVersion || existing?.accountType === "customer") continue;
    const values = { accountType: "admin", isActive: true, password: hashes[index], sessionVersion: 1 };
    if (existing) {
      await User.updateOne(
        { _id: existing._id, accountType: existing.accountType, sessionVersion: { $in: [0, null] } },
        { $set: values },
      );
    } else {
      await User.updateOne({ email }, {
        $setOnInsert: { email, name: index === 0 ? "Ponce’s Rent a Car" : "Diego Reyes", ...values },
      }, { upsert: true });
    }
  }
}
