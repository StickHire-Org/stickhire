/** Shown when a rate limit is reached. Says nothing about why or about any account. */
export function TooManyRequests() {
  return (
    <main>
      <h1>Too many requests</h1>
      <p>Please wait a few minutes and try again.</p>
    </main>
  );
}
