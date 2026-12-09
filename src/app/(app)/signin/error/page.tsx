import Link from "next/link";

export default function SignInErrorPage() {
  return (
    <main>
      <h1>Sign-in did not work</h1>
      <p>The link may have expired or already been used, or the account may be inactive.</p>
      <p>
        <Link href="/signin">Request a new link</Link>
      </p>
    </main>
  );
}
