import Link from "next/link";

export default function Home() {
  return (
    <main>
      <h1>{{title}}</h1>
      <p className="muted">Sign in or create an account to continue.</p>
      <p>
        <Link href="/login">Sign in</Link> · <Link href="/register">Create account</Link>
      </p>
    </main>
  );
}
