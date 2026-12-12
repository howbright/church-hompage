import { NextResponse } from "next/server";
import { getSupabaseAdminClient, getSupabasePublicClient } from "@/lib/supabase";

export async function POST(request: Request) {
  try {
    const authHeader = request.headers.get("authorization");
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : "";
    const publicClient = getSupabasePublicClient();
    const { data: { user } } = await publicClient.auth.getUser(token);
    if (!user) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
    const admin = getSupabaseAdminClient();
    const { data: profile } = await admin.schema("church").from("profiles").select("role").eq("id", user.id).maybeSingle();
    if (!profile || !["accountant", "admin"].includes(profile.role)) return NextResponse.json({ error: "권한이 없습니다." }, { status: 403 });
    const body = await request.json();
    const claimNumber = typeof body.claimNumber === "string" ? body.claimNumber.trim() : "";
    const claimId = typeof body.claimId === "string" ? body.claimId.trim() : "";
    if (!claimNumber && !claimId) return NextResponse.json({ error: "청구 식별자가 필요합니다." }, { status: 400 });
    let { data: claim } = claimId
      ? await admin.schema("church").from("claims").select("id").eq("id", claimId).maybeSingle()
      : await admin.schema("church").from("claims").select("id").eq("claim_number", claimNumber).maybeSingle();
    if (!claim && claimNumber) {
      const { data: candidates } = await admin.schema("church").from("claims").select("id, claim_number").limit(2000);
      const normalized = claimNumber.replace(/\s+/g, "").toUpperCase();
      const match = (candidates ?? []).find((candidate) => String(candidate.claim_number).replace(/\s+/g, "").toUpperCase() === normalized);
      if (match) claim = { id: match.id };
    }
    const resolvedClaimId = claim?.id ?? claimId;
    if (!resolvedClaimId) {
      console.error("[admin/claims/receipts] claim lookup failed", {
        claimNumber,
        claimId,
        supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).host : "missing",
      });
      return NextResponse.json({ error: "청구를 찾을 수 없습니다." }, { status: 404 });
    }
    const { data: receipts, error } = await admin.schema("church").from("claim_receipts").select("original_file_name, storage_path").eq("claim_id", resolvedClaimId);
    if (error) {
      console.error("[admin/claims/receipts] receipt lookup failed", { claimNumber, claimId: resolvedClaimId, error: error.message, details: error.details, hint: error.hint });
      return NextResponse.json({ error: "증빙 정보를 불러오지 못했습니다." }, { status: 502 });
    }
    const files = await Promise.all((receipts ?? []).map(async (receipt) => {
      const { data, error: downloadError } = await admin.storage.from("claim-receipts").download(receipt.storage_path);
      if (downloadError || !data) {
        console.error("[admin/claims/receipts] storage download failed", { claimNumber, path: receipt.storage_path, error: downloadError?.message });
        return null;
      }
      const bytes = Buffer.from(await data.arrayBuffer()).toString("base64");
      return { name: receipt.original_file_name, url: `data:image/jpeg;base64,${bytes}` };
    }));
    return NextResponse.json({ ok: true, receipts: files.filter(Boolean) });
  } catch (error) {
    console.error("[admin/claims/receipts]", error);
    return NextResponse.json({ error: "증빙 이미지를 불러오는 중 오류가 발생했습니다." }, { status: 500 });
  }
}
