import "server-only";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
const FROM_ADDRESS = "Starforge Robotics <no-reply@starforgerobotics.com>";
const STAFF_ORDERS_EMAIL = "contact@starforgerobotics.com";

// User-supplied text (names, addresses) goes straight into an HTML email --
// escape it so a stray "<" or "&" can't break the markup or inject content.
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------------------------------------------------------------------------
// HTML helpers
// ---------------------------------------------------------------------------

function emailShell(body: string) {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background-color:#f4f2ee;font-family:Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f2ee;padding:40px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background-color:#ffffff;border:1px solid #e6e0d4;border-radius:8px;overflow:hidden;">
            <tr>
              <td style="background-color:#050505;padding:28px 32px;">
                <span style="font-family:'Courier New',monospace;font-size:12px;letter-spacing:3px;color:#b89c72;text-transform:uppercase;">Starforge Robotics</span>
              </td>
            </tr>
            ${body}
            <tr>
              <td style="padding:28px 32px 32px 32px;border-top:1px solid #ececec;">
                <p style="margin:0;font-size:12px;line-height:1.6;color:#9a9284;">
                  Starforge Robotics &middot; Building the autonomous factory for space exploration.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function verifyEmailHtml(name: string, verifyUrl: string) {
  return emailShell(`
    <tr>
      <td style="padding:36px 32px 8px 32px;">
        <h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;color:#111111;">Verify your email, ${escapeHtml(name)}.</h1>
        <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#3f3a33;">
          Click the button below to verify your email address and receive <strong>$20 credit</strong> as a bonus.
        </p>
        <p style="margin:0 0 28px 0;font-size:15px;line-height:1.6;color:#3f3a33;">
          This link expires in 24 hours.
        </p>
        <a href="${verifyUrl}"
           style="display:inline-block;background-color:#b89c72;color:#050505;text-decoration:none;font-size:14px;font-weight:600;padding:12px 22px;border-radius:4px;">
          Verify email &amp; claim $20 credit
        </a>
      </td>
    </tr>`);
}

function resetPasswordEmailHtml(name: string, resetUrl: string) {
  return emailShell(`
    <tr>
      <td style="padding:36px 32px 8px 32px;">
        <h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;color:#111111;">Reset your password, ${escapeHtml(name)}.</h1>
        <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#3f3a33;">
          Click the button below to choose a new password for your Starforge account.
        </p>
        <p style="margin:0 0 28px 0;font-size:15px;line-height:1.6;color:#3f3a33;">
          This link expires in 1 hour. If you didn't request this, you can ignore this email.
        </p>
        <a href="${resetUrl}"
           style="display:inline-block;background-color:#b89c72;color:#050505;text-decoration:none;font-size:14px;font-weight:600;padding:12px 22px;border-radius:4px;">
          Reset password
        </a>
      </td>
    </tr>`);
}

function orderConfirmationEmailHtml(
  name: string,
  order: { price: number; shippingAddress: string; newBalance: number }
) {
  return emailShell(`
    <tr>
      <td style="padding:36px 32px 8px 32px;">
        <h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;color:#111111;">Order confirmed, ${escapeHtml(name)}.</h1>
        <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#3f3a33;">
          Your Buildo Development Kit is on its way. <strong>$${order.price}</strong> was charged to your Starforge
          wallet balance.
        </p>
        <p style="margin:0 0 4px 0;font-size:13px;line-height:1.6;color:#9a9284;text-transform:uppercase;letter-spacing:1px;">
          Shipping to
        </p>
        <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#3f3a33;">
          ${escapeHtml(order.shippingAddress)}
        </p>
        <p style="margin:0 0 28px 0;font-size:15px;line-height:1.6;color:#3f3a33;">
          Your updated wallet balance is <strong>$${order.newBalance}</strong>.
        </p>
      </td>
    </tr>`);
}

function orderAlertEmailHtml(order: {
  recipientName: string;
  recipientEmail: string;
  phone: string;
  shippingAddress: string;
  price: number;
  accountEmail: string;
}) {
  const row = (label: string, value: string) => `
    <tr>
      <td style="padding:4px 0;font-size:13px;color:#9a9284;width:140px;vertical-align:top;">${escapeHtml(label)}</td>
      <td style="padding:4px 0;font-size:15px;color:#3f3a33;">${escapeHtml(value)}</td>
    </tr>`;

  return emailShell(`
    <tr>
      <td style="padding:36px 32px 8px 32px;">
        <h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;color:#111111;">New Buildo Development Kit order</h1>
        <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin-bottom:12px;">
          ${row("Buyer", order.recipientName)}
          ${row("Buyer email", order.recipientEmail)}
          ${row("Phone", order.phone)}
          ${row("Ship to", order.shippingAddress)}
          ${row("Charged", `$${order.price} (wallet, "Buy now & pay later")`)}
          ${row("Account", order.accountEmail)}
        </table>
      </td>
    </tr>`);
}

function welcomeEmailHtml(name: string) {
  return emailShell(`
    <tr>
      <td style="padding:36px 32px 8px 32px;">
        <h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;color:#111111;">You're in, ${escapeHtml(name)}.</h1>
        <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#3f3a33;">
          Your Starforge Developer Portal account is registered. From here you can connect a wallet, train your Buildo robot, test it in simulation, and pick up new skills.
        </p>
        <p style="margin:0 0 28px 0;font-size:15px;line-height:1.6;color:#3f3a33;">
          Connect your wallet from the dashboard to claim your early-signup $20 credit reward.
        </p>
        <a href="${APP_URL}/dashboard"
           style="display:inline-block;background-color:#b89c72;color:#050505;text-decoration:none;font-size:14px;font-weight:600;padding:12px 22px;border-radius:4px;">
          Open dashboard
        </a>
      </td>
    </tr>`);
}

// ---------------------------------------------------------------------------
// Transport — Resend in production, Ethereal nodemailer in local dev
// ---------------------------------------------------------------------------

async function sendViaResend(to: string, subject: string, html: string, text: string) {
  const { Resend } = await import("resend");
  const resend = new Resend(process.env.RESEND_API_KEY);

  const { error } = await resend.emails.send({
    from: FROM_ADDRESS,
    to,
    subject,
    html,
    text,
  });

  if (error) throw new Error(`[resend] ${error.message}`);
}

async function sendViaEthereal(to: string, subject: string, html: string, text: string) {
  const nodemailer = (await import("nodemailer")).default;
  const testAccount = await nodemailer.createTestAccount();
  const transporter = nodemailer.createTransport({
    host: "smtp.ethereal.email",
    port: 587,
    secure: false,
    auth: { user: testAccount.user, pass: testAccount.pass },
  });

  const info = await transporter.sendMail({ from: FROM_ADDRESS, to, subject, html, text });
  const previewUrl = nodemailer.getTestMessageUrl(info);
  if (previewUrl) console.log(`[mailer] Preview: ${previewUrl}`);
}

async function send(to: string, subject: string, html: string, text: string) {
  if (process.env.RESEND_API_KEY) {
    return sendViaResend(to, subject, html, text);
  }
  // A throwaway test inbox in production would swallow real users' emails.
  if (process.env.NODE_ENV === "production") throw new Error("[mailer] RESEND_API_KEY is not set: can't send email");
  return sendViaEthereal(to, subject, html, text);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function sendVerificationEmail(to: string, name: string, token: string) {
  const verifyUrl = `${APP_URL}/api/auth/verify-email?token=${token}`;
  await send(
    to,
    "Verify your Starforge email — claim $20 credit",
    verifyEmailHtml(name, verifyUrl),
    `Verify your email and claim $20 credit: ${verifyUrl}\n\nThis link expires in 24 hours.`,
  );
}

export async function sendPasswordResetEmail(to: string, name: string, token: string) {
  const resetUrl = `${APP_URL}/reset-password?token=${token}`;
  await send(
    to,
    "Reset your Starforge password",
    resetPasswordEmailHtml(name, resetUrl),
    `Reset your password: ${resetUrl}\n\nThis link expires in 1 hour. If you didn't request this, you can ignore this email.`,
  );
}

export async function sendOrderConfirmationEmail(
  to: string,
  name: string,
  order: { price: number; shippingAddress: string; newBalance: number }
) {
  await send(
    to,
    "Your Buildo Development Kit order is confirmed",
    orderConfirmationEmailHtml(name, order),
    `Order confirmed, ${name}.\n\n$${order.price} was charged to your Starforge wallet balance.\n\nShipping to: ${order.shippingAddress}\n\nYour updated wallet balance is $${order.newBalance}.`
  );
}

// Internal notification to the Starforge team whenever a "Buy now & pay
// later" order comes in -- separate from the buyer's own confirmation
// email above.
export async function sendOrderAlertEmail(order: {
  recipientName: string;
  recipientEmail: string;
  phone: string;
  shippingAddress: string;
  price: number;
  accountEmail: string;
}) {
  await send(
    STAFF_ORDERS_EMAIL,
    `New order: ${order.recipientName} — Buildo Development Kit`,
    orderAlertEmailHtml(order),
    `New Buildo Development Kit order\n\nBuyer: ${order.recipientName}\nBuyer email: ${order.recipientEmail}\nPhone: ${order.phone}\nShip to: ${order.shippingAddress}\nCharged: $${order.price} (wallet, "Buy now & pay later")\nAccount: ${order.accountEmail}`
  );
}

export async function sendWelcomeEmail(to: string, name: string) {
  await send(
    to,
    "Welcome to the Starforge Developer Portal",
    welcomeEmailHtml(name),
    `You're in, ${name}.\n\nYour Starforge Developer Portal account is registered. Open your dashboard: ${APP_URL}/dashboard`,
  );
}
