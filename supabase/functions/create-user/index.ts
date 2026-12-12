import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed." }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const authorization = request.headers.get("Authorization");
  if (!url || !anonKey || !serviceRoleKey || !authorization) {
    return new Response(JSON.stringify({ error: "The account service is not configured." }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const callerClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userResult, error: authError } = await callerClient.auth.getUser();
  if (authError || !userResult.user) {
    return new Response(JSON.stringify({ error: "Sign in again and retry." }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { data: membership, error: roleError } = await callerClient
    .from("workspace_members")
    .select("role")
    .eq("user_id", userResult.user.id)
    .maybeSingle();
  if (roleError || !membership || membership.role !== "owner") {
    return new Response(JSON.stringify({ error: "Only the host can create accounts." }), {
      status: 403,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  let input: { action?: string; userId?: string; email?: string; password?: string; displayName?: string; role?: string };
  try {
    input = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "Enter valid account details." }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const action = input.action || "create";
  const adminClient = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  if (action === "remove") {
    const userId = String(input.userId || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId) ||
      userId === userResult.user.id) {
      return new Response(JSON.stringify({ error: "Choose a valid team account to remove." }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: target, error: targetError } = await callerClient
      .from("workspace_members")
      .select("role")
      .eq("user_id", userId)
      .maybeSingle();
    if (targetError) {
      return new Response(JSON.stringify({ error: "Could not verify the selected team account." }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!target) {
      return new Response(JSON.stringify({ error: "That account is not a member of this workspace." }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (target.role === "owner") {
      return new Response(JSON.stringify({ error: "The host account cannot be removed here." }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { error: clearUpdaterError } = await adminClient
      .from("shared_workspace")
      .update({ updated_by: null })
      .eq("id", 1)
      .eq("updated_by", userId);
    if (clearUpdaterError) {
      return new Response(JSON.stringify({ error: "Could not prepare the account for removal." }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { error: deleteError } = await adminClient.auth.admin.deleteUser(userId);
    if (deleteError) {
      return new Response(JSON.stringify({ error: "Could not delete the team account." }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ userId, removed: true }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  if (action !== "create") {
    return new Response(JSON.stringify({ error: "Choose a supported account action." }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const email = String(input.email || "").trim().toLowerCase();
  const password = String(input.password || "");
  const displayName = String(input.displayName || "").trim();
  const role = input.role;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12 ||
    displayName.length < 1 || displayName.length > 100 ||
    (role !== "viewer" && role !== "editor")) {
    return new Response(JSON.stringify({
      error: "Enter a valid email, a name, a password of at least 12 characters, and a valid role.",
    }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { data: created, error: createError } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: displayName },
  });
  if (createError || !created.user) {
    return new Response(JSON.stringify({ error: createError?.message || "Could not create the account." }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { error: roleUpdateError } = await adminClient
    .from("workspace_members")
    .update({ email, display_name: displayName, role })
    .eq("user_id", created.user.id);
  if (roleUpdateError) {
    await adminClient.auth.admin.deleteUser(created.user.id);
    return new Response(JSON.stringify({ error: "The account could not be assigned its access role." }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify({ userId: created.user.id, email, displayName, role }), {
    status: 201,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
