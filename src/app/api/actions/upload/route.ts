import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAdminSessionFromRequest } from "@/lib/admin-auth";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

const STORAGE_BUCKET = "blog-images";
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // Stays below the Vercel request body limit
const ALLOWED_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};

/**
 * Uploads an image used by the mission page builder (cover, blocks, gallery)
 * and returns a public URL. Falls back to a Data URL when Supabase Storage
 * is not configured or the upload fails, so the builder keeps working.
 */
export async function POST(request: NextRequest) {
  if (!getAdminSessionFromRequest(request)) {
    return NextResponse.json(
      { error: "Acesso restrito. Faça login como administrador." },
      { status: 401 }
    );
  }

  let file: File | null = null;
  try {
    const form = await request.formData();
    const entry = form.get("file");
    file = entry instanceof File ? entry : null;
  } catch {
    file = null;
  }

  if (!file) {
    return NextResponse.json(
      { error: "Nenhuma imagem foi enviada." },
      { status: 400 }
    );
  }

  const extension = ALLOWED_TYPES[file.type];
  if (!extension) {
    return NextResponse.json(
      { error: "Use uma imagem PNG, JPEG, WebP ou AVIF." },
      { status: 400 }
    );
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: "A imagem ficou maior que 4 MB. Escolha uma foto menor." },
      { status: 413 }
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const supabase = getSupabaseAdmin();

  if (supabase) {
    const filePath = `actions/${crypto.randomUUID()}.${extension}`;
    try {
      const { error } = await supabase.storage
        .from(STORAGE_BUCKET)
        .upload(filePath, buffer, { contentType: file.type, upsert: false });
      if (!error) {
        const { data } = supabase.storage
          .from(STORAGE_BUCKET)
          .getPublicUrl(filePath);
        if (data?.publicUrl) {
          return NextResponse.json({ url: data.publicUrl, storage: "supabase" });
        }
      }
    } catch {
      // Fall back to a Data URL below
    }
  }

  return NextResponse.json({
    url: `data:${file.type};base64,${buffer.toString("base64")}`,
    storage: "inline",
  });
}
