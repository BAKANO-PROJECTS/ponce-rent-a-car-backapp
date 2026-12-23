import { Lead } from "../models/lead.model";
import { MarketingSpend, MarketingVisit } from "../models/marketing.model";
import { Payment } from "../models/payment.model";
import { Reservation } from "../models/reservation.model";
import { campaignKey, period } from "./marketing.service";

interface Campaign {
  source: string;
  campaign: string;
}

interface Booking {
  attribution: Record<string, unknown>;
  status: string;
  total: number;
  approved: number;
}

const ratio = (value: number, base: number) =>
  base ? Math.round((value * 10000) / base) / 100 : null;

class Results {
  visitors = new Set<string>();
  availability = new Set<string>();
  consultedVisits = new Map<string, string>();
  requesting = new Set<string>();
  leads = 0;
  requests = 0;
  confirmed = 0;
  paid = 0;
  revenue = 0;
  spend: number | null = null;
  spendDays = 0;

  visit(id: string, available: boolean, browser = id) {
    this.visitors.add(browser);
    if (available) {
      this.availability.add(browser);
      this.consultedVisits.set(id, browser);
    }
  }

  book({ status, total, approved, attribution }: Booking) {
    this.requests++;
    const visitor =
      typeof attribution?.visitId === "string" && this.consultedVisits.get(attribution.visitId);
    if (visitor) this.requesting.add(visitor);
    if (["cancelled", "expired"].includes(status)) return;
    this.revenue += approved;
    if (!["confirmed", "delivered", "completed"].includes(status)) return;
    this.confirmed++;
    if (total > 0 && approved >= total) this.paid++;
  }

  metrics() {
    return {
      visitors: this.visitors.size,
      availability: this.availability.size,
      leads: this.leads,
      requests: this.requests,
      confirmed: this.confirmed,
      paid: this.paid,
      spend: this.spend,
      spendDays: this.spendDays,
      revenue: this.revenue,
      cpa: this.spend !== null && this.paid ? Math.round(this.spend / this.paid) : null,
      roas: this.spend ? Math.round((this.revenue * 100) / this.spend) / 100 : null,
      availabilityRate: ratio(this.availability.size, this.visitors.size),
      requestRate: ratio(this.requesting.size, this.availability.size),
      confirmationRate: ratio(this.confirmed, this.requests),
      paymentRate: ratio(this.paid, this.confirmed),
    };
  }
}

export async function marketingReport(start: unknown, end: unknown) {
  const { from, to, createdAt } = period(start, end);
  const day = { $gte: from, $lte: to };
  const counted = { createdAt, "attribution.analyticsConsent": "granted" };
  const total = new Results();
  const platforms = new Map<string, Results>();
  const campaigns = new Map<string, Campaign & { results: Results }>();
  function add({ source, campaign }: Campaign, apply: (row: Results) => void) {
    const key = source + ":" + campaign;
    let row = campaigns.get(key);
    if (!row) {
      row = { source, campaign, results: new Results() };
      campaigns.set(key, row);
    }
    const platform = platforms.get(source) || new Results();
    platforms.set(source, platform);
    apply(row.results);
    apply(platform);
    apply(total);
  }

  const visits = MarketingVisit.find({ day })
    .select("source campaign visitId availability +browserKey")
    .lean()
    .cursor();
  for await (const visit of visits) {
    add(visit, (row) =>
      row.visit(visit.visitId, visit.availability, visit.browserKey ?? undefined),
    );
  }
  const fields = ["visitId", "utmSource", "utmCampaign", "gclid", "fbclid", "gbraid", "wbraid"]
    .map((name) => "attribution." + name)
    .join(" ");
  const leads = Lead.find(counted).select(fields).lean().cursor();
  for await (const lead of leads) {
    add(campaignKey(lead.attribution || {}), (row) => row.leads++);
  }

  // Cohorte por fecha de solicitud, con todos sus cobros aprobados hasta ahora.
  // Nunca sumar el precio cotizado, garantías, pagos anulados ni devoluciones.
  const bookings = Reservation.aggregate<Booking>([
    { $match: counted },
    {
      $lookup: {
        from: Payment.collection.name,
        localField: "_id",
        foreignField: "reservation",
        pipeline: [
          { $match: { status: "approved", currency: "USD" } },
          { $project: { _id: 0, amount: 1 } },
        ],
        as: "payments",
      },
    },
    {
      $project: {
        _id: 0,
        status: 1,
        ...Object.fromEntries(fields.split(" ").map((key) => [key, 1])),
        total: "$pricing.total",
        approved: { $sum: "$payments.amount" },
      },
    },
  ]).cursor({ batchSize: 500 });
  for await (const booking of bookings) {
    add(campaignKey(booking.attribution || {}), (row) => row.book(booking));
  }

  const expenses = await MarketingSpend.find({ day })
    .select("-_id source campaign day amount revision")
    .sort({ day: -1 })
    .lean();
  for (const expense of expenses) {
    add(expense, (row) => {
      row.spend = (row.spend || 0) + expense.amount;
      row.spendDays++;
    });
  }
  const rows = [...campaigns.values()]
    .map(({ source, campaign, results }) => ({ source, campaign, ...results.metrics() }))
    .sort((a, b) => b.revenue - a.revenue || b.requests - a.requests || b.visitors - a.visitors);
  // No mezclar ingresos orgánicos y pauta para calcular un CPA o ROAS global.
  const totals = { ...total.metrics(), cpa: null, roas: null };
  const bySource = [...platforms].map(([source, results]) => ({
    source,
    ...results.metrics(),
    cpa: null,
    roas: null,
  }));
  return { from, to, totals, rows, bySource, expenses };
}
