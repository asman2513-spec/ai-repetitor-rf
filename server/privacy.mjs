// Free text can still contain indirect identifiers. Never send the profile itself.
export function redact(input, student) {
  let text = String(input ?? "").normalize("NFKC")
    .replace(/[\p{L}\d._%+-]+@[\p{L}\d.-]+/gu, "контакт")
    .replace(/(?:\+?\d[ ()-]*){7,15}/g, "номер ")
    .replace(/https?:\/\/\S+|@[\p{L}\d_]+/giu, "контакт");
  for (const part of String(student?.name ?? "").normalize("NFKC").split(/\s+/).filter(Boolean)) {
    const safe = part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp("(?<![\\p{L}\\d])" + safe + "(?![\\p{L}\\d])", "giu"), "ученик");
  }
  return text;
}
