import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";

/** The screenshot of the application's confirmation page, or of where it stopped. */
export async function GET(_request: Request, { params }: RouteContext<"/jobs/[id]/application">) {
  const { id } = await params;
  const user = await requireUser();
  const application = await db.application.findFirst({ where: { jobId: id, userId: user.id }, select: { screenshot: true } });
  if (!application?.screenshot) return new Response("Not found", { status: 404 });
  return new Response(new Blob([new Uint8Array(application.screenshot)], { type: "image/jpeg" }), {
    headers: { "cache-control": "private, no-store" },
  });
}
