import Link from "next/link";

export default function NoAccessPage() {
  return (
    <main>
      <h1>No access</h1>
      <p>Your role does not include this page. Ask your agency admin if you think you need it.</p>
      <p>
        <Link href="/dashboard">Back to dashboard</Link>
      </p>
    </main>
  );
}
