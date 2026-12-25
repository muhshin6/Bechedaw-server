import { z } from "zod";
import { User } from "../models/User.js";

const adminSeedSchema = z.object({
  name: z
    .string({ required_error: "ADMIN_NAME is required" })
    .trim()
    .min(1, "ADMIN_NAME cannot be empty"),
  email: z
    .string({ required_error: "ADMIN_EMAIL is required" })
    .trim()
    .toLowerCase()
    .email("ADMIN_EMAIL must be a valid email address"),
  password: z
    .string({ required_error: "ADMIN_PASSWORD is required" })
    .min(6, "ADMIN_PASSWORD must be at least 6 characters")
    .regex(/[A-Z]/, "ADMIN_PASSWORD must include an uppercase letter")
    .regex(/[a-z]/, "ADMIN_PASSWORD must include a lowercase letter"),
});

/**
 * Seeds a single initial admin account through BetterAuth.
 * Public sign-up always forces `buyer`/`seller`; only this server-side helper
 * elevates the newly created BetterAuth user to `role: "admin"`.
 */
export async function seedAdmin(auth, input) {
  const parsed = adminSeedSchema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid admin seed configuration: ${details}`);
  }

  const { name, email, password } = parsed.data;

  const existingAdmin = await User.collection.findOne(
    { role: "admin" },
    { projection: { _id: 1, email: 1, name: 1, role: 1 } }
  );

  if (existingAdmin) {
    return {
      created: false,
      reason: "admin-exists",
      admin: {
        id: String(existingAdmin._id),
        name: existingAdmin.name,
        email: existingAdmin.email,
        role: existingAdmin.role,
      },
    };
  }

  const existingByEmail = await User.collection.findOne(
    { email },
    { projection: { _id: 1, role: 1 } }
  );
  if (existingByEmail) {
    throw new Error(
      `Cannot seed admin: an account with email ${email} already exists with role "${existingByEmail.role}".`
    );
  }

  const signUpResult = await auth.api.signUpEmail({
    body: { name, email, password },
  });

  if (!signUpResult?.user?.id) {
    throw new Error("BetterAuth failed to create the admin user record.");
  }

  const adminId = signUpResult.user.id;

  const updateResult = await User.collection.updateOne(
    { _id: adminId },
    {
      $set: {
        role: "admin",
        emailVerified: true,
        isBanned: false,
      },
      $unset: { sellerStatus: "" },
    }
  );

  if (updateResult.matchedCount !== 1) {
    throw new Error("Failed to assign admin role to the created user.");
  }

  const admin = await User.collection.findOne(
    { _id: adminId },
    { projection: { password: 0 } }
  );

  return {
    created: true,
    admin: {
      id: String(admin._id),
      name: admin.name,
      email: admin.email,
      role: admin.role,
    },
  };
}
