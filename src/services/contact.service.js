import nodemailer from "nodemailer";
import { env } from "../config/env.js";
import { HttpError } from "../utils/http-error.js";

const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]
  );

const isConfigured = Boolean(env.smtpHost && env.smtpUser && env.smtpPass);

const createDefaultTransporter = () =>
  nodemailer.createTransport({
    host: env.smtpHost,
    port: env.smtpPort,
    secure: env.smtpSecure,
    auth: { user: env.smtpUser, pass: env.smtpPass },
  });

/**
 * Sends contact-form messages to the configured inbox over SMTP.
 * `transporter` is injectable so tests can assert on outgoing mail
 * without touching the network.
 */
export const createContactService = ({
  transporter,
  to = env.contactToEmail,
  from = env.contactFrom || `Bechedaw Contact Form <${env.smtpUser}>`,
  configured = isConfigured,
  log = console,
} = {}) => {
  const mailer = transporter ?? (configured ? createDefaultTransporter() : null);

  return {
    configured: Boolean(mailer),

    async sendMessage({ name, email, message }) {
      if (!mailer) {
        throw new HttpError(
          503,
          "Contact email is not configured on this server. Set SMTP_HOST, SMTP_USER, and SMTP_PASS."
        );
      }

      // Strip CR/LF so user input cannot inject extra mail headers.
      const safeName = name.replace(/[\r\n]+/g, " ").trim();
      const subject = `New contact message from ${safeName}`;
      const text = `You received a new message from the Bechedaw.com contact form.\n\nName: ${name}\nEmail: ${email}\n\nMessage:\n${message}`;
      const html = `
        <p>You received a new message from the <strong>Bechedaw.com</strong> contact form.</p>
        <p><strong>Name:</strong> ${escapeHtml(name)}</p>
        <p><strong>Email:</strong> ${escapeHtml(email)}</p>
        <p><strong>Message:</strong></p>
        <p style="white-space: pre-wrap;">${escapeHtml(message)}</p>
      `;

      try {
        await mailer.sendMail({
          from,
          to,
          replyTo: { name, address: email },
          subject,
          text,
          html,
        });
      } catch (error) {
        log.error("Contact email failed:", error?.message || error);
        throw new HttpError(
          502,
          "Your message could not be sent right now. Please try again later."
        );
      }

      log.info(`Contact message from ${email} delivered to ${to}`);
      return { delivered: true, to };
    },
  };
};

export const contactService = createContactService();
