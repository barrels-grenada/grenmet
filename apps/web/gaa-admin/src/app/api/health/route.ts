export function GET() {
  return Response.json(
    { status: "ok", service: "web-gaa-admin" },
    { status: 200 }
  );
}
