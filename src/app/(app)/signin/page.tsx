import { redirect } from "next/navigation";
import { z } from "zod";
import { signIn } from "@/auth";
import { allowRequest } from "@/lib/request-limits";

async function requestLink(formData: FormData) {
  "use server";
  const email = z.email().max(320).safeParse(String(formData.get("email") ?? "").trim().toLowerCase());
  if (!email.success) redirect("/signin?error=email");
  // Same answer whether or not the address has an account.
  if (!(await allowRequest("signinIp", [["signinEmail", email.data]]))) redirect("/signin?error=rate");
  await signIn("nodemailer", { email: email.data, redirectTo: "/dashboard" });
}

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main>
      <h1>Sign in to StickHire</h1>
      <p>Enter your work email address. We will send you a sign-in link that lasts 15 minutes.</p>
      <form action={requestLink}>
        <label htmlFor="email">Email address</label>
        <input id="email" name="email" type="email" autoComplete="email" required aria-describedby={error === "email" || error === "rate" ? "email-error" : undefined} />
        {error === "rate" && (
          <p id="email-error" className="error" role="alert">
            Too many sign-in requests. Please wait a few minutes and try again.
          </p>
        )}
        {error === "email" && (
          <p id="email-error" className="error">
            Enter a valid email address.
          </p>
        )}
        <p>
          <button type="submit">Send sign-in link</button>
        </p>
      </form>
    </main>
  );
}
