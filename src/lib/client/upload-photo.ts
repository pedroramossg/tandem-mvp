const MAX_CLIENT_UPLOAD_BYTES = 5 * 1024 * 1024;

export interface UploadedMediaResult {
  id: string;
  url: string;
  contentType: string;
  size: number;
}

/**
 * Validates image size client-side and uploads to `/api/uploads`, returning the authenticated `/api/uploads/<id>` path.
 */
async function uploadScopedPhoto(
  file: File,
  scope: "couple" | "avatar"
): Promise<UploadedMediaResult> {
  if (file.size === 0) {
    throw new Error("A imagem selecionada está vazia.");
  }
  if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
    throw new Error("A foto excede o limite de 5 MB.");
  }

  const formData = new FormData();
  formData.append("scope", scope);
  formData.append("file", file);

  const res = await fetch("/api/uploads", {
    method: "POST",
    body: formData,
  });

  const body = (await res.json().catch(() => ({}))) as Partial<UploadedMediaResult> & {
    error?: string;
  };

  if (!res.ok || !body.url) {
    if (res.status === 403 && body.error?.toLowerCase().includes("pairing")) {
      throw new Error("Conecte seu par no Perfil para enviar fotos.");
    }
    throw new Error(body.error || "Não foi possível enviar a foto.");
  }

  return {
    id: body.id ?? "",
    url: body.url,
    contentType: body.contentType ?? "image/webp",
    size: body.size ?? file.size,
  };
}

/**
 * Validates image size client-side and uploads to `/api/uploads`, returning the authenticated `/api/uploads/<id>` path.
 */
export async function uploadCouplePhoto(file: File): Promise<UploadedMediaResult> {
  return uploadScopedPhoto(file, "couple");
}

/**
 * Uploads an authenticated profile avatar photo (works before or after couple pairing).
 */
export async function uploadAvatarPhoto(file: File): Promise<UploadedMediaResult> {
  return uploadScopedPhoto(file, "avatar");
}

