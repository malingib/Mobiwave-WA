import { requireUser } from "../_shared/auth.ts";
import { corsHeaders, json, errorMessage, readRequestJson } from "../_shared/cors.ts";

type MemberRow = { user_id: string; role: string; created_at: string };
type Action = "list_members" | "remove_member" | "update_role" | "request_password_reset";

function validUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function resetRedirectUrl(requested: unknown) {
  const configured = (Deno.env.get("PASSWORD_RESET_REDIRECT_ORIGINS") ?? "https://wap.mobiwave.co.ke,http://localhost:5173")
    .split(",").map((value) => value.trim().replace(/\/$/, "")).filter(Boolean);
  const origin = typeof requested === "string" ? requested.trim().replace(/\/$/, "") : "";
  const safeOrigin = configured.includes(origin) ? origin : configured[0];
  return safeOrigin + "/login";
}

async function writeAudit(
  admin: Awaited<ReturnType<typeof requireUser>>["admin"],
  actorId: string,
  action: string,
  tenantId: string,
  targetUserId: string,
  details: Record<string, unknown> = {},
) {
  const { error } = await admin.from("platform_billing_audit").insert({
    actor_id: actorId,
    action,
    entity_type: "tenant_member",
    entity_id: tenantId + ":" + targetUserId,
    details,
  });
  if (error) throw error;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const auth = await requireUser(request);
    const body = await readRequestJson(request);
    const tenantId = String(body.tenant_id ?? "");
    const action = String(body.action ?? "list_members") as Action;
    if (!validUuid(tenantId)) return json({ error: "A valid tenant_id is required." }, 400);

    const { data: platformAccess, error: accessError } = await auth.admin
      .from("platform_admins").select("role").eq("user_id", auth.userId).maybeSingle();
    if (accessError) throw accessError;
    if (platformAccess?.role !== "owner") return json({ error: "Platform owner access is required." }, 403);

    const { data: tenant, error: tenantError } = await auth.admin
      .from("tenants").select("id").eq("id", tenantId).maybeSingle();
    if (tenantError) throw tenantError;
    if (!tenant) return json({ error: "Client workspace not found." }, 404);

    if (action === "list_members") {
      const { data: members, error } = await auth.admin.from("tenant_members")
        .select("user_id,role,created_at").eq("tenant_id", tenantId)
        .order("created_at", { ascending: true }).limit(200);
      if (error) throw error;

      const rows = (members ?? []) as MemberRow[];
      const users = new Map<string, NonNullable<Awaited<ReturnType<typeof auth.admin.auth.admin.getUserById>>["data"]>["user"]>();
      for (let offset = 0; offset < rows.length; offset += 8) {
        const batch = rows.slice(offset, offset + 8);
        const results = await Promise.all(batch.map((member) => auth.admin.auth.admin.getUserById(member.user_id)));
        for (const result of results) {
          if (result.error) throw result.error;
          if (result.data.user) users.set(result.data.user.id, result.data.user);
        }
      }

      const membersWithIdentity = rows.map((member) => {
        const user = users.get(member.user_id);
        const email = user?.email ?? "";
        const name = String((user?.user_metadata?.full_name ?? user?.user_metadata?.name ?? email) || "Workspace member");
        return {
          user_id: member.user_id,
          role: member.role,
          name,
          email,
          created_at: member.created_at,
          last_sign_in_at: user?.last_sign_in_at ?? null,
          pending: Boolean(user?.invited_at && !user?.confirmed_at),
        };
      });
      return json({ ok: true, members: membersWithIdentity, total: membersWithIdentity.length });
    }

    const targetUserId = String(body.user_id ?? "");
    if (!validUuid(targetUserId)) return json({ error: "A valid member user_id is required." }, 400);

    const { data: target, error: targetError } = await auth.admin.from("tenant_members")
      .select("user_id,role").eq("tenant_id", tenantId).eq("user_id", targetUserId).maybeSingle();
    if (targetError) throw targetError;
    if (!target) return json({ error: "This user is no longer a member of the selected workspace." }, 404);

    if (action === "remove_member") {
      if (target.role === "owner") return json({ error: "The workspace owner cannot be removed. Transfer ownership first." }, 409);
      if (targetUserId === auth.userId) return json({ error: "You cannot remove your own platform identity from a client workspace." }, 409);
      await writeAudit(auth.admin, auth.userId, "tenant_member_removal_requested", tenantId, targetUserId, { previous_role: target.role });
      const { data: removed, error } = await auth.admin.from("tenant_members")
        .delete().eq("tenant_id", tenantId).eq("user_id", targetUserId).neq("role", "owner")
        .select("user_id").maybeSingle();
      if (error) throw error;
      if (!removed) return json({ error: "The member could not be removed. Refresh the workspace and try again." }, 409);
      await writeAudit(auth.admin, auth.userId, "tenant_member_removed", tenantId, targetUserId, { previous_role: target.role });
      return json({ ok: true, user_id: targetUserId, message: "Workspace access removed. The person's MobiWave login and other workspace memberships are unchanged." });
    }

    if (action === "update_role") {
      if (targetUserId === auth.userId) return json({ error: "You cannot change your own workspace role here." }, 409);
      const nextRole = String(body.role ?? "");
      if (!["admin", "agent", "viewer"].includes(nextRole)) return json({ error: "Choose a valid workspace role." }, 400);
      if (target.role === "owner") return json({ error: "The workspace owner role cannot be changed here." }, 409);
      if (target.role === nextRole) return json({ ok: true, unchanged: true });
      await writeAudit(auth.admin, auth.userId, "tenant_member_role_change_requested", tenantId, targetUserId, { previous_role: target.role, next_role: nextRole });
      const { data: updated, error } = await auth.admin.from("tenant_members")
        .update({ role: nextRole }).eq("tenant_id", tenantId).eq("user_id", targetUserId)
        .neq("role", "owner").select("user_id,role").maybeSingle();
      if (error) throw error;
      if (!updated) return json({ error: "The member role was not changed. Refresh the workspace and try again." }, 409);
      await writeAudit(auth.admin, auth.userId, "tenant_member_role_updated", tenantId, targetUserId, { previous_role: target.role, role: nextRole });
      return json({ ok: true, member: updated });
    }

    if (action === "request_password_reset") {
      const { data: userData, error: userError } = await auth.admin.auth.admin.getUserById(targetUserId);
      if (userError) throw userError;
      const email = userData.user?.email;
      if (!email) return json({ error: "This member does not have a recoverable email identity." }, 409);

      const cutoff = new Date(Date.now() - 15 * 60_000).toISOString();
      const { data: recent, error: recentError } = await auth.admin.from("platform_billing_audit")
        .select("id").eq("action", "tenant_member_password_reset_requested")
        .eq("entity_type", "tenant_member").eq("entity_id", tenantId + ":" + targetUserId)
        .gte("created_at", cutoff).limit(1);
      if (recentError) throw recentError;
      if (recent?.length) return json({ error: "A password-reset email was already requested for this member in the last 15 minutes." }, 429);

      await writeAudit(auth.admin, auth.userId, "tenant_member_password_reset_attempted", tenantId, targetUserId, {
        delivery: "supabase_auth_email",
      });
      const { error: resetError } = await auth.db.auth.resetPasswordForEmail(email, {
        redirectTo: resetRedirectUrl(body.redirect_origin),
      });
      if (resetError) {
        await writeAudit(auth.admin, auth.userId, "tenant_member_password_reset_failed", tenantId, targetUserId, {
          error_code: resetError.status ?? "auth_error",
        });
        throw resetError;
      }
      await writeAudit(auth.admin, auth.userId, "tenant_member_password_reset_requested", tenantId, targetUserId, {
        delivery: "supabase_auth_email",
      });
      return json({ ok: true, message: "Password-reset email requested. The member will receive a secure recovery link at their registered email address." });
    }

    return json({ error: "Unsupported client-management action." }, 400);
  } catch (error) {
    const message = errorMessage(error);
    const status = /sign in|session is invalid/i.test(message) ? 401
      : /permission|platform owner/i.test(message) ? 403
      : /not found/i.test(message) ? 404
      : 500;
    console.error("Platform client management failed:", message);
    return json({ error: "Client management could not be completed. " + message }, status);
  }
});
