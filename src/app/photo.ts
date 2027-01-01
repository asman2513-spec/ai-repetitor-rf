// Display exactly the area which will be sent. A new canvas removes metadata.
export async function cropPhoto(file: File): Promise<string | null> {
  if (file.size > 4_000_000 || !["image/jpeg", "image/png", "image/webp"].includes(file.type))
    throw new Error("Выберите JPEG, PNG или WebP до 4 МБ.");
  const source = await createImageBitmap(file);
  const dialog = document.createElement("dialog");
  try {
    if (source.width * source.height > 12_000_000) throw new Error("Снимок больше 12 Мп.");
    dialog.innerHTML = `<form method="dialog"><p>Оставьте только условие без имён, телефонов и лиц. Выделенная часть уйдёт в DeepSeek.</p>
      <canvas></canvas><div>${["Слева", "Справа", "Сверху", "Снизу"].map(label =>
        '<label>' + label + '<input type="range" min="0" max="90" value="0"></label>').join("")}</div>
      <button value="cancel">Отмена</button><button value="send">Отправить в DeepSeek</button></form>`;
    const canvas = dialog.querySelector("canvas")!;
    const sliders = [...dialog.querySelectorAll("input")];
    const draw = () => {
      const [left, right, top, bottom] = sliders.map(s => Number(s.value) / 100);
      const width = source.width * (1 - left - right), height = source.height * (1 - top - bottom);
      const ok = width > 1 && height > 1;
      dialog.querySelector<HTMLButtonElement>('[value="send"]')!.disabled = !ok;
      if (!ok) { canvas.width = 0; return; }
      const scale = Math.min(1, 1800 / Math.max(width, height));
      canvas.width = width * scale;
      canvas.height = height * scale;
      canvas.getContext("2d")!.drawImage(source, left * source.width, top * source.height, width, height, 0, 0, canvas.width, canvas.height);
    };
    dialog.oninput = draw;
    draw();
    document.body.append(dialog);
    dialog.showModal();
    await new Promise<void>(resolve => dialog.addEventListener("close", () => resolve(), { once: true }));
    return dialog.returnValue === "send" ? canvas.toDataURL("image/jpeg", 0.88) : null;
  } finally { source.close(); dialog.remove(); }
}
