import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

const campaign = {
  day: { type: String, required: true, index: true },
  source: { type: String, required: true },
  campaign: { type: String, required: true },
};

// Una visita diaria por referencia, incluso si la consulta llega antes que la visita.
const visit = new Schema({
  ...campaign,
  visitId: { type: String, required: true },
  browserKey: { type: String, select: false },
  medium: { type: String, default: "" },
  availability: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});
visit.index({ visitId: 1, day: -1 }, { unique: true });

const spend = new Schema({
  ...campaign,
  amount: { type: Number, required: true, min: 0 },
  revision: { type: Number, required: true },
  history: [{ _id: false, amount: Number, actor: String, at: Date }],
});
spend.index({ day: 1, source: 1, campaign: 1 }, { unique: true });

export const MarketingVisit: Model<InferSchemaType<typeof visit>> =
  mongoose.models.MarketingVisit || mongoose.model("MarketingVisit", visit);
export const MarketingSpend: Model<InferSchemaType<typeof spend>> =
  mongoose.models.MarketingSpend || mongoose.model("MarketingSpend", spend);
