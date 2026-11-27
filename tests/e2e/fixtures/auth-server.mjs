import http from "node:http";

const user = { id: "11111111-1111-4111-8111-111111111111", aud: "authenticated", role: "authenticated", email: "learner@example.test", email_confirmed_at: "2026-01-01T00:00:00Z", app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z", identities: [] };
const server = http.createServer((request, response) => {
  response.setHeader("Content-Type", "application/json");
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "authorization, apikey, content-type, x-client-info, x-supabase-api-version");
  if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
  if (request.url === "/health") { response.end("{}"); return; }
  if (request.url?.startsWith("/auth/v1/user") && request.headers.authorization?.startsWith("Bearer ")) {
    response.end(JSON.stringify(user)); return;
  }
  response.writeHead(401).end(JSON.stringify({ message: "No fixture session" }));
});
server.listen(54399, "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
