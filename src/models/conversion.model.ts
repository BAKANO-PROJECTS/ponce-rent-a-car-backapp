import mongoose, { Schema, Types } from "mongoose";

export type ConversionKind = "confirmed" | "purchase" | "refund";
export type Destination = "ga4" | "meta" | "ads";

export interface IConversion {
  _id: string;
  reservation: Types.ObjectId;
  payment?: Types.ObjectId;
  destination: Destination;
  target: string;
  kind: ConversionKind;
  at: Date;
  state: "pending" | "processing" | "sent" | "failed" | "skipped";
  attempts: number;
  nextAttempt: Date;
  httpStatus?: number;
  revokedAt?: Date;
}

// El _id integra destino, hito y reserva o pago. MongoDB impide dos altas
// incluso entre instancias Vercel. Sin claves, datos de contacto ni respuestas.
const conversionSchema = new Schema<IConversion>(
  {
    _id: { type: String, required: true },
    reservation: { type: Schema.Types.ObjectId, required: true },
    payment: Schema.Types.ObjectId,
    destination: { type: String, required: true },
    target: { type: String, required: true },
    kind: { type: String, required: true },
    at: { type: Date, required: true },
    state: { type: String, default: "pending" },
    attempts: { type: Number, default: 0 },
    nextAttempt: { type: Date, default: Date.now },
    httpStatus: Number,
    revokedAt: Date,
  },
  { timestamps: true },
);
conversionSchema.index({ state: 1, nextAttempt: 1 });

export const Conversion =
  mongoose.models.Conversion || mongoose.model<IConversion>("Conversion", conversionSchema);
