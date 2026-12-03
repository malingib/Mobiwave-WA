import { requireUser, requireTenantRole } from "../_shared/auth.ts";
import { corsHeaders, json, errorMessage, readRequestJson } from "../_shared/cors.ts";

function inviteRedirectUrl(requested: unknown) {
  const configured = (Deno.env.get("INVITE_REDIRECT_ORIGINS") ?? "https://wap.mobiwave.co.ke,http://localhost:5173")
    .split(",").map((value) => value.trim().replace(/\/$/, "")).filter(Boolean);
  const origin = typeof requested === "string" ? requested.trim().replace(/\/$/, "") : "";
  const safe = configured.includes(origin) ? origin : configured[0];
  return safe + "/login";
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  try {
    const auth = await requireUser(request);
    const body = await readRequestJson(request);
    const tenantId = String(body.tenant_id ?? "");
    if (!tenantId) return json({ error: "tenant_id is required." }, 400);
    const action = String(body.action ?? "list");
    const actorRole = await requireTenantRole(auth.admin, tenantId, auth.userId, ["owner", "admin", "agent", "viewer"]);
    if (action === "update_role") {
      if (!(["owner", "admin"].includes(actorRole))) return json({ error: "Only workspace owners and admins can change member roles." }, 403);
      const targetUserId = String(body.user_id ?? "");
      const nextRole = String(body.role ?? "");
      if (!targetUserId || !["admin", "agent", "viewer"].includes(nextRole)) {
        return json({ error: "A valid member and workspace role are required." }, 400);
      }
      if (targetUserId === auth.userId) return json({ error: "You cannot change your own workspace role." }, 409);
      if (nextRole === "admin" && actorRole !== "owner") {
        return json({ error: "Only the workspace owner can grant administrator access." }, 403);
      }
      const { data: target, error: targetError } = await auth.admin.from("tenant_members")
        .select("user_id,role").eq("tenant_id", tenantId).eq("user_id", targetUserId).maybeSingle();
      if (targetError) throw targetError;
      if (!target) return json({ error: "This member is no longer in the workspace." }, 404);
      if (target.role === "owner") return json({ error: "The workspace owner role cannot be changed here." }, 409);
      if (actorRole !== "owner" && target.role === "admin") {
        return json({ error: "Only the workspace owner can change another administrator's role." }, 403);
      }
      const { data: updated, error: updateError } = await auth.admin.from("tenant_members")
        .update({ role: nextRole }).eq("tenant_id", tenantId).eq("user_id", targetUserId)
        .neq("role", "owner").select("user_id,role").maybeSingle();
      if (updateError) throw updateError;
      if (!updated) return json({ error: "The member role could not be updated. Refresh the team list and try again." }, 409);
      return json({ ok: true, member: updated });
    }
    if (action === "remove") {
      if (!(["owner", "admin"].includes(actorRole))) return json({ error: "Only workspace owners and admins can remove members." }, 403);
      const targetUserId = String(body.user_id ?? "");
      if (!targetUserId) return json({ error: "A member is required." }, 400);
      if (targetUserId === auth.userId) return json({ error: "You cannot remove yourself from this workspace." }, 409);
      const { data: target, error: targetError } = await auth.admin.from("tenant_members")
        .select("user_id,role").eq("tenant_id", tenantId).eq("user_id", targetUserId).maybeSingle();
      if (targetError) throw targetError;
      if (!target) return json({ error: "This member is no longer in the workspace." }, 404);
      if (target.role === "owner") return json({ error: "The workspace owner cannot be removed here." }, 409);
      if (actorRole !== "owner" && target.role === "admin") {
        return json({ error: "Only the workspace owner can remove another administrator." }, 403);
      }
      const { data: removed, error: removeError } = await auth.admin.from("tenant_members")
        .delete().eq("tenant_id", tenantId).eq("user_id", targetUserId)
        .neq("role", "owner").select("user_id").maybeSingle();
      if (removeError) throw removeError;
      if (!removed) return json({ error: "The member could not be removed. Refresh the team list and try again." }, 409);
      return json({ ok: true, user_id: removed.user_id });
    }
    if (action === "invite") {
      if (!(["owner", "admin"].includes(actorRole))) return json({ error: "Only workspace owners and admins can invite members." }, 403);
      const email = String(body.email ?? "").trim().toLowerCase();
      const role = String(body.role ?? "agent");
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Enter a valid email address." }, 400);
      if (!(role === "agent" || role === "viewer" || (role === "admin" && actorRole === "owner"))) return json({ error: "You cannot assign that workspace role." }, 403);

      // Fail before sending an invitation when the current subscription has no
      // remaining seats. The database trigger remains the concurrency-safe
      // final guard if two invitations race.
      const [{ count: memberCount, error: memberCountError }, { data: subscription, error: subscriptionError }] = await Promise.all([
        auth.admin.from("tenant_members").select("user_id", { count: "exact", head: true }).eq("tenant_id", tenantId),
        auth.admin.from("platform_customer_subscriptions").select("tier_id,status").eq("tenant_id", tenantId).maybeSingle(),
      ]);
      if (memberCountError) throw memberCountError;
      if (subscriptionError) throw subscriptionError;
      if (subscription?.status === "active" && subscription.tier_id) {
        const { data: tier, error: tierError } = await auth.admin.from("platform_billing_tiers")
          .select("max_team_members").eq("id", subscription.tier_id).maybeSingle();
        if (tierError) throw tierError;
        const memberLimit = Number(tier?.max_team_members ?? 0);
        if (memberLimit > 0 && (memberCount ?? 0) >= memberLimit) {
          return json({ error: `Your current plan allows ${memberLimit} workspace user(s). Upgrade to add another user.`, member_limit: memberLimit }, 409);
        }
      }

      const findUserByEmail = async () => {
        for (let page = 1; ; page++) {
          const { data, error } = await auth.admin.auth.admin.listUsers({ page, perPage: 1000 });
          if (error) throw error;
          const users = data?.users ?? [];
          const match = users.find((user) => user.email?.toLowerCase() === email);
          if (match) return match;
          if (users.length < 1000) return null;
        }
      };

      let invited = false;
      let targetUser = await findUserByEmail();
      if (!targetUser) {
        const { data, error } = await auth.admin.auth.admin.inviteUserByEmail(email, {
          data: { invited_to_tenant: tenantId },
          redirectTo: inviteRedirectUrl(body.redirect_origin),
        });
        if (error) {
          // A concurrent signup/invite can create the Auth user after the lookup.
          targetUser = await findUserByEmail();
          if (!targetUser) throw error;
        } else {
          targetUser = data.user;
          invited = true;
        }
      }
      if (!targetUser) throw new Error("The invited account could not be resolved.");
      if (targetUser.id === auth.userId) return json({ error: "You already belong to this workspace." }, 409);
      const { data: existing, error: existingError } = await auth.admin.from("tenant_members").select("role").eq("tenant_id", tenantId).eq("user_id", targetUser.id).maybeSingle();
      if (existingError) throw existingError;
      if (existing) return json({ error: "This person already belongs to the workspace." }, 409);
      const { error: membershipError } = await auth.admin.from("tenant_members").insert({ tenant_id: tenantId, user_id: targetUser.id, role });
      if (membershipError) {
        const { data: racedMembership, error: raceError } = await auth.admin.from("tenant_members").select("role").eq("tenant_id", tenantId).eq("user_id", targetUser.id).maybeSingle();
        if (raceError) throw raceError;
        if (!racedMembership) throw membershipError;
        return json({ error: "This person already belongs to the workspace." }, 409);
      }
      return json({ ok: true, invited, member: { user_id: targetUser.id, email, role } }, invited ? 202 : 200);
    }
    if (action !== "list") return json({ error: "Unsupported team action." }, 400);
    const [{ data: members, error }, { count: memberCount, error: countError }] = await Promise.all([
      auth.admin.from("tenant_members").select("user_id,role,created_at").eq("tenant_id", tenantId).order("created_at").limit(200),
      auth.admin.from("tenant_members").select("user_id", { count: "exact", head: true }).eq("tenant_id", tenantId),
    ]);
    if (error) throw error;
    if (countError) throw countError;
    const usersById = new Map<string, NonNullable<Awaited<ReturnType<typeof auth.admin.auth.admin.getUserById>>["data"]>["user"]>();
    // Look up only this workspace's capped member set. Scanning Auth's global
    // user directory page by page makes a small team view slower as unrelated
    // accounts accumulate across the platform.
    const memberIds = (members ?? []).map((member) => member.user_id);
    const lookupBatchSize = 8;
    for (let offset = 0; offset < memberIds.length; offset += lookupBatchSize) {
      const batch = memberIds.slice(offset, offset + lookupBatchSize);
      const results = await Promise.all(batch.map((userId) => auth.admin.auth.admin.getUserById(userId)));
      for (const result of results) {
        if (result.error) throw result.error;
        if (result.data.user) usersById.set(result.data.user.id, result.data.user);
      }
    }
    const rows = (members ?? []).map((member) => {
      const user = usersById.get(member.user_id);
      const email = user?.email ?? "";
      const name = String((user?.user_metadata?.full_name ?? user?.user_metadata?.name ?? email) || "Team member");
      const pending = Boolean(user?.invited_at && !user?.confirmed_at);
      return { user_id: member.user_id, role: member.role, name, email, created_at: member.created_at, pending };
    });
    const pendingInvitations = rows
      .filter((member) => member.pending)
      .map((member) => ({ id: member.user_id, email: member.email, role: member.role, created_at: member.created_at }));
    return json({
      members: rows.filter((member) => !member.pending),
      pending_invitations: pendingInvitations,
      member_count: memberCount ?? rows.length,
    });
  } catch (error) {
    const message = errorMessage(error);
    return json({ error: message }, /sign in|session is invalid/i.test(message) ? 401 : /permission/i.test(message) ? 403 : 400);
  }
});
