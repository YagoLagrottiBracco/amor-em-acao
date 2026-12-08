import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { SITE_CONFIG } from "@/lib/seo";
import { createDonationRecord } from "@/lib/donations";

const PROJECT_NAMES: Record<string, string> = {
  "casa-amarela": "Casa Amarela · Jardim Gramacho (Duque de Caxias/RJ)",
  alimentacao: "Alimentação e Higiene Infantil",
  oficinas: "Oficinas, Educação e Cultura",
  geral: "Fundo Geral · Onde for mais urgente",
  nordeste: "Ações no Nordeste · Matões do Norte/MA",
  internacional: "Ações na África",
};

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const rawAmount = Number(body.amount);
    const frequency =
      body.frequency === "subscription" ? "subscription" : "payment";
    const projectKey = String(body.project || "casa-amarela");
    const projectName =
      PROJECT_NAMES[projectKey] || "Associação Humanitária Amor em Ação";
    const donorName = body.donorName ? String(body.donorName).trim() : "";
    const donorEmail = body.donorEmail ? String(body.donorEmail).trim() : "";

    if (!rawAmount || Number.isNaN(rawAmount) || rawAmount < 5) {
      return NextResponse.json(
        { error: "O valor mínimo para doação é de R$ 5,00." },
        { status: 400 }
      );
    }

    const secretKey = process.env.STRIPE_SECRET_KEY;
    if (!secretKey || secretKey.includes("sua_chave_secreta_aqui")) {
      return NextResponse.json(
        {
          error:
            "Chave STRIPE_SECRET_KEY ainda não configurada nas variáveis de ambiente da Vercel (.env.local). Adicione sua chave secreta da Stripe para ativar o checkout em produção.",
        },
        { status: 503 }
      );
    }

    const stripe = new Stripe(secretKey);

    const origin =
      request.headers.get("origin") ||
      SITE_CONFIG.url ||
      "http://localhost:3000";

    const unitAmountCents = Math.round(rawAmount * 100);

    // payment_method_types is intentionally omitted: Checkout then uses dynamic
    // payment methods, showing whatever is enabled in the Stripe Dashboard
    // (cards, Apple Pay, Google Pay, Link, Boleto, Pix) and filtering out the
    // ones that do not fit the mode, currency or amount (e.g. Pix on subscriptions).
    const baseParams: Stripe.Checkout.SessionCreateParams = {
      mode: frequency,
      locale: "pt-BR",
      customer_email: donorEmail || undefined,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "brl",
            unit_amount: unitAmountCents,
            product_data: {
              name:
                frequency === "subscription"
                  ? `Doação Mensal — Amor em Ação (${projectName})`
                  : `Doação Única — Amor em Ação (${projectName})`,
              description: `Contribuição destinada a: ${projectName}. Associação Humanitária Amor em Ação.`,
            },
            ...(frequency === "subscription"
              ? {
                  recurring: {
                    interval: "month",
                  },
                }
              : {}),
          },
        },
      ],
      metadata: {
        project: projectKey,
        projectName,
        donorName: donorName || "Anônimo",
        frequency,
      },
      success_url: `${origin}/doacao/sucesso?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/doacao/cancelada`,
    };

    // One-time donations: Pix QR code valid for 1 hour, Boleto due in 3 days.
    // Subscriptions keep Stripe's defaults (Pix is not offered there).
    const oneTimeOptions: Stripe.Checkout.SessionCreateParams.PaymentMethodOptions =
      {
        pix: { expires_after_seconds: 3600 },
        boleto: { expires_after_days: 3 },
      };

    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.create({
        ...baseParams,
        ...(frequency === "payment"
          ? { payment_method_options: oneTimeOptions }
          : {}),
      });
    } catch (err) {
      // Keep the checkout working if Stripe refuses the options of a method
      // that was later disabled in the Dashboard.
      const optionsRejected =
        frequency === "payment" &&
        err instanceof Stripe.errors.StripeInvalidRequestError &&
        Boolean(err.param?.startsWith("payment_method_options"));
      if (!optionsRejected) throw err;
      console.warn(
        "[Stripe Checkout] Payment method options rejected, retrying without them:",
        err.message
      );
      session = await stripe.checkout.sessions.create(baseParams);
    }

    // Record donation directly in Supabase (no webhooks required)
    await createDonationRecord({
      stripeSessionId: session.id,
      donorName: donorName || null,
      donorEmail: donorEmail || null,
      amountCents: unitAmountCents,
      currency: "BRL",
      frequency: frequency === "subscription" ? "monthly" : "once",
      project: projectKey,
      status: "pending",
      paymentMethod: "stripe",
      notes:
        frequency === "subscription"
          ? `Doação mensal recorrente iniciada via Stripe (${projectName})`
          : `Doação única iniciada via Stripe (${projectName})`,
    });

    return NextResponse.json({ id: session.id, url: session.url });
  } catch (err) {
    console.error("[Stripe Checkout Error]:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Erro interno ao criar sessão de doação no Stripe.",
      },
      { status: 500 }
    );
  }
}
